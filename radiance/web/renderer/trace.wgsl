const MEASURE = false;
const TRACK_DIFFUSE = false;
const LIGHT_PATHS = false;
var<private> traceSlot: u32;
var<private> radialStratum: u32;
var<private> direction: vec3f;
var<private> shortLight:vec3f;
var<private> broadPlane:bool;
var<private> fixedSurfaceCount: u32;
var<private> separateFocus:bool;
override GLASS:bool = true;
override TERMINAL:f32 = 0.;
override PATTERN:u32 = 0u;
override CANDIDATES:u32 = 1u;
struct Secondary {
    p: vec3f, surface: u32, n: vec3f, transmission: f32,
    diffuse: vec3f, glossy: vec3f, irradiance: vec3f,
}
var<private> secondary: Secondary;
var<private> relayEnergy:vec3f;

fn addIrradiance(value:vec3f,bounce:u32){
    secondary.irradiance+=value;
    // Light sampled at the second vertex is direct for that receiver.
    // Keep just the later bounces when computing fresh visibility there.
    if(bounce>1u){relayEnergy+=value;}
}
var<private> surfaceSlot: u32;
var<private> traversal: vec4u; // continuation, shadow, boxes, triangle tests
var<private> focused: vec3f;
struct Intersection { index: i32, t: f32, uv: vec2f }

fn intersect(o: vec3f, d: vec3f, limit: f32, shadow: bool) -> Intersection {
    return traverse(o,d,limit,shadow,u32(frame.scene.x),0u,0u);
}

fn traverse(o:vec3f,d:vec3f,limit:f32,shadow:bool,count:u32,nodes:u32,triangles:u32)->Intersection {
    if (MEASURE) {
        if (shadow) { traversal.y++; } else { traversal.x++; }
    }
    let invD = 1./select(d,vec3f(1e-18),abs(d)<vec3f(1e-18));
    var result = Intersection(-1,limit,vec2f(0.));
    var nodeIndex = 0u;
    while (nodeIndex < count) {
        if (MEASURE) { traversal.z++; }
        let node = tree[nodes+nodeIndex];
        let a = (node.lo.xyz-o)*invD;
        let b = (node.hi.xyz-o)*invD;
        let low = min(a,b);
        let high = max(a,b);
        let t0 = max(max(low.x,low.y),max(low.z,0.));
        let t1 = min(min(high.x,high.y),min(high.z,result.t));
        nodeIndex=select(nodeIndex+1u,u32(node.hi.w),node.hi.w>0. && t0>t1);
        if (node.hi.w>=0. || t0>t1) {continue;}
        let begin = triangles+u32(node.lo.w);
        // A half-length leaf names an analytic sphere, represented by two
        // screen bounds triangles in the raster pass.
        if (node.hi.w == -.5) {
            let t = ballDistance(o,d,faces[begin].a.xyz,faces[begin].c.w);
            if (t>EPS*.2 && t<result.t) {
                result = Intersection(i32(begin),t,vec2f(0.));
                if(shadow){return result;}
            }
            continue;
        }
        let end = begin + u32(-node.hi.w);
        for (var i = begin; i < end; i++) {
            if (MEASURE) { traversal.w++; }
            let e1 = faces[i].b.xyz;
            let e2 = faces[i].c.xyz;
            let h = cross(d,e2);
            let det = dot(e1,h);
            let valid=abs(det)>=1e-10;
            let s = o - faces[i].a.xyz;
            let q = cross(s,e1);
            let bary = vec3f(dot(s,h),dot(d,q),dot(e2,q)) / select(1.,det,valid);
            let inside=min(bary.x,bary.y)>=0. && bary.x+bary.y<=1.;
            if(valid && inside && bary.z>EPS*.2 && bary.z<result.t){
                result = Intersection(i32(i),bary.z,bary.xy);
                if (shadow) { return result; }
            }
        }
    }
    return result;
}

fn trace(o: vec3f, d: vec3f) -> Hit {
    let h = intersect(o,d,FAR,false);
    if (h.index < 0) {
        var miss: Hit;
        miss.distance = -1.;
        return miss;
    }
    let tri = faces[h.index];
    surfaceSlot = u32(tri.a.w);
    if (TRACK_DIFFUSE || LIGHT_PATHS) { traceSlot = u32(h.index); }
    let normal = tri.na.xyz*(1.-h.uv.x-h.uv.y) + tri.nb.xyz*h.uv.x + tri.nc.xyz*h.uv.y;
    let n = normalize(select(normal,o+d*h.t-tri.a.xyz,tri.c.w>0.));
    let front = dot(n,d) < 0.;
    return makeHit(u32(tri.a.w),o+d*h.t,select(-n,n,front),i32(tri.b.w),front,h.t);
}

