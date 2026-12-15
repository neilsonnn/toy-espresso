@group(1) @binding(1) var<storage,read> energy:array<vec4u>;
@group(1) @binding(2) var guide:texture_2d<f32>;
@group(1) @binding(3) var identity:texture_2d<f32>;
@group(1) @binding(4) var pigment:texture_2d<f32>;

@group(1) @binding(5) var optics:texture_2d<f32>;
@group(1) @binding(7) var<storage,read_write> grid:array<Entry>;

// Resolve the dominant reflected and transmitted directions at display
// resolution. The path estimate supplies internal reflections and low-support
// receivers where an irradiance lookup would be unreliable.
fn sharpBranch(first:Hit,toEye:vec3f,bounce:bool)->vec4f{
    var h=first;
    var wo=toEye;
    var rgb=vec3f(1.);
    var mass=1.;
    for(var i=0u;i<8u;i++){
        var wi=reflect(-wo,h.n);
        var bias=EPS;
        if(abs(h.metal)>1.){
            let optical=dielectric(h,wo);
            if(i==0u && bounce){
                mass*=optical.fresnel;
            }else if(optical.fresnel<1.){
                mass*=1.-optical.fresnel;
                wi=optical.transmitted;
                bias=-EPS;
            }else if(i==0u){return vec4f(0.);}
        }else{
            rgb*=mix(h.albedo,vec3f(1.),fresnelPower(dot(h.n,wo)));
        }
        let hit=trace(h.p+bias*h.n,wi);
        if(hit.distance<0.){return mass*vec4f(rgb*environment(wi),1.);}
        if(hit.lamp>=0){return mass*vec4f(rgb*hit.emission,1.);}
        if(hit.metal<0.){rgb*=pow(hit.albedo,vec3f(hit.distance));}
        if(abs(hit.metal)<=1. && !(hit.metal>.8 && hit.rough<.2)){
            let p=hit.p/SPACING;
            let key=planeKey(p,hit.n,surfaceSlot);
            let fine=probe(p,key);
            let portal=frame.extra.y>0.;
            let broad=probe(p/select(RELAY_SCALE,BROAD_SCALE,portal),key^select(RELAY_SALT,BROAD_SALT,portal));
            let support=smoothstep(1.,12.,broad.w);
            let t=.96*(1.-fresnelPower(-dot(hit.n,wi)))*(1.-hit.metal);
            let detail=select(mix(.16,.85,smoothstep(2.,34.,frame.stability.x)),.06,portal);
            let estimate=mix(broad.rgb/max(1.,broad.w),fine.rgb/max(1.,fine.w),detail*smoothstep(2.,36.,fine.w));
            let incident=hit.albedo*t*estimate;
            return mass*support*vec4f(incident*rgb,1.);
        }
        h=hit;
        wo=-wi;
    }
    return vec4f(0.);
}

fn sharpGlass(p:vec2i)->vec4f{
    if(frame.flags.y!=0.){return vec4f(0.);}
    let id=textureLoad(identity,p,0).z;
    for(var i=0u;i<4u;i++){
        let offset=array<vec2i,4>(vec2i(-1,0),vec2i(1,0),vec2i(0,-1),vec2i(0,1))[i];
        if(textureLoad(identity,p+offset,0).z!=id){return vec4f(0.);}
    }
    let center=vec2f(p)+.5+frame.jitter.xy;
    var light=vec4f(0.);
    for(var i=0u;i<2u;i++){
        let offset=select(vec2f(.32,.16),vec2f(-.16,.32),frame.stability.x>0. && (frame.sampling.y&1u)==0u)*select(-1.,1.,i==0u);
        let ray=normalize(cameraRay(frame.camera,center+offset));
        // Re-intersect the triangle at the subpixel. A smooth shading normal
        // cannot locate its geometric plane near the rim of a curved object.
        let h=trace(frame.camera.eye.xyz,ray);
        if(abs(h.metal)<=1.){continue;}
        let wo=-ray;
        light+=sharpBranch(h,wo,true)+sharpBranch(h,wo,false);
    }
    return .49*light;
}

@vertex fn screenTriangle(@builtin(vertex_index) id:u32)->@builtin(position) vec4f {
    return vec4f(vec2f(f32(id&1u),f32(id>>1u))*4.-1.,0.,1.);
}

// Reconstruct focused flux separately from the broad indirect-light estimate.
// A cell covers an area, independent of which visibility phase sampled it.
@fragment fn composite(@builtin(position) pos:vec4f)->@location(0) vec4f {
    let p=vec2i(pos.xy);
    let stride=frame.flags.x;
    let count=vec2i(ceil(frame.crop.zw/stride));
    let at=pos.xy/stride;
    let cell=vec2i(at);
    let surface=textureLoad(identity,p,0).z;
    let normal=textureLoad(guide,p,0).xyz;
    let ior=textureLoad(optics,p,0).w;
    if(ior>1.){return sharpGlass(p);}
    var total=vec3f(0.);
    var den=0.;
    for(var j=-2;j<=2;j++){
        for(var i=-2;i<=2;i++){
            let q=cell+vec2i(i,j);
            if(any(q<vec2i(0)) || any(q>=count)){continue;}
            let d=vec2f(q)+.5-at;
            let weight=exp2(-.74*dot(d,d));
            den+=weight;
            let value=energy[1+q.x+q.y*count.x];
            if(value.w==0u){continue;}
            let sample=min(sampledPixel(vec2u(q)),vec2u(frame.crop.zw)-1u);
            if(textureLoad(identity,sample,0).z!=surface || dot(normal,textureLoad(guide,sample,0).xyz)<.92){continue;}
            total+=weight*vec3f(value.rgb);
        }
    }
    return vec4f(textureLoad(pigment,p,0).rgb*total/(den*16384.),0.);
}
