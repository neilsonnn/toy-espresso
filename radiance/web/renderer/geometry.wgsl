struct Triangle {
    a: vec4f, // surface id
    b: vec4f, // emitter id
    c: vec4f,
    na: vec4f, nb: vec4f, nc: vec4f,
}
struct Node { lo: vec4f, hi: vec4f }
struct Surface {
    base: vec4f, glow: vec4f, style: vec4f, toPrevious: vec4f,
}
struct Emitter {
    center: vec4f, // probability mass
    u: vec4f,      // area
    v: vec4f,      // cumulative probability
    emission: vec4f, // w is radius, 0 for panels, -1 for the window, -2 for the sun, -3 for a shade
}
@group(0) @binding(1) var<storage,read> tree: array<Node>;
@group(0) @binding(2) var<storage,read> faces: array<Triangle>;
@group(0) @binding(3) var<storage,read> surfaces: array<Surface>;
@group(0) @binding(4) var<storage,read> lights: array<Emitter>;

struct Hit {
    p: vec3f, n: vec3f, albedo: vec3f, rough: f32, metal: f32,
    emission: vec3f, lamp: i32, distance: f32,
}

// A rigid sphere stores its center in a and its radius in c.w. Directions
// need not be normalized, including those used by finite shadow segments.
fn ballDistance(origin:vec3f, ray:vec3f, center:vec3f, radius:f32)->f32 {
    let oc=center-origin;
    let inv=1./dot(ray,ray);
    let t=dot(oc,ray)*inv;
    let delta=oc-t*ray;
    let h2=(radius*radius-dot(delta,delta))*inv;
    if(h2<0.){return -1.;}
    let h=sqrt(h2);
    return select(t+h,t-h,t-h>EPS*.2);
}

fn rotateY(p: vec3f, a: f32) -> vec3f {
    return vec3f(p.x*cos(a)+p.z*sin(a),p.y,p.z*cos(a)-p.x*sin(a));
}

fn lattice(p: vec2f) -> f32 {
    let i = bitcast<vec2u>(vec2i(floor(p)));
    return f32(hash(i.x ^ hash(i.y))) * (1./4294967296.);
}

fn grain(p: vec2f) -> f32 {
    let f = fract(p);
    let s = f*f*(3.-2.*f);
    return mix(mix(lattice(p),lattice(p+vec2f(1.,0.)),s.x),
               mix(lattice(p+vec2f(0.,1.)),lattice(p+vec2f(1.,1.)),s.x),s.y);
}

// scene.detail follows the environment alias table. Each image has two
// vec4 records describing the image and the same projection as model.js.
fn cremaMap(layer:u32, p:vec3f) -> vec3f {
    let base = 2u * u32(frame.timing.z * frame.timing.w);
    let info = skyMap[base + 2u*layer];
    let transform = bitcast<vec4f>(skyMap[base + 2u*layer + 1u]);
    let mm = vec2f(p.x, select(-p.z, p.y, info.w==2u)) * 1000.;
    let uv = (mm - transform.xy) / transform.zw + .5;
    let size = vec2i(info.xy);
    let foam = layer >= 2u;
    let coord = fract(select(vec2f(uv.x,1.-uv.y),uv,foam)) * vec2f(size) - .5;
    let corner = vec2i(floor(coord));
    let f = fract(coord);
    var sampleColor = vec3f(0.);
    for (var i=0; i<4; i++) {
        let d = vec2i(i&1,i>>1);
        let q = vec2u((corner+d+size)%size);
        let word = info.z + q.x + q.y*info.x;
        let color = unpack4x8unorm(skyMap[base+(word>>2u)][word&3u]).rgb;
        var linear = color;
        if (!foam) {
            linear = select(color/12.92,pow((color+.055)/1.055,vec3f(2.4)),color>vec3f(.04045));
        }
        let w = 1. - abs(vec2f(d)-f);
        sampleColor += linear*w.x*w.y;
    }
    return sampleColor;
}