// The high four bits of early random choices are stratified over a 4x4 tile.
// Each 2x2 sub-tile visits all four quadrants of the area light. Independent
// low bits remain per-pixel, and a new shift is used for every sample.
var<private> tiling: vec2u;
fn stratify(cell:vec2u){
    let p=cell+vec2u(frame.crop.xy)/u32(frame.flags.x);
    let a=(p.x&1u)|((p.y&1u)<<1u);
    let b=((p.x>>1u)&1u)|(p.y&2u);
    let rot=(a>>1u)|(((a^(a>>1u))&1u)<<1u);
    let point=((a^b)<<2u)|(a^rot^b);
    tiling=vec2u(point+1u,pixelSeed(p>>vec2u(2u))^0x916c32d7u);
}
fn stratum(dim:u32,index:u32)->u32 {
    var p=tiling.x-1u;
    var block=index;
    if(PATTERN!=0u){
        // The first two temporal columns span the complement of a 2x2
        // sub-tile in GF(2)^4. Their product visits all sixteen points.
        let time=index&15u;
        let step=((time&1u)*11u) ^ ((time>>1u)&7u);
        p^=step;
        block=index>>select(4u,2u,PATTERN==2u || (PATTERN==3u && dim>=6u));
    }
    let b=p^((p>>1u)&5u);
    let c=b^((b>>2u)&3u);
    let axis=dim%3u;
    let code=select(select(p,reverseBits(p)>>28u,axis==1u),c,axis==0u);
    let key=hash(tiling.y+dim*0x9e3779b9u+block*0x56d13a8bu);
    let scrambled=code*((key>>8u)|1u)+key;
    return reverseBits(scrambled)&0xf0000000u;
}

override PROGRESSIVE:bool = false;

// Each power-of-two prefix covers all dyadic strata in a pair of coordinates.
// Random upper triangular input changes preserve the prefix set while scrambling
// correlations between the light, BSDF and subpixel positions.
fn progressiveSample(index:u32, dim:u32, seed:u32, shift:u32)->f32 {
    let axis=dim%3u;
    let group=2u*(dim/3u)+select(0u,1u,axis==0u);
    let key=hash(seed^(group*0x686d54f9u));
    var x=index;
    x^=(x>>1u)&key;
    x^=(x>>2u)&hash(key+1u);
    x^=(x>>4u)&hash(key+2u);
    x^=(x>>8u)&hash(key+3u);
    x^=(x>>16u)&hash(key+4u);
    if(axis==2u){
        x^=(x>>1u)&0x55555555u;
        x^=(x>>2u)&0x33333333u;
        x^=(x>>4u)&0x0f0f0f0fu;
        x^=(x>>8u)&0x00ff00ffu;
        x^=x>>16u;
    }
    let code=x*(hash(shift^0x85bc3af9u)|1u)+shift;
    return f32(reverseBits(code)>>8u)*(1./16777216.);
}

struct Sequence { seed: u32, index: u32, dim: u32 }
fn next(s: ptr<function,Sequence>) -> f32 {
    (*s).dim += 1u;
    let dim = (*s).dim;
    let offset = hash((*s).seed + dim*0x9e3779b9u);
    if(PROGRESSIVE){return progressiveSample((*s).index,dim,(*s).seed,offset);}
    let stride = hash(dim*0x45d9f3bu) | 1u;
    var value=offset+(*s).index*stride;
    if(tiling.x!=0u && dim<=11u){
        value=stratum(dim,(*s).index)|(value&0x0fffffffu);
    }
    return f32(value >> 8u) * (1./16777216.);
}

fn localToWorld(n: vec3f, v: vec3f) -> vec3f {
    let t = normalize(cross(select(vec3f(0.,1.,0.),vec3f(1.,0.,0.),abs(n.y)>.95),n));
    return t*v.x + cross(n,t)*v.y + n*v.z;
}

fn fresnelPower(cosine: f32) -> f32 {
    let u = saturate1(1.-cosine);
    return u*sq(sq(u));
}

fn specularProbability(h: Hit, wo: vec3f) -> f32 {
    return mix(.118+.61*fresnelPower(dot(h.n,wo)),1.,h.metal);
}

// The aperture spans the vertical gap between the door's leading edge and its frame.
// A poor approximation affects variance only, since all BSDF proposals retain support.
fn apertureWeight(h: Hit) -> f32 {
    if (frame.extra.y == 0.) { return 0.; }
    let edge = frame.extra2.xy-frame.extra.zw;
    let normal = vec3f(-edge.y,0.,edge.x);
    let v = vec3f(frame.extra.z,frame.extra2.z,frame.extra.w)-h.p;
    let side = dot(v,normal);
    let area = length(edge);
    let midpoint = v+.5*vec3f(edge.x,frame.extra2.w-frame.extra2.z,edge.y);
    if (area<.025 || abs(side)<.035*area || dot(midpoint,h.n)<=0.) { return 0.; }
    return frame.extra.y*(1.-h.metal);
}

