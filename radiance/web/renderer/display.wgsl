@group(1) @binding(0) var normalDepth: texture_2d<f32>;
@group(1) @binding(1) var material: texture_2d<f32>;
@group(1) @binding(2) var emission: texture_2d<f32>;
@group(1) @binding(3) var directLight: texture_2d<f32>;
@group(1) @binding(4) var indirect: texture_2d<f32>;
@group(1) @binding(5) var specular: texture_2d<f32>;
@group(1) @binding(6) var<storage, read> sum: array<vec4f>;
@group(1) @binding(7) var resolved: texture_2d<f32>;

@group(1) @binding(8) var motion: texture_2d<f32>;

@vertex fn fullScreen(@builtin(vertex_index) id: u32) -> @builtin(position) vec4f {
    let p = vec2f(f32((id << 1u) & 2u), f32(id & 2u));
    return vec4f(p*2.-1.,0.,1.);
}

fn displayRGB(v: vec3f) -> vec3f {
    let x = max(vec3f(0.),v*frame.camera.z.w);
    let f = clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),vec3f(0.),vec3f(1.));
    return select(1.055*pow(f,vec3f(1./2.4))-.055,12.92*f,f<=vec3f(.0031308));
}

@fragment fn display(@builtin(position) coord: vec4f) -> @location(0) vec4f {
    let p = vec2u(coord.xy);
    let mode = i32(frame.flags.y);
    let left = coord.x < frame.present.x*frame.crop.z;
    if (frame.extra.x == 1. || (left && frame.present.y > .5)) {
        let r = sum[p.y*u32(frame.crop.z)+p.x];
        let rgb = displayRGB(r.xyz/max(r.w,1.));
        if (left && frame.present.y>1.5) {
            let d = displayRGB(textureLoad(resolved,p,0).rgb)-rgb;
            return vec4f(.5+d*4.,1.);
        }
        return vec4f(rgb,1.);
    }
    let g = textureLoad(normalDepth,p,0);
    if (mode == 6) {
        let m = textureLoad(motion,p,0);
        return vec4f(.5 + m.xy*.035,.5,1.);
    }
    if (mode == 7) { return vec4f(vec3f(textureLoad(resolved,p,0).w),1.); }
    if (mode == 4) { return vec4f(g.xyz*.5+.5,1.); }
    if (mode == 5) { return vec4f(sqrt(textureLoad(material,p,0).rgb),1.); }
    var projected=vec3f(0.);
    if(g.w>0. && frame.extra2.w>0. && kinetic(RIGID_SCENE) && mode==0){
        let surface=textureLoad(emission,p,0);
        if(surface.w>=0.){
            let world=frame.camera.eye.xyz+g.w*cameraRay(frame.camera,coord.xy+frame.jitter.xy);
            projected=pinLights(world,g.xyz,textureLoad(material,p,0).rgb,surface.w);
        }
    }
    if (!left && frame.extra.x == 2.) {
        var rgb=displayRGB(textureLoad(resolved,p,0).rgb+projected);
        if(frame.stability.w==2.){
            let last=displayRGB(textureLoad(motion,p,0).rgb+projected);
            let phase=1u+((u32(frame.present.z)-6u)&3u);
            rgb=mix(last,rgb,.25*f32(phase));
        }
        return vec4f(rgb,1.);
    }
    if (g.w <= 0.) {
        let sky = environment(normalize(cameraRay(frame.camera,coord.xy+frame.jitter.xy)));
        return vec4f(displayRGB(select(vec3f(0.),sky,mode==0)),1.);
    }
    let cell = p/u32(frame.flags.x);
    let base = textureLoad(material,p,0).rgb;
    let lamp = textureLoad(emission,p,0).rgb;
    let a = textureLoad(directLight,cell,0).rgb*base+lamp;
    let b = textureLoad(indirect,cell,0).rgb*base;
    let c = textureLoad(specular,cell,0).rgb;
    var value = a+b+c+projected;
    if (mode == 1) { value = a; }
    if (mode == 2) { value = b; }
    if (mode == 3) { value = c; }
    return vec4f(displayRGB(value),1.);
}
