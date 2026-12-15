@group(1) @binding(0) var<storage,read_write> sum: array<vec4f>;

fn tracePixel(pixel:vec2u,seed:u32,iteration:u32,samples:u32) -> vec3f {
    let mode = i32(frame.flags.y);
    var result = vec3f(0.);
    for (var i = 0u; i < samples; i++) {
        var rng = Sequence(seed,iteration*samples+i,0u);
        let jx = next(&rng);
        let jy = next(&rng);
        let p = vec2f(pixel) + vec2f(jx,jy);
        let ray = normalize(cameraRay(frame.camera,p));
        let first = trace(frame.camera.eye.xyz,ray);
        if (first.distance < 0.) {
            if (mode == 0) { result += environment(ray); }
        } else if (first.lamp >= 0) {
            if (mode == 0 || mode == 1) { result += first.emission; }
        } else {
            let signal = integrate(first,-ray,rng);
            if (mode == 1) { result += signal.direct*first.albedo; }
            else if (mode == 2) { result += signal.bounce*first.albedo; }
            else if (mode == 3) { result += signal.glossy; }
            else if (mode == 4) { result += first.n*.5+.5; }
            else {
                result += first.albedo*(signal.direct+signal.bounce)+signal.glossy;
                if(frame.extra.x==1.){result+=pinLights(first.p,first.n,first.albedo,first.metal);}
            }
        }
    }
    return result;
}

@compute @workgroup_size(8,8)
fn reference(@builtin(global_invocation_id) gid: vec3u) {
    if (any(gid.xy >= vec2u(frame.crop.zw))) { return; }
    let pixel = gid.xy;
    let concurrent = frame.extra.x != 1.;
    let seed = pixelSeed(pixel + vec2u(frame.crop.xy)) ^ select(0u,0x6d6e14aeu,concurrent);
    let iteration = select(frame.sampling.y,u32(frame.present.z),concurrent);
    let samples = select(frame.sampling.z,u32(frame.present.w),concurrent);
    let result = tracePixel(pixel,seed,iteration,samples);
    let index = pixel.y*u32(frame.crop.z)+pixel.x;
    let sampleSum = vec4f(result,f32(samples));
    if (iteration == 0u) { sum[index] = sampleSum; }
    else { sum[index] += sampleSum; }
}

@group(1) @binding(1) var<storage,read_write> second: array<f32>;

// The four phases take exactly one full-resolution subpixel integral per sweep.
@compute @workgroup_size(8,8)
fn refine(@builtin(global_invocation_id) gid:vec3u) {
    let tick = u32(frame.present.z);
    let pixel = gid.xy*2u + vec2u(tick & 1u, (tick>>1u) & 1u);
    if (any(pixel >= vec2u(frame.crop.zw))) { return; }
    let iteration = tick >> 2u;
    let seed = pixelSeed(pixel+vec2u(frame.crop.xy)) ^ 0xa37fd6b9u;
    let rgb = tracePixel(pixel,seed,iteration,1u);
    let index = pixel.y*u32(frame.crop.z)+pixel.x;
    let value = vec4f(rgb,1.);
    let power = sq(luminance(rgb));
    if (iteration == 0u) {
        sum[index] = value;
        second[index] = power;
    } else {
        sum[index] += value;
        second[index] += power;
    }
}