fn aperturePDF(p: vec3f, wi: vec3f) -> f32 {
    let a = frame.extra.zw;
    let edge = frame.extra2.xy-a;
    let normal = vec2f(-edge.y,edge.x);
    let denominator = dot(wi.xz,normal);
    if (abs(denominator)<1e-7) { return 0.; }
    let t = dot(a-p.xz,normal)/denominator;
    if (t <= 0.) { return 0.; }
    let point = p+t*wi;
    let u = dot(point.xz-a,edge);
    let y = frame.extra2.zw;
    if (u < 0. || u > dot(edge,edge) || point.y < y.x || point.y > y.y) { return 0.; }
    return t*t/(abs(denominator)*(y.y-y.x));
}

fn sampleDirection(h: Hit, wo: vec3f, choose: f32, u: f32, v: f32) -> vec3f {
    let aperture = apertureWeight(h);
    if (choose < aperture) {
        let p = mix(frame.extra.zw,frame.extra2.xy,u);
        return normalize(vec3f(p.x,mix(frame.extra2.z,frame.extra2.w,v),p.y)-h.p);
    }
    let glossy = choose < aperture+(1.-aperture)*specularProbability(h,wo);
    let phi = 2.*PI*v;
    let xy = vec2f(cos(phi),sin(phi));
    if (!glossy) { return localToWorld(h.n,vec3f(xy*sqrt(u),sqrt(1.-u))); }
    // Sample GGX normals visible from wo using a cap in stretched space.
    let alpha = max(sq(h.rough),.002);
    let view = normalize(alpha*wo+(1.-alpha)*dot(wo,h.n)*h.n);
    let z = 1.-u*(1.+dot(view,h.n));
    let cap = localToWorld(h.n,vec3f(xy*sqrt(max(0.,1.-z*z)),z));
    let m = view+cap;
    let halfway = normalize(alpha*m+(1.-alpha)*dot(m,h.n)*h.n);
    return reflect(-wo,halfway);
}

struct Lobes {
    diffuse: vec3f, specular: vec3f, pdf: f32,
}

fn evaluate(h: Hit, wo: vec3f, wi: vec3f) -> Lobes {
    let cosL = dot(h.n,wi);
    if (cosL <= 0.) { return Lobes(vec3f(0.),vec3f(0.),0.); }
    let halfVector = normalize(wi+wo);
    let cosV = max(dot(h.n,wo),1e-5);
    let sinAngle = cross(h.n,halfVector);
    let vh = max(dot(wo,halfVector),1e-5);
    let a2 = sq(max(sq(h.rough),.002));
    let denom = a2+(1.-a2)*dot(sinAngle,sinAngle);
    let distribution = a2/(PI*denom*denom);
    let gv = sqrt(a2+(1.-a2)*cosV*cosV);
    let visibility = .5/(cosL*gv+cosV*sqrt(a2+(1.-a2)*cosL*cosL));
    let f0 = mix(vec3f(.04),h.albedo,h.metal);
    let f = f0 + (1.-f0)*fresnelPower(vh);
    let pdfGGX = .5*distribution/(cosV+gv);
    var pdf = mix(cosL/PI,pdfGGX,specularProbability(h,wo));
    if (frame.extra.y>0.) {
        pdf = mix(pdf,aperturePDF(h.p,wi),apertureWeight(h));
    }
    let transmission = .96*(1.-fresnelPower(cosV))*(1.-fresnelPower(cosL));
    return Lobes(vec3f(transmission*(1.-h.metal)*cosL/PI),f*distribution*visibility*cosL,pdf);
}

fn powerWeight(a: f32, b: f32) -> f32 {
    let r = b/max(a,1e-12);
    return 1./(1.+r*r);
}

fn lightIndex(u: f32) -> u32 {
    var lo = 0u;
    var hi = u32(frame.scene.y)-1u;
    while (lo < hi) {
        let mid = (lo+hi)/2u;
        if (u < lights[mid].v.w) { hi = mid; } else { lo = mid+1u; }
    }
    return lo;
}

// Sample the cone subtended by a spherical lamp. Rationalizing 1 - cos
// avoids loss of precision for small distant lamps.
fn capHeight(axis:vec3f,radius:f32)->f32 {
    let s=min(1.,radius*radius/max(1e-12,dot(axis,axis)));
    return s/(1.+sqrt(1.-s));
}

fn shadeNormal(light:Emitter,delta:vec3f)->vec3f{
    let radial=normalize(delta.xz);
    return normalize(vec3f(radial.x,(light.v.x-light.v.y)/light.v.z,radial.y));
}