fn paint(s: Surface, p: vec3f, normal: vec3f, footprint: f32) -> vec4f {
    let mat = s.base;
    let kind = i32(s.style.x);
    if (kind >= 100 && kind < 104) {
        return vec4f(cremaMap(u32(kind-100),p),mat.w);
    }
    if ((u32(frame.flags.w)&1u)==0u || kind == 0) { return mat; }
    if(kind==8 && kinetic(RIGID_SCENE) && frame.extra2.w<0.){
        let st=(p.xy-mat.xy)*vec2f(1.,-1.)/mat.z+.5;
        let reflectance=patchColor(st*512.-.5,true);
        return vec4f(reflectance,mat.w);
    }
    let n = abs(normal);
    var uv = select(p.xy,p.zy,n.x>n.z);
    if (n.y>max(n.x,n.z)) { uv = p.xz; }
    let q = uv*s.style.y;
    let fw = footprint*s.style.y;
    if (kind == 1) {
        let c = cos(PI*q.x) * cos(PI*q.y);
        let width = saturate1(fw*2.);
        let k = mix(smoothstep(-width-.001,width+.001,c),.5,width);
        return vec4f(mat.xyz*(.4+.6*k),mat.w);
    }
    if (kind == 2) {
        let fleck = (grain(q*1.43)+grain(q*8.1)*.7+grain(q*57.)*.4)-1.05;
        return vec4f(mat.rgb*(1.+fleck*.117),mat.w);
    }
    if (kind == 3) {
        let t = q*vec2f(2.78,38.);
        let wood = grain(t*.15)*.36 + grain(t)*.52 + grain(t*2.21)*.12;
        return vec4f(mat.rgb*(.59+.82*wood),mat.w+.16*(wood-.5));
    }
    if (kind == 4 || kind == 6) {
        let size = select(vec2f(.68,1.24),vec2f(.268,.126),kind == 6);
        var t = q/size;
        t.x += fract(floor(t.y)*.5);
        let dist = (.5-abs(fract(t)-.5))*size;
        let edge = min(dist.x,dist.y);
        let color = mat.rgb*(.7+.55*lattice(t));
        let grout = select(vec3f(.025),vec3f(.091,.086,.075),kind == 6);
        let w = max(.0002,fw*.55);
        let k = smoothstep(.002-w,.002+w,edge);
        return vec4f(mix(grout,color,k),mix(.78,mat.w+.05*grain(q*2.),k));
    }
    if (kind == 5) {
        let stripes = cos(q.x*186.)*cos(q.y*212.)*saturate1(1.-fw*100.);
        return vec4f(mat.rgb*(.94+.06*stripes),mat.w);
    }
    if (kind == 7) {
        let r = length(q-vec2f(-.388,.068));
        let band = smoothstep(.972,1.,fract(r*14.));
        let track = cos(r*988.)*saturate1(1.-fw*410.);
        return vec4f(mat.rgb*(1.+.15*track),mat.w+track*.036-band*.1);
    }
    if(kind==9){
        let t=q+vec2f(.13,.72);
        let corners=abs(fract(t)-.5);
        let signed=min(.5-corners.x,.5-corners.y)*select(-1.,1.,fract(dot(floor(t),vec2f(.5)))>.1);
        let w=max(.0001,fw*.55);
        let k=mix(smoothstep(-w,w,signed),.5,smoothstep(.32,1.,fw));
        return vec4f(mix(vec3f(.002),mat.rgb,k),mat.w);
    }
    if(kind==10 || kind==11){
        var st=uv;
        if(kind==11){st=vec2f(rotateY(p-vec3f(1.932,0.,-1.67),frame.scene.w).x,p.y);}
        let warp=grain(st*vec2f(8.,1.9));
        let uvWood=vec2f(st.x+.017*warp,st.y)*vec2f(53.,3.);
        let ribbon=grain(uvWood)*.48+grain(uvWood*.38)*.32+grain(uvWood*3.4)*.2;
        let contrast=select(.715,1.28,kind==11);
        return vec4f(mat.rgb*(1.+contrast*(ribbon-.5)),mat.w+.09*(ribbon-.5));
    }
    if(kind==12){
        let st=(p.xy-vec2f(.056,2.063))/vec2f(1.368,-.602)+.5;
        return vec4f(1.22*patchColor(st*vec2f(512.,256.)-.5,true),mat.w);
    }
    if(kind==13){
        let st=vec2f(fract(.5+atan2(p.x,p.z)/(2.*PI)),clamp(1.-(p.y-.739)/.42,.006,1.));
        let porcelain=patchColor(st*vec2f(512.,256.)+vec2f(-.5,255.5),true);
        return vec4f(mat.rgb*min(vec3f(1.),1.17*porcelain+.061),mat.w);
    }
    if(kind==14){
        let st=vec2f(atan2(p.x+.935,p.z)*.29,p.y);
        let hammer=grain(st*94.)*.68+grain(st*195.)*.32;
        return vec4f(mat.rgb*(.57+.86*hammer),mat.w*(.62+.76*hammer));
    }
    return mat;
}
fn detailNormal(s:Surface,p:vec3f,n:vec3f,footprint:f32)->vec3f{
    if(s.style.x!=14. || (u32(frame.flags.w)&1u)==0u){return n;}
    let q=vec2f(atan2(p.x+.935,p.z)*.293,p.y)*67.;
    let relief=vec3f(grain(q),grain(q+23.47),grain(q-74.15))-.5;
    return normalize(n+.177*relief*(1.-smoothstep(.005,.017,footprint)));
}

fn makeHit(id: u32, p: vec3f, n: vec3f, lamp: i32, front: bool, distance: f32) -> Hit {
    let s = surfaces[id];
    let mat = paint(s,p,n,distance/frame.camera.eye.w);
    // Values above one in the metal lane encode an ideal dielectric's IOR.
    // Sign the exit hits because the normal always faces the incident ray.
    let optical=select(s.glow.w,-s.glow.w,s.glow.w>1. && !front);
    return Hit(p,detailNormal(s,p,n,distance/frame.camera.eye.w),mat.xyz,mat.w,optical,select(vec3f(0.),s.glow.xyz,front),lamp,distance);
}
