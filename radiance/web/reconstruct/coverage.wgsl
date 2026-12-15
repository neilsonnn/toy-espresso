// Only surface coverage is multisampled. A fragment shades once for all its
// covered samples, looking up the filtered light on its own side of the edge.
struct EdgeVertex {
    @builtin(position) clip: vec4f,
    @location(0) @interpolate(perspective,centroid) p: vec3f,
    @location(1) @interpolate(perspective,centroid) n: vec3f,
    @location(2) @interpolate(flat) surface: u32,
    @location(3) @interpolate(flat) face: u32,
}
@group(1) @binding(0) var coverageColor:texture_2d<f32>;
@group(1) @binding(1) var coverageGuides:texture_2d<f32>;
@group(1) @binding(2) var coverageMotion:texture_2d<f32>;
@group(1) @binding(3) var<storage,read> field:array<Fields>;

@vertex fn edgeVertex(@builtin(vertex_index) index:u32,@builtin(instance_index) layer:u32) -> EdgeVertex {
    if(layer==16u){
        let uv=vec2f(f32((index<<1u)&2u),f32(index&2u));
        return EdgeVertex(vec4f(2.*uv-1.,0.,1.),vec3f(0.),vec3f(0.),0xffffffffu,0u);
    }
    let v=projectVertex(index,layerOffset(layer));
    return EdgeVertex(v.clip,v.p,v.n,v.surface,index/3u);
}

fn affinity(q:vec2i,id:f32,p:vec3f,n:vec3f,tolerance:f32) -> f32 {
    let g=textureLoad(coverageGuides,q,0);
    if(g.w<=0. || textureLoad(coverageMotion,q,0).z!=id){return -1.;}
    if(RESCUE && textureLoad(coverageColor,q,0).w<0.){return -1.;}
    let samplePos=vec2f(q)+.5+frame.jitter.xy;
    let v=cameraRay(frame.camera,samplePos)*g.w;
    let d=abs(dot(p-v,n))/tolerance;
    return dot(n,g.xyz)-.09*min(16.,d);
}

var<private> rimSlope:f32;

// Estimate a grazing reflection from a background sample. Trace the direction
// to the measured depth plane and discard it if the depth changes abruptly.
fn rimProbe(p:vec3f,n:vec3f,view:vec3f,pt:vec2f)->vec4f{
    let ray=reflect(view,n);
    let dir=dot(ray,frame.camera.z.xyz);
    let axis=normalize(vec2f(dot(n,frame.camera.x.xyz),-dot(n,frame.camera.y.xyz)));
    let z=dot(p,frame.camera.z.xyz);
    if(dir<.2){return vec4f(0.);}
    let q=vec2i(pt+3.6*axis);
    if(any(q<vec2i(0)) || any(q>=vec2i(frame.crop.zw))){return vec4f(0.);}
    let g=textureLoad(coverageGuides,q,0);
    if(g.w>0. && g.w<z*1.04){return vec4f(0.);}
    var c=textureLoad(coverageColor,q,0).rgb;
    if(g.w<0.){c=environment(ray);}
    if(g.w>0.){
        let u=vec2i(screen(frame.camera,p+frame.camera.eye.xyz+ray*((g.w-z)/dir)).xy);
        if(any(u<vec2i(0)) || any(u>=vec2i(frame.crop.zw))){return vec4f(0.);}
        let h=textureLoad(coverageGuides,u,0);
        if(h.w<=1.02*z || abs(h.w-g.w)>.22*g.w){return vec4f(0.);}
        c=textureLoad(coverageColor,u,0).rgb;
    }
    return vec4f(c,1.);
}

// Gather along the contour while staying on the same side of the silhouette.
fn metalEdge(q:vec2i,pt:vec2f,p:vec3f,n:vec3f,id:f32)->vec4f{
    let ori=vec2f(dot(frame.camera.x.xyz,n),-dot(frame.camera.y.xyz,n));
    let axis=normalize(ori);
    let dist=dot(p,frame.camera.z.xyz);
    var sum=vec3f(0.);
    var den=0.;
    let radius=3;
    for(var j=-radius;j<=radius;j++){
        for(var i=-radius;i<=radius;i++){
            let r=q+vec2i(i,j);
            if(any(r<vec2i(0)) || any(r>=vec2i(frame.crop.zw))){continue;}
            let g=textureLoad(coverageGuides,r,0);
            if(abs(g.w-dist)>.045*dist || textureLoad(coverageMotion,r,0).z!=id){continue;}
            let col=textureLoad(coverageColor,r,0);
            if(col.w<0.){continue;}
            let angle=dot(g.xyz,n);
            if(angle<.59){continue;}
            let uv=vec2f(r)+.5+frame.jitter.xy-pt;
            let w=exp2(-.24*dot(uv,uv)-sq(dot(uv,axis))-38.*max(0.,1.-angle));
            sum+=w*col.rgb;
            den+=w;
        }
    }
    if(den<.02){return vec4f(-1.);}
    let c=sum/den;
    return vec4f(c,0.);
}