// In local coordinates the solid angle to the left of x is an
// arcsine difference. Invert it before sampling the conditional height.
// Urena, Fajardo and King, EGSR 2013.
struct Rect {
    extent:vec2f, center:vec2f, z:f32, lo:vec2f, hi:vec2f,
    sine:vec2f, start:f32, area:f32,
}
fn rectAt(light:Emitter,p:vec3f)->Rect{
    var a:Rect;
    let d=light.center.xyz-p;
    a.z=dot(cross(light.u.xyz,light.v.xyz),-d)/light.u.w;
    if(a.z<=.001 || light.u.w<.04*dot(d,d)){return a;}
    a.extent=vec2f(length(light.u.xyz),length(light.v.xyz));
    a.center=vec2f(dot(d,light.u.xyz),dot(d,light.v.xyz))/a.extent;
    a.lo=a.center-.5*a.extent;
    a.hi=a.center+.5*a.extent;
    let x=vec2f(a.lo.x,a.hi.x);
    let y=vec2f(a.lo.y,a.hi.y);
    let q=x*inverseSqrt(x*x+sq(a.z));
    let b=y*inverseSqrt(y*y+sq(a.z));
    let omega=asin(clamp(q*b.y,vec2f(-1.),vec2f(1.)))-asin(clamp(q*b.x,vec2f(-1.),vec2f(1.)));
    a.sine=b;
    a.start=omega.x;
    if(omega.y-omega.x>.04){a.area=omega.y-omega.x;}
    return a;
}
fn rectSample(a:Rect,u:vec2f)->vec2f{
    let angle=a.start+a.area*u.x;
    let v=sin(angle);
    let s=a.sine.y-a.sine.x*cos(angle);
    let x=clamp(a.z*v*inverseSqrt(max(1e-15,s*s-(1.-sq(a.sine.x))*v*v)),a.lo.x,a.hi.x);
    let h=sq(a.z)+x*x;
    let edge=vec2f(a.lo.y,a.hi.y);
    let range=edge*inverseSqrt(edge*edge+h);
    let t=mix(range.x,range.y,u.y);
    let y=clamp(t*sqrt(h/max(1e-15,1.-t*t)),a.lo.y,a.hi.y);
    return (vec2f(x,y)-a.center)/a.extent;
}

// On a conical shade, the azimuth interval facing the receiver is
// independent of height. A cosine warp assigns less mass to its ends.
fn shadeArc(light:Emitter,p:vec3f)->f32{
    let d=p-light.center.xyz;
    let v=light.v.xyz;
    let k=(.5*(v.x+v.y)-(v.x-v.y)*d.y/v.z)/max(1e-9,length(d.xz));
    return acos(clamp(k,-1.,1.));
}

fn lightPDF(light: Emitter, point:vec3f, delta: vec3f) -> f32 {
    if(light.emission.w==-3.){
        let n=shadeNormal(light,point+delta-light.center.xyz);
        var density=light.center.w;
        if(kinetic(PROJECT_SHADE)){
            let halfArc=shadeArc(light,point);
            if(halfArc<.0001){return 0.;}
            if(halfArc<PI-.001){
                let a=normalize(point.xz-light.center.xz);
                let angle=acos(clamp(dot(a,normalize(n.xz)),-1.,1.));
                density*=max(0.,cos(.5*PI*angle/halfArc))*sq(PI)*.5/halfArc;
            }
        }
        return density*dot(delta,delta)*length(delta)/max(1e-12,-dot(n,delta)*light.u.w);
    }
    if(light.emission.w>0.){
        return light.center.w/max(1e-12,2.*PI*capHeight(light.center.xyz-point,light.emission.w));
    }
    if(kinetic(SOLID_ANGLE)){
        let r=rectAt(light,point);
        if(r.area>0.){return light.center.w/r.area;}
    }
    let normal = cross(light.u.xyz,light.v.xyz);
    let d2 = dot(delta,delta);
    return light.center.w * d2 * sqrt(d2) / max(1e-12,-dot(normal,delta));
}

struct Candidate {
    direction: vec3f, limit: f32, light: Lobes,
}

