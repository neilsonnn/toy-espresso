override METAL_PATHS:u32 = 0u;
@group(1) @binding(0) var normalDepth: texture_2d<f32>;
@group(1) @binding(1) var material: texture_2d<f32>;
@group(1) @binding(2) var emission: texture_2d<f32>;
@group(1) @binding(3) var zbuffer: texture_depth_2d;
@group(1) @binding(4) var directOut: texture_storage_2d<rgba16float,write>;
@group(1) @binding(5) var indirectOut: texture_storage_2d<rgba16float,write>;
@group(1) @binding(6) var specularOut: texture_storage_2d<rgba16float,write>;

@group(1) @binding(14) var differenceOut: texture_storage_2d<rgba16float,write>;

@compute @workgroup_size(8,8)
fn lighting(@builtin(global_invocation_id) gid: vec3u) {
    let size = textureDimensions(directOut);
    // FIXED_CONDUCTORS
    if (any(gid.xy >= size)) { return; }
    let pixel = min(sampledPixel(gid.xy),textureDimensions(normalDepth)-1u);
    // Keep the raw side of a split as a complete Monte Carlo estimate.
    let rawSide=frame.present.y==0. && f32(pixel.x)<frame.present.x*frame.crop.z;
    separateFocus=GLASS && projectedGlass() && !rawSide;
    let guide = textureLoad(normalDepth,pixel,0);
    let base = textureLoad(material,pixel,0);
    let glow = textureLoad(emission,pixel,0);
    let ray = cameraRay(frame.camera,vec2f(pixel)+.5+frame.jitter.xy);
    // Decide before sampling. Conditioning the budget on a bright return biases the mean.
    let glossy = glow.w >= .5 || base.w < .18;
    let paths = max(frame.sampling.z,select(0u,METAL_PATHS,glossy && guide.w>0. && glow.w>=0.));
    var signal: Signal;
    if (guide.w > 0. && glow.w >= 0.) {
        let depth = NEAR/textureLoad(zbuffer,pixel,0);
        var primary = Hit(frame.camera.eye.xyz + ray*depth,normalize(guide.xyz),base.xyz,base.w,glow.w,glow.xyz,-1,depth);
        if(GLASS && glow.w>1.){
            // Raster guides are face-forwarded. Recover which medium the camera is in.
            let exact=trace(frame.camera.eye.xyz,normalize(ray));
            if(abs(exact.metal)>1.){primary=exact;}
        }
        if((u32(frame.stability.y)&1u)!=0u){stratify(gid.xy);}
        let seed = pixelSeed(pixel + vec2u(frame.crop.xy));
        for (var i = 0u; i < paths; i++) {
            let rng = Sequence(seed,frame.sampling.y*paths+i,2u);
            if(METAL_PATHS>0u && paths==2u){radialStratum=i+1u;}
            let value = integrate(primary,-normalize(ray),rng);
            // CACHE_SAMPLE
            signal.direct += value.direct;
            signal.bounce += value.bounce;
            signal.glossy += value.glossy;
            signal.distance = value.distance;
            signal.glint += value.glint;
        }
    }
    let inv = 1./f32(paths);
    // LIGHT_DENSITY
    // Reserve the sign of glossy energy for possible shadow changes.
    var glint=select(1.,-min(signal.glint*inv,65000.),METAL_PATHS>0u);
    if(kinetic(SWEPT_BOUNDS) && (changedShadow || !enumerateLamps(0u) || lights[u32(frame.scene.y)].center.z>0.)){
        glint=.0001+abs(glint);
    }
    textureStore(directOut,gid.xy,vec4f(min(signal.direct*inv,vec3f(65000.)),glint));
    if(kinetic(PAIRED_SHADOWS)){
        let valid=canCompare() && enumerateLamps(0u);
        let delta=vec4f(response.xyz,abs(response.w))*inv;
        textureStore(differenceOut,gid.xy,select(vec4f(-1.),clamp(delta,vec4f(-65000.),vec4f(65000.)),valid));
    }
    textureStore(indirectOut,gid.xy,vec4f(min(signal.bounce*inv,vec3f(65000.)),f32(paths)));
    textureStore(specularOut,gid.xy,vec4f(min(signal.glossy*inv,vec3f(65000.)),signal.distance));
}
