@group(0) @binding(1) var source:texture_2d<f32>;
@group(0) @binding(2) var<storage,read_write> film:array<vec4f>;
@group(0) @binding(3) var heldOutput:texture_storage_2d<rgba16float,write>;

@group(0) @binding(4) var changeRisk:texture_2d<f32>;
@group(0) @binding(5) var<storage,read> motionBounds:array<vec4f>;

@group(0) @binding(6) var surface:texture_2d<f32>;
@group(0) @binding(7) var guide:texture_2d<f32>;

// Only reuse subpixel coverage if the view ray misses every moving body.
// Subpixel slivers can appear or vanish while the center depth stays fixed.
fn sameCoverage(pixel:vec2u)->bool{
    let eye=frame.camera.eye.xyz;
    let d=cameraRay(frame.camera,vec2f(pixel)+.5);
    let inv=1./select(d,vec3f(1e-18),abs(d)<vec3f(1e-18));
    let base=u32(frame.scene.y)*4u;
    let changes=motionBounds[base];
    if(changes.z>0.){return false;}
    for(var k=0u;k<u32(changes.x);k++){
        let row=base+4u*(1u+k);
        let margin=(.001+length(motionBounds[row].xyz-eye))/frame.camera.eye.w;
        let a=(motionBounds[row].xyz-margin-eye)*inv;
        let b=(motionBounds[row+1u].xyz+margin-eye)*inv;
        let lo=min(a,b);
        let hi=max(a,b);
        if(max(max(lo.x,lo.y),max(lo.z,0.))<=min(min(hi.x,hi.y),hi.z)){return false;}
    }
    return true;
}

// Missing subpixel paths are resolved after the ordinary temporal pass.
// Accumulate their final coverage in linear light, at the same pixel only.
@compute @workgroup_size(8,8)
fn hold(@builtin(global_invocation_id) id:vec3u){
    let size=textureDimensions(source);
    if(any(id.xy>=size)){return;}
    let i=id.x+size.x*id.y;
    let current=textureLoad(source,id.xy,0);
    let age=frame.stability.x;
    var mean=current.rgb;
    let bridge=kinetic(HOLD_COVERAGE) && age>0.;
    if(age>1. || (bridge && film[i].w<=-1.)){
        let previous=film[i].rgb;
        let change=current.rgb-previous;
        let bound=(.017/frame.camera.z.w+luminance(previous))*(.078+2./age);
        var rate=min(2./min(192.,age+1.),bound/max(abs(luminance(change)),1e-8));
        if(bridge){
            // The last live frame covers this exact pose. A per-channel
            // relative limit avoids a flash as the history starts to fill.
            let limit=abs(change)/(.015/frame.camera.z.w+previous);
            rate=min(rate,min(.19,.086/max(.001,max(limit.x,max(limit.y,limit.z)))));
        }
        mean=previous+rate*change;
    }else if(age==0. && kinetic(HOLD_COVERAGE) && frame.timing.y==0. &&
             all(frame.camera.eye==frame.previous.eye) && all(frame.camera.x==frame.previous.x) &&
             all(frame.camera.y==frame.previous.y) && all(frame.camera.z==frame.previous.z)){
        let previous=film[i];
        let valid=select(previous.w==-1.-current.w,previous.w<=-1.,kinetic(THIN_SURFACES));
        // A visible panorama is deterministic. Retaining its old color
        // would delay a change in sky intensity even on a static camera.
        let sky=frame.extra2.w<0. && textureLoad(guide,id.xy,0).w<0.;
        if(valid && !sky && sameCoverage(id.xy)){
            let evidence=textureLoad(changeRisk,id.xy/u32(frame.flags.x),0);
            let risk=evidence.w;
            let magnitude=luminance(abs(previous.rgb-current.rgb));
            let contrast=magnitude/(.022/frame.camera.z.w+luminance(previous.rgb+current.rgb));
            let stable=1.-smoothstep(.055,.225,contrast);
            var strength=select(.74*stable,.88,current.w>0.);
            if(kinetic(THIN_SURFACES)){
                strength=select(.51*stable,.91,current.w>0. || previous.w< -1.);
            }
            var retention=strength*(1.-risk);
            if(kinetic(STABLE_SAMPLES)){
                // Sparse phases can alternately see and miss a narrow bevel.
                // Reject a real light change even if the camera is stationary.
                let unchanged=1.-smoothstep(.09,.8,evidence.x);
                let safe=select(unchanged,unchanged*stable,textureLoad(surface,id.xy,0).w>.6);
                let support=select(1.-smoothstep(.36,.93,evidence.y),1.,current.w>0. || previous.w< -1.);
                let q=vec2i(id.xy);
                let neighbors=textureLoad(source,q+vec2i(1,0),0).rgb+textureLoad(source,q-vec2i(1,0),0).rgb+
                              textureLoad(source,q+vec2i(0,1),0).rgb+textureLoad(source,q-vec2i(0,1),0).rgb;
                let variation=luminance(abs(.25*neighbors-current.rgb))/(.025/frame.camera.z.w+luminance(current.rgb));
                let edge=smoothstep(.017,.128,variation)*smoothstep(.49,.73,frame.timing.x);
                retention=max(retention,.86*safe*mix(support,1.,edge));
            }
            mean=mix(mean,previous.rgb,retention);
        }
    }
    // A progressive sum has a nonnegative sample count. Never read it as
    // short-lived coverage history after resuming live motion.
    film[i]=vec4f(mean,select(current.w,-1.-current.w,age<=0.));
    textureStore(heldOutput,id.xy,vec4f(mean,current.w));
}