fn propose(h:Hit, wo:vec3f, origin:vec3f, u:vec3f, mis:bool, channel:i32)->Candidate {
    var proposal: Candidate;
    var wi: vec3f;
    var incoming: vec3f;
    var solar=false;
    var pdf: f32;
    if(frame.scene.y==0.){
        wi=sampleSky(u.x,u.y,u.z);
        if(dot(h.n,wi)<=0.){return proposal;}
        let e=environmentTexel(wi);
        pdf=e.w;
        incoming=e.rgb;
        proposal.direction=wi;
        proposal.limit=FAR;
    }else{
        var light:Emitter;
        if(channel>=0){
            light=lights[channel];
            light.center.w=1.;
        }else{
            light=lights[lightIndex(u.x)];
        }
        solar=light.emission.w==-2.;
        if(solar){
            // The disk radiance is stored as its integral over solid angle.
            let z=1.-light.u.w*u.y;
            let angle=2.*PI*u.z;
            wi=localToWorld(light.center.xyz,vec3f(vec2f(cos(angle),sin(angle))*sqrt((1.-z)*(1.+z)),z));
            if(dot(h.n,wi)<=0.){return proposal;}
            pdf=light.center.w;
            proposal.direction=wi;
        }else if(light.emission.w==-3.){
            // Surface area on a truncated cone is proportional to radius.
            let a=light.v.x;
            let b=light.v.y;
            let r=sqrt(mix(a*a,b*b,u.y));
            let y=select((r-a)/(b-a),u.y,abs(a-b)<1e-5);
            var phi=u.z*2.*PI;
            if(kinetic(PROJECT_SHADE)){
                let arc=shadeArc(light,h.p);
                if(arc<.0001){return proposal;}
                if(arc<PI-.001){
                    let d=h.p-light.center.xyz;
                    phi=atan2(d.z,d.x)+arc*(2./PI)*asin(2.*u.z-1.);
                }
            }
            let offset=vec3f(r*cos(phi),(y-.5)*light.v.z,r*sin(phi));
            let p=light.center.xyz+offset;
            if(dot(h.n,p-h.p)<=0. || dot(shadeNormal(light,offset),p-h.p)>=0.){return proposal;}
            wi=normalize(p-h.p);
            pdf=lightPDF(light,h.p,p-h.p);
            proposal.direction=p-origin;
        }else if(light.emission.w>0.){
            let axis=light.center.xyz-h.p;
            let cap=capHeight(axis,light.emission.w);
            let z=1.-cap*u.y;
            let angle=2.*PI*u.z;
            wi=localToWorld(normalize(axis),vec3f(vec2f(cos(angle),sin(angle))*sqrt((1.-z)*(1.+z)),z));
            if(dot(h.n,wi)<=0.){return proposal;}
            pdf=light.center.w/(2.*PI*cap);
            let t=ballDistance(h.p,wi,light.center.xyz,light.emission.w);
            if(t<=0.){return proposal;}
            proposal.direction=h.p+t*wi-origin;
        }else{
            var uv=u.yz-.5;
            var omega=0.;
            if(kinetic(SOLID_ANGLE)){
                let r=rectAt(light,h.p);
                omega=r.area;
                if(omega>0.){uv=rectSample(r,u.yz);}
            }
            let p=light.center.xyz+uv.x*light.u.xyz+uv.y*light.v.xyz;
            let offset=p-h.p;
            if(dot(h.n,offset)<=0. || dot(cross(light.u.xyz,light.v.xyz),offset)>=0.){return proposal;}
            wi=normalize(offset);
            if(omega>0.){pdf=light.center.w/omega;}
            else{
                let d2=dot(offset,offset);
                pdf=light.center.w*d2*sqrt(d2)/max(1e-12,-dot(cross(light.u.xyz,light.v.xyz),offset));
            }
            proposal.direction=p-origin;
        }
        incoming=light.emission.xyz;
        if(light.emission.w==-1.){incoming=environment(wi);}
        proposal.limit=select(1.-EPS,FAR,solar);
    }
    let brdf=evaluate(h,wo,wi);
    let value=incoming*(select(1.,powerWeight(pdf,brdf.pdf),mis && !solar)/max(pdf,1e-12));
    proposal.light=Lobes(brdf.diffuse*value,brdf.specular*value,0.);
    return proposal;
}

fn drawPoint(rng:ptr<function,Sequence>)->vec3f {
    let a=next(rng);
    let b=next(rng);
    let c=next(rng);
    return vec3f(a,b,c);
}

var<private> edgePath:bool;
var<private> changedShadow:bool;
var<private> response:vec4f;

fn canCompare()->bool{
    let change=lights[u32(frame.scene.y)].center;
    return kinetic(PAIRED_SHADOWS) && frame.stability.x==0. && change.z==0. && change.w>0.;
}

fn differential(v:Lobes)->vec4f{
    return vec4f(v.diffuse,luminance(v.specular));
}

fn enumerateLamps(bounce:u32)->bool{
    return kinetic(SAMPLE_ALL_LIGHTS) && bounce==0u && frame.scene.y>0. &&
           (!kinetic(SWEPT_BOUNDS) || (!edgePath && (frame.scene.y<=8. || kinetic(MANY_LIGHTS))));
}

// Bound the pencil of all shadow rays to the light by componentwise slopes.
// At t in [0,1] the interval p + t*[slow,fast] must intersect a moving
// blocker's swept box on every axis. Include the entire penumbra.
fn movingShadow(p:vec3f,j:u32)->bool{
    if(frame.stability.x!=0.){return false;}
    let end=u32(frame.scene.y);
    let change=lights[end].center;
    let mask=u32(change.y)|(u32(lights[end].u.y)<<16u);
    if((mask&(1u<<j))!=0u){return true;}
    if(change.x==0.){return false;}
    let lamp=lights[j];
    var extent=.5*(abs(lamp.u.xyz)+abs(lamp.v.xyz));
    var delta=lamp.center.xyz-p;
    let shape=lamp.emission.w;
    if(shape>0.){extent=vec3f(shape);}
    if(shape==-2.){
        delta=lamp.center.xyz*12.;
        extent=vec3f(12.*sqrt(2.*lamp.u.w));
    }
    if(shape==-3.){
        let r=max(lamp.v.x,lamp.v.y);
        extent=vec3f(r,lamp.v.z*.5,r);
    }
    let slow=delta-extent;
    let fast=delta+extent;
    let enterP=1./max(fast,vec3f(1e-12));
    let enterN=1./min(slow,vec3f(-1e-12));
    let leaveP=1./max(slow,vec3f(1e-12));
    let leaveN=1./min(fast,vec3f(-1e-12));
    for(var i=0u;i<u32(change.x);i++){
        let bounds=lights[end+1u+i];
        let lo=bounds.center.xyz-p;
        let hi=bounds.u.xyz-p;
        let t0=max(enterP*lo,enterN*hi);
        let t1=min(select(vec3f(1.),leaveP*hi,slow>vec3f(0.)),
                   select(vec3f(1.),leaveN*lo,fast<vec3f(0.)));
        if(max(max(t0.x,t0.y),max(t0.z,0.))<=min(min(t1.x,t1.y),min(t1.z,1.))){return true;}
    }
    return false;
}

