@group(0) @binding(1) var<storage,read> history: array<History>;
@group(0) @binding(2) var<storage,read> fine: array<Fields>;
@group(0) @binding(3) var<storage,read> wide: array<Fields>;
@group(0) @binding(4) var motion: texture_2d<f32>;
@group(0) @binding(5) var<storage,read_write> features: array<vec4f>;

@group(0) @binding(6) var<storage,read> scale1:array<Fields>;
@group(0) @binding(7) var<storage,read> scale2:array<Fields>;
@group(0) @binding(8) var<storage,read> scale3:array<Fields>;

fn diffuseLight(src:SignalSet)->vec3f{
    return src.key+src.fill;
}

fn levels(src:SignalSet)->vec2f{
    return vec2f(luminance(diffuseLight(src)),luminance(src.spec));
}

fn colorChange(current:vec3f,wideColor:vec3f,exposure:f32)->vec4f{
    let contrast=(current-wideColor)/(current+wideColor+.025/exposure);
    return vec4f(contrast,log2(1.+8.*exposure*luminance(wideColor))*.23);
}

@compute @workgroup_size(8,8)
fn extract(@builtin(global_invocation_id) gid:vec3u) {
    let c=gid.xy;
    let size=cellSize();
    if(any(c>=size)){return;}
    let i=cellIndex(c);
    let e=history[i];
    let coords=min(sampledPixel(c),textureDimensions(motion)-1u);
    let m=textureLoad(motion,coords,0);
    let attributes=unpack(e.attrs);
    let guide=unpack(e.guides);
    let exposure=frame.camera.z.w;
    let current=luminances(colors(fine[i]))*exposure;
    let radius=luminances(colors(wide[i]))*exposure;
    let deviation=sqrt(fourth(fine[i]))*exposure;
    let age=fourth(e.value).y;
    let position=samplePos(c,attributes.w)+frame.jitter.xy;
    let point=unproject(frame.camera,position,guide.w);
    var agreement=0.;
    for(var j=0u;j<4u;j++){
        let offset=array<vec2i,4>(vec2i(0,1),vec2i(1,0),vec2i(-1,0),vec2i(0,-1))[j];
        let q=vec2u(vec2i(c)+offset);
        if(any(q>=size)){continue;}
        let h=history[cellIndex(q)];
        let qt=samplePos(q,unpack(h.attrs).w)+frame.jitter.xy;
        agreement+=guideWeight(h,attributes.x,guide.xyz,point,qt,frame.camera,max(.0005,.0025*guide.w));
    }
    let slot=select(4u,8u,EXTENDED)*i;
    features[slot]=vec4f(log2(1.+current*8.)*.23,attributes.z/(abs(attributes.z)+2.));
    features[slot+1u]=vec4f((current-radius)/(.025+current+radius),attributes.y);
    features[slot+2u]=vec4f(deviation/(deviation+current+.018),age/(age+6.));
    features[slot+3u]=vec4f(log2(1.+length(m.xy))*.23,unpack(e.moments).w,
                              1.-1./(1.+frame.flags.z*24.),agreement*.25);
    if(EXTENDED){
        let start=colors(fine[i]);
        let end=colors(wide[i]);
        let base=levels(end);
        let a=levels(colors(scale1[i]));
        let b=levels(colors(scale2[i]));
        let d=levels(colors(scale3[i]));
        let eps=vec2f(.025/exposure);
        let r1=(a-base)/(a+base+eps);
        let r2=(b-base)/(b+base+eps);
        let r3=(d-base)/(d+base+eps);
        let agePair=fourth(e.value).xz;
        let duration=agePair/(agePair+6.);
        features[slot+4u]=vec4f(r1.x,r2.x,r3.x,duration.x);
        features[slot+5u]=vec4f(r1.y,r2.y,r3.y,duration.y);
        features[slot+6u]=colorChange(diffuseLight(start),diffuseLight(end),exposure);
        features[slot+7u]=colorChange(start.spec,end.spec,exposure);
    }
}