fn transmission(t:f32)->f32{
    let u=clamp(1.-t,0.,1.);
    return 1.-u*sq(sq(u));
}
fn remodulate(q:vec2i,p:vec3f,n:vec3f,mat:Surface,mode:i32)->vec4f{
    let radiance=textureLoad(coverageColor,q,0).rgb;
    if(!RECONNECT || rimSlope<.001 || mode==3 || mat.glow.w>.82){return vec4f(radiance,0.);}
    let v=normalize(p);
    let u=abs(dot(n,v));
    if(u>.77){return vec4f(radiance,0.);}
    let prior=abs(dot(textureLoad(coverageGuides,q,0).xyz,v));
    let blur=rimSlope*6.;
    let estimated=max(prior,sqrt(u*u+blur*blur));
    let ratio=min(1.,transmission(u)/max(.02,transmission(estimated)));
    var fraction=1.;
    if(mode==0){
        let lights=colors(field[cellIndex(vec2u(q)/u32(frame.flags.x))]);
        let scatter=luminance(mat.base.xyz*(lights.key+lights.fill));
        let reflected=luminance(lights.spec);
        fraction=(scatter+.0002)/(scatter+reflected+.0002);
    }
    return vec4f(radiance*mix(1.,ratio,fraction),0.);
}

fn coverageValue(in:EdgeVertex)->vec4f {
    var pixel=in.clip.xy/vec2f(GRID);
    if(TILED){
        let tile=vec2u(in.clip.xy/frame.crop.zw);
        pixel=in.clip.xy-vec2f(tile)*frame.crop.zw+layerOffset(tile.y*4u+tile.x);
    }
    rimSlope=length(fwidth(in.n));
    return surfaceColor(in,pixel);
}

fn surfaceColor(in:EdgeVertex,pixel:vec2f)->vec4f {
    let q=vec2i(pixel);
    let mode=i32(frame.flags.y);
    let g=textureLoad(coverageGuides,q,0);
    if(in.surface==0xffffffffu){
        if(g.w<0. && !(kinetic(RIGID_SCENE) && frame.extra2.w<0.)){return vec4f(textureLoad(coverageColor,q,0).rgb,0.);}
        let sky=environment(normalize(cameraRay(frame.camera,pixel)));
        return vec4f(select(vec3f(0.),sky,mode==0),0.);
    }
    let mat=surfaces[in.surface];
    let p=in.p-frame.camera.eye.xyz;
    let front=dot(in.n,p)<0.;
    let n=normalize(select(-in.n,in.n,front));
    if(mat.style.w>0.){
        let emission=select(vec3f(0.),mat.glow.rgb,front && mode<=1);
        return vec4f(emission,0.);
    }
    let tol=max(.0002,.0025*dot(p,frame.camera.z.xyz));
    let id=mat.style.z;
    if(RECONNECT && mat.glow.w>.82 && mat.glow.w<=1. && rimSlope>.003 && mode==0){
        let v=normalize(p);
        let facing=abs(dot(n,v));
        if(facing<.52){
            let out=metalEdge(q,pixel,p,n,id);
            if(out.w>=0.){
                if(facing>.26 || rimSlope<.018){return out;}
                let grazing=1.-smoothstep(.0,.11,facing);
                let cont=rimProbe(p,n,v,pixel);
                let axis=normalize(vec2f(dot(n,frame.camera.x.xyz),-dot(n,frame.camera.y.xyz)));
                let inner=vec2i(pixel-axis*3.4);
                var core=out.rgb;
                if(all(inner>=vec2i(0)) && all(inner<vec2i(frame.crop.zw)) && textureLoad(coverageMotion,inner,0).z==id){
                    core=textureLoad(coverageColor,inner,0).rgb;
                }
                let exposed=luminance(cont.rgb);
                let brightness=luminance(core);
                let cmp=(exposed-brightness)/(exposed+brightness+.003/frame.camera.z.w);
                let gate=cont.w*smoothstep(.0,.62,cmp);
                let env=cont.rgb*min(1.,2./(.0001+exposed*frame.camera.z.w));
                let weight=.90*(1.-smoothstep(.0,.24,facing))*gate;
                let value=out.rgb*(1.-.81*grazing*(1.-gate));
                var color=mix(value,max(value,env),weight);
                if(!front){color=out.rgb*(1.-.81*grazing);}
                return vec4f(color,0.);
            }
        }
    }
    var support=affinity(q,id,p,n,tol);
    if(support>.82){return remodulate(q,p,n,mat,mode);}
    var coord=q;
    for(var j=0;j<8;j++){
        let shift=array<vec2i,8>(vec2i(-1,0),vec2i(1,0),vec2i(0,1),vec2i(0,-1),
            vec2i(-1,-1),vec2i(1,-1),vec2i(1,1),vec2i(-1,1))[j];
        let pt=q+shift;
        if(any(pt<vec2i(0))||any(pt>=vec2i(frame.crop.zw))){continue;}
        let w=affinity(pt,id,p,n,tol)-select(.04,.08,j>=4);
        if(w>support){support=w;coord=pt;}
    }
    if(support>.25){return remodulate(coord,p,n,mat,mode);}
    if(RESCUE){return vec4f(0.,0.,0.,1.);}
    // No center on this surface, even in the 3x3 neighborhood. Retain
    // its own base color and mark the borrowed illumination for inspection.
    let cell=vec2u(q)/u32(frame.flags.x);
    let signal=colors(field[cellIndex(cell)]);
    let base=paint(mat,in.p,n,dot(p,frame.camera.z.xyz)/frame.camera.eye.w);
    var light=base.rgb*(signal.key+signal.fill)+signal.spec;
    if(mode==1){light=base.rgb*signal.key;}
    if(mode==2){light=base.rgb*signal.fill;}
    if(mode==3){light=signal.spec;}
    return vec4f(light,1.);
}

@fragment fn edgeColor(in:EdgeVertex)->@location(0) vec4f {
    return coverageValue(in);
}

struct Deferred {
    @location(0) color:vec4f,
    @location(1) primitive:vec4f,
}

@fragment fn edgeRecord(in:EdgeVertex)->Deferred {
    let c=coverageValue(in);
    return Deferred(c,unpack4x8unorm(select(0u,in.face+1u,c.w>0.)));
}