fn direct(h: Hit, wo: vec3f, rng: ptr<function,Sequence>, mis: bool, bounce:u32) -> Lobes {
    var dark: Lobes;
    if(frame.scene.y==0. && frame.scene.z==0.){return dark;}
    let o=h.p+h.n*EPS;
    let u=drawPoint(rng);
    // One stratum per active emitter prevents a small moving source from
    // disappearing for many consecutive frames under power-only sampling.
    if(enumerateLamps(bounce)){
        var total:Lobes;
        let n=u32(frame.scene.y);
        let many=n>8u && kinetic(MANY_LIGHTS);
        for(var j=0u;j<n;j++){
            if(lights[j].center.w<=0. || all(lights[j].emission.xyz<=vec3f(0.))){continue;}
            let xi=fract(u+f32(j)*vec3f(0.,.754877666,.56984029));
            let moving=kinetic(SWEPT_BOUNDS) && movingShadow(h.p,j);
            changedShadow=changedShadow || moving;
            let paired=moving && canCompare();
            // One common-random-number pair per emitter bounds the cost
            // of the 24-ball case while keeping every moving light visible.
            let grid=select(1u,2u,!many && (kinetic(DENSE_LIGHT_SAMPLES) || moving));
            let count=select(grid*grid,2u,!many && paired && !kinetic(FOUR_PAIRS));
            let scale=1./f32(count);
            var difference=vec4f(0.);
            for(var k=0u;k<count;k++){
                let shift=vec2f(f32(k%grid),f32(k/grid));
                var point=vec3f(xi.x,(shift+xi.yz)/f32(grid));
                if(count==2u){point=vec3f(xi.x,fract(xi.yz+.5*f32(k)));}
                let s=propose(h,wo,o,point,mis,i32(j));
                if(s.limit>0. && intersect(o,s.direction,s.limit,true).index<0){
                    total.diffuse+=s.light.diffuse*scale;
                    total.specular+=s.light.specular*scale;
                    difference+=differential(s.light);
                }
                if(paired){
                    // Common random numbers cancel noise when both worlds
                    // see the same sample. Never subtract independent paths.
                    let old=propose(h,wo,o,point,mis,i32(j+arrayLength(&lights)/2u));
                    let nodes=u32(lights[u32(frame.scene.y)].center.w);
                    if(old.limit>0. && traverse(o,old.direction,old.limit,true,nodes,
                          arrayLength(&tree)/2u,arrayLength(&faces)/2u).index<0){
                        difference-=differential(old.light);
                    }
                }
            }
            if(paired){response+=difference*scale;}
        }
        return total;
    }
    var choice=propose(h,wo,o,u,mis,-1);
    var compensation=1.;
    if(CANDIDATES>1u && bounce<2u){
        // Resample the ordinary MIS estimates before spending a visibility ray.
        // A small diffuse floor retains support for demodulated black surfaces.
        var aux=Sequence((*rng).seed^0x63809bafu,(*rng).index,64u+64u*bounce);
        let color=h.albedo+.1;
        var score=luminance(choice.light.diffuse*color+choice.light.specular);
        var sum=score;
        for(var j=1u;j<CANDIDATES;j++){
            let trial=propose(h,wo,o,drawPoint(&aux),mis,-1);
            let w=luminance(trial.light.diffuse*color+trial.light.specular);
            sum+=w;
            if(next(&aux)*sum<w){
                choice=trial;
                score=w;
            }
        }
        if(score<=0.){return dark;}
        compensation=sum/(f32(CANDIDATES)*score);
    }
    if(choice.limit==0. || intersect(o,choice.direction,choice.limit,true).index>=0){return dark;}
    return Lobes(choice.light.diffuse*compensation,choice.light.specular*compensation,0.);
}

struct Interface {
    transmitted:vec3f, fresnel:f32, eta:f32,
}

fn dielectric(h:Hit, wo:vec3f)->Interface {
    let eta=select(-h.metal,1./h.metal,h.metal>0.);
    let cosine=clamp(dot(wo,h.n),0.,1.);
    let k=1.-sq(eta)*(1.-sq(cosine));
    if(k<=0.){return Interface(vec3f(0.),1.,eta);}
    let ct=sqrt(k);
    let s=(eta*cosine-ct)/(eta*cosine+ct);
    let p=(cosine-eta*ct)/(cosine+eta*ct);
    let wt=normalize(-eta*wo+(eta*cosine-ct)*h.n);
    return Interface(wt,.5*(s*s+p*p),eta);
}

