// Keep linear RGB through all passes. The fourth component stores either age or variance.
struct Fields { key: vec2u, fill: vec2u, spec: vec2u }
struct History {
    guides: vec2u, attrs: vec2u, value: Fields, moments: vec2u,
}
struct SignalSet {
    key: vec3f, fill: vec3f, spec: vec3f,
}
fn inputSignals(combined:bool,key:vec3f,fill:vec3f,spec:vec3f,surface:vec4f)->SignalSet{
    if(!combined){return SignalSet(key,fill,spec);}
    let diffuse=key/max(surface.rgb,vec3f(.085));
    let fraction=smoothstep(.09,.36,surface.w);
    return SignalSet(vec3f(0.),diffuse*fraction,key*(1.-fraction));
}
fn pack(v: vec4f) -> vec2u {
    let bounded = clamp(v,vec4f(-65000.),vec4f(65000.));
    return vec2u(pack2x16float(bounded.xy),pack2x16float(bounded.zw));
}
fn unpack(v: vec2u) -> vec4f {
    return vec4f(unpack2x16float(v.x),unpack2x16float(v.y));
}
fn colors(fields: Fields) -> SignalSet {
    return SignalSet(unpack(fields.key).rgb,unpack(fields.fill).rgb,unpack(fields.spec).rgb);
}
fn fourth(fields: Fields) -> vec3f {
    return vec3f(unpack(fields.key).w,unpack(fields.fill).w,unpack(fields.spec).w);
}

fn luminances(s: SignalSet) -> vec3f {
    return vec3f(luminance(s.key),luminance(s.fill),luminance(s.spec));
}
fn accumulateFields(a: SignalSet, b: SignalSet, w: vec3f) -> SignalSet {
    return SignalSet(a.key+b.key*w.x,a.fill+b.fill*w.y,a.spec+b.spec*w.z);
}
fn multiplyFields(s: SignalSet, w: vec3f) -> SignalSet {
    return SignalSet(s.key*w.x,s.fill*w.y,s.spec*w.z);
}
fn mixFields(a: SignalSet, b: SignalSet, w: vec3f) -> SignalSet {
    return SignalSet(mix(a.key,b.key,w.x),mix(a.fill,b.fill,w.y),mix(a.spec,b.spec,w.z));
}
fn storeFields(s: SignalSet, v: vec3f) -> Fields {
    return Fields(pack(vec4f(s.key,v.x)),pack(vec4f(s.fill,v.y)),pack(vec4f(s.spec,v.z)));
}

fn unproject(view: View, pixel: vec2f, z: f32) -> vec3f {
    return cameraRay(view,pixel)*z;
}
fn cellSize() -> vec2u { return vec2u(ceil(frame.crop.zw/frame.flags.x)); }
fn cellIndex(p: vec2u) -> u32 { return p.x+p.y*cellSize().x; }

// Reconstruct actual sample positions, including the phase of the sparse grid.
fn samplePos(c: vec2u, phase: f32) -> vec2f {
    let fp = vec2u(u32(phase)&1u,u32(phase)>>1u);
    return vec2f(c)*frame.flags.x+vec2f(fp)+.5;
}
fn glossAgreement(n:vec3f, m:vec3f, roughness:f32) -> f32 {
    let offset=n-m;
    let spread=.022+.61*roughness*roughness;
    return 1./sq(1.+dot(offset,offset)/sq(spread));
}
fn guideWeight(q: History, id: f32, n: vec3f, position: vec3f, qPos: vec2f, view: View, tolerance: f32) -> f32 {
    let h = unpack(q.guides);
    let same = id==unpack(q.attrs).x;
    let a = smoothstep(.76,.999,dot(n,h.xyz));
    let d = dot(n,unproject(view,qPos,h.w)-position);
    let w = 1./(1.+sq(d/tolerance));
    return select(0.,a*w,same && h.w>0.);
}

// A single caustic sample can dominate every subsequent dilated stencil.
// Bound it using corroborating paths, before it enters history or moments.
fn limitReturn(src:texture_2d<f32>, c:vec2u, value:vec3f, minimum:f32)->vec3f{
    let exposure=frame.camera.z.w;
    let center=luminance(value)*exposure;
    if(center<=minimum){return value;}
    var sum=0.;
    var peak=0.;
    for(var j=0;j<8;j++){
        let d=array<vec2i,8>(vec2i(1,0),vec2i(-1,0),vec2i(0,1),vec2i(0,-1),
            vec2i(2,2),vec2i(2,-2),vec2i(-2,2),vec2i(-2,-2))[j];
        let p=vec2i(c)+d;
        let y=luminance(textureLoad(src,p,0).rgb)*exposure;
        peak=max(peak,y);
        sum+=y;
    }
    let bound=minimum+max(0.,sum-peak)*.86;
    return value*min(1.,bound/center);
}