struct GlassPath {
    hit:Hit, wo:vec3f, weight:vec3f, distance:f32,
}

// Traverse a chain of delta interfaces as one event. The IOR-squared factors
// cancel for a ray that enters and leaves the same solid. RGB is the fraction
// of radiance surviving one world unit inside the material.
fn throughGlass(start:Hit, toEye:vec3f, rng:ptr<function,Sequence>, split:u32)->GlassPath {
    var h=start;
    var wo=toEye;
    var weight=vec3f(1.);
    var distance=0.;
    for(var i=0u;i<12u;i++){
        let optical=dielectric(h,wo);
        var reflected=next(rng)<optical.fresnel;
        if(i==0u && split!=0u){
            reflected=split==1u;
            weight*=2.*select(1.-optical.fresnel,optical.fresnel,reflected);
            if(!reflected && optical.fresnel==1.){break;}
        }
        let wi=select(optical.transmitted,reflect(-wo,h.n),reflected);
        let offset=select(-EPS,EPS,reflected);
        if(!reflected){weight*=sq(optical.eta);}
        let hit=trace(h.p+offset*h.n,wi);
        if(hit.distance<0.){return GlassPath(hit,-wi,weight,-1.);}
        distance+=hit.distance;
        if(abs(hit.metal)<=1.){return GlassPath(hit,-wi,weight,distance);}
        if(hit.metal<0.){weight*=pow(hit.albedo,vec3f(hit.distance));}
        h=hit;
        wo=-wi;
    }
    return GlassPath(h,wo,vec3f(0.),distance);
}

struct Signal {
    direct: vec3f, bounce: vec3f, glossy: vec3f, distance: f32, glint:f32,
}

// The first diffuse factor stays demodulated. All later vertices use the complete BSDF.
fn integrate(primary: Hit, toEye: vec3f, initial: Sequence) -> Signal {
    var rng = initial;
    var result: Signal;
    var h = primary;
    var wo = toEye;
    var diffusePath = vec3f(1.);
    var glossyPath = vec3f(1.);
    var viaMetal = vec3f(0.);
    var incomingPath = vec3f(0.);
    var relayed = false;
    var directional = vec3f(1.);
    if (TRACK_DIFFUSE) { secondary.transmission = 0.; direction=vec3f(0.); shortLight=vec3f(0.); broadPlane=false; }
    for (var bounce = 0u; bounce <= frame.sampling.w; bounce++) {
        if(GLASS && abs(h.metal)>1.){
            let glass=throughGlass(h,wo,&rng,select(0u,radialStratum,bounce==0u));
            if(all(glass.weight==vec3f(0.))){break;}
            if(bounce==0u){
                diffusePath=vec3f(0.);
                result.distance=glass.distance;
                bounce=1u;
            }
            diffusePath*=glass.weight;
            glossyPath*=glass.weight;
            incomingPath*=glass.weight;
            h=glass.hit;
            wo=glass.wo;
            if(h.distance<0. || h.lamp>=0){
                // Straight shadow connections cannot sample a delta chain.
                var source=h.emission;
                if(h.distance<0.){source=environment(-wo);}
                // The projected light pass handles only the first diffuse lobe.
                if(!separateFocus || bounce!=1u){result.bounce+=diffusePath*source;}
                result.glossy+=glossyPath*source;
                result.glint+=luminance(glossyPath*source);
                if(TRACK_DIFFUSE){addIrradiance(incomingPath*source,bounce);}
                break;
            }
        }
        // The loop bound still excludes indirect radiance beyond the selected depth.
        // The last BSDF sample only adds the other MIS technique for direct lighting.
        let conductor = LIGHT_PATHS && h.metal==1. && surfaceSlot<fixedSurfaceCount;
        let redirected = conductor && bounce==1u;
        let fromFilm = conductor && bounce==2u && relayed;
        let remain = select(vec3f(1.),directional,fromFilm);
        let extendPath = bounce < frame.sampling.w || h.rough < TERMINAL;
        let sampled = direct(h,wo,&rng,extendPath,bounce);
        var focusLight = vec3f(0.);
        // SECONDARY_FOCUS
        if (bounce == 0u) {
            result.direct = sampled.diffuse;
            result.glossy = sampled.specular;
            result.glint = luminance(sampled.specular);
        } else {
            let incident = h.albedo*(sampled.diffuse+focusLight) + sampled.specular;
            // Factor the view-independent part of the second vertex out of both lobes.
            // Never share primary direct light, or the directional term at the second hit.
            if (TRACK_DIFFUSE) {
                if (bounce == 1u) {
                    let t = .96*(1.-fresnelPower(dot(h.n,wo)))*(1.-h.metal);
                    if (t > .05) {
                        let scale = h.albedo*t;
                        relayEnergy=vec3f(0.);
                        secondary = Secondary(h.p,surfaceSlot,h.n,t,diffusePath*scale,glossyPath*scale,sampled.diffuse/t);
                    }
                } else if (!fromFilm) {
                    addIrradiance(incomingPath*incident,bounce);
                }
            }
            if (MEASURE && bounce==1u && h.metal>.9 && primary.metal<.1) {
                focused += diffusePath*sampled.specular*primary.albedo;
                viaMetal = diffusePath*primary.albedo;
            }
            if(!redirected){result.bounce += diffusePath * incident * remain;}
            result.glossy += glossyPath * incident * remain;
            if(bounce==1u && h.rough<.38){
                result.glint+=luminance(glossyPath*sampled.specular);
                if(TRACK_DIFFUSE && h.metal>.6){shortLight=glossyPath*sampled.specular;}
            }
        }
        if (!extendPath) { break; }
        let choice = next(&rng);
        let u = next(&rng);
        let v = next(&rng);
        var radial=u;
        if(bounce==0u && radialStratum>0u && h.metal>.8 && h.rough<.35){
            let aperture=apertureWeight(h);
            // Stratify only the GGX component. Both intervals have equal mass.
            if(choice>=aperture && choice<aperture+(1.-aperture)*specularProbability(h,wo)){
                radial=.5*u+select(.5,0.,radialStratum==2u);
            }
        }
        let wi = sampleDirection(h,wo,choice,radial,v);
        let bsdf = evaluate(h,wo,wi);
        if (bsdf.pdf <= 0.) { break; }
        if (bounce == 0u) {
            if(TRACK_DIFFUSE){direction=wi;}
            diffusePath = bsdf.diffuse / bsdf.pdf;
            glossyPath = bsdf.specular / bsdf.pdf;
        } else {
            if (MEASURE && bounce==1u) { viaMetal *= bsdf.specular/bsdf.pdf; }
            let weight = (bsdf.diffuse*h.albedo + bsdf.specular)/bsdf.pdf;
            if(bounce==1u && relayed){
                // The cache replaced only the diffuse part of this BSDF.
                directional=bsdf.specular/max(bsdf.diffuse*h.albedo+bsdf.specular,vec3f(1e-16));
            }
            if (TRACK_DIFFUSE && secondary.transmission > 0.) {
                if (bounce == 1u) {
                    incomingPath = bsdf.diffuse / (secondary.transmission*bsdf.pdf);
                } else {
                    incomingPath *= weight;
                }
            }
            diffusePath *= weight;
            glossyPath *= weight;
        }
        let hit = trace(h.p + EPS*h.n,wi);
        if (bounce == 0u) {
            result.distance = hit.distance;
            if(TRACK_DIFFUSE && hit.metal>.6 && hit.rough>=.18){
                let face=faces[traceSlot];
                broadPlane=dot(face.na.xyz,face.nb.xyz)>.99999 && dot(face.na.xyz,face.nc.xyz)>.99999;
            }
        }
        if (hit.distance < 0.) {
            let sky = environmentTexel(wi);
            // In an enclosed room a single window is the whole support
            // for sky paths. Use the proposal density at that opening.
            var pdf=sky.w;
            if(frame.scene.y>0. && frame.scene.z>0. && lights[0].emission.w==-1.){
                var window=lights[0];
                if(enumerateLamps(bounce)){window.center.w=1.;}
                let normal=cross(window.u.xyz,window.v.xyz);
                let t=dot(normal,window.center.xyz-h.p)/dot(normal,wi);
                pdf=lightPDF(window,h.p,wi*t);
            }
            let e = sky.rgb * powerWeight(bsdf.pdf,pdf);
            if (MEASURE && bounce==1u) { focused += viaMetal * e; }
            if (TRACK_DIFFUSE) { addIrradiance(incomingPath*e,bounce); }
            if (bounce == 0u) {
                result.direct += diffusePath * e;
            }else{result.bounce += diffusePath * e;}
            // Make contraction independent of whether the cache also uses the product.
            result.glossy = fma(glossyPath,e,result.glossy);
            if(bounce==0u || (bounce==1u && h.metal>.6)){
                result.glint+=luminance(glossyPath*e);
                if(TRACK_DIFFUSE && bounce==1u && h.metal>.6){shortLight+=glossyPath*e;}
            }
            break;
        }
        if (hit.lamp >= 0) {
            var emitter=lights[hit.lamp];
            if(enumerateLamps(bounce)){emitter.center.w=1.;}
            let w = powerWeight(bsdf.pdf,lightPDF(emitter,h.p,hit.p-h.p));
            let e = hit.emission * w;
            if (MEASURE && bounce==1u) { focused += viaMetal * e; }
            if (TRACK_DIFFUSE && !fromFilm) { addIrradiance(incomingPath*e,bounce); }
            if (bounce == 0u) {
                result.direct += diffusePath * e;
            } else if(!redirected){result.bounce += diffusePath * e * remain;}
            result.glossy += glossyPath * e * remain;
            if(bounce==0u || (bounce==1u && h.metal>.6)){
                result.glint+=luminance(glossyPath*e);
                if(TRACK_DIFFUSE && bounce==1u && h.metal>.6){shortLight+=glossyPath*e;}
            }
            break;
        }
        h = hit;
        wo = -wi;
    }
    return result;
}
