@group(0) @binding(1) var<storage,read> integral:array<vec4f>;
@group(0) @binding(2) var<storage,read> squareSum:array<f32>;
@group(0) @binding(3) var prior:texture_2d<f32>;
@group(0) @binding(4) var residual:texture_2d<f32>;
@group(0) @binding(5) var guides:texture_2d<f32>;
@group(0) @binding(6) var material:texture_2d<f32>;
@group(0) @binding(7) var outputImage:texture_storage_2d<rgba16float,write>;
@group(0) @binding(8) var lastEstimate:texture_2d<f32>;
override STEP:i32 = 1;

fn store(p:vec2i,value:vec4f) {
    textureStore(outputImage,p,clamp(value,vec4f(-65000.),vec4f(65000.)));
}

// Use the settled half of the quiet interval to suppress random speckles.
@compute @workgroup_size(8,8)
fn prefilter(@builtin(global_invocation_id) gid:vec3u) {
    if (any(gid.xy>=vec2u(frame.crop.zw))) { return; }
    let age = PRIOR_FRAMES+frame.present.z;
    let p = vec2i(gid.xy);
    let now = textureLoad(residual,p,0);
    let last = textureLoad(prior,p,0);
    store(p,select(now,mix(last,now,1./(1.+age)),age>0.));
}

// The live image is held fixed during this estimate. Unfiltered subpixel
// integrals and their second moments never use a denoised sample.
@compute @workgroup_size(8,8)
fn difference(@builtin(global_invocation_id) gid:vec3u) {
    let size = vec2u(frame.crop.zw);
    if (any(gid.xy>=size)) { return; }
    let i = gid.y*size.x+gid.x;
    let acc = integral[i];
    let mean = acc.rgb/acc.w;
    let base = textureLoad(prior,gid.xy,0).rgb;
    let measured = max(0.,squareSum[i]/acc.w-sq(luminance(mean)))/max(1.,acc.w-1.);
    let floorVar = sq((.018/frame.camera.z.w+max(luminance(mean),luminance(base)))/acc.w);
    // Subtract a fraction of the prior. Its coarse lighting guides the residual
    // while the integral can also replace high-frequency noise in the prior.
    store(vec2i(gid.xy),vec4f(mean-.17*base,measured+floorVar));
}

@compute @workgroup_size(8,8)
fn wavelet(@builtin(global_invocation_id) gid:vec3u) {
    let size = vec2i(frame.crop.zw);
    let p = vec2i(gid.xy);
    if (any(p>=size)) { return; }
    let n = floor((frame.present.z+1.)*.25);
    let x = textureLoad(residual,p,0);
    let base = textureLoad(prior,p,0).rgb;
    let g = textureLoad(guides,p,0);
    let a = textureLoad(material,p,0);
    let point = cameraRay(frame.camera,vec2f(p)+.5)*g.w;
    let tol = max(.0002,.0018*abs(g.w));
    var sum = x;
    var spread = sq(luminance(x.rgb));
    var weight = 1.;
    var noise = x.w;
    for (var dy=-2; dy<=2; dy++) {
        for (var dx=-2; dx<=2; dx++) {
            let q = p+STEP*vec2i(dx,dy);
            if (all(q==p) || any(q<vec2i(0)) || any(q>=size)) { continue; }
            let h = textureLoad(guides,q,0);
            if ((h.w<=0.) != (g.w<=0.)) { continue; }
            let tent = array<f32,3>(1.,.66666667,.16666667);
            var w = tent[abs(dx)]*tent[abs(dy)];
            if (g.w>0.) {
                let plane = cameraRay(frame.camera,vec2f(q)+.5)*h.w - point;
                let m = textureLoad(material,q,0)-a;
                let angular = (1.-dot(g.xyz,h.xyz))*mix(1150.,45.,a.w);
                w *= 1./(1.+max(angular,0.)+sq(dot(plane,g.xyz)/tol)+42.*dot(m,m));
            }
            let other = textureLoad(residual,q,0);
            let y = textureLoad(prior,q,0).rgb;
            let contrast = (y-base)/(.08/frame.camera.z.w+y+base);
            w /= 1.+12.*dot(contrast,contrast);
            // Only a resolved contrast in the independent integral can overrule
            // the live prior at newly revealed highlight edges.
            let l = luminance(x.rgb+.17*base);
            let k = luminance(other.rgb+.17*y);
            let contrastFloor = 2.5*sqrt(x.w+other.w);
            let edge = max(0.,abs(l-k)-contrastFloor);
            w /= 1.+min(49.,sq(edge/(.016/frame.camera.z.w+.08*(max(0.,l)+max(0.,k)))));
            sum += w*other;
            weight += w;
            spread += w*sq(luminance(other.rgb));
            noise += w*w*other.w;
        }
    }
    let mean = sum/weight;
    let variance = max(0.,spread/weight-sq(luminance(mean.rgb)));
    let detail = saturate1(1.-3.*mean.w/max(variance,1e-8));
    let keep = mix(sq(n/(n+1024.)),1.,detail*n/(n+29.));
    let delta = mix(mean.rgb,x.rgb,keep);
    if (STEP==11) {
        // The live prior loses its influence as the true integral converges.
        let expected = .023/frame.camera.z.w+luminance(base);
        // Stabilize the error estimate of a patch before its first rare return.
        let floorError=(1.7+1.*a.w)/(n+2.);
        let uncertainty=sqrt(mean.w)/expected;
        let uncertain=smoothstep(.035,.23,sqrt(sq(uncertainty)+sq(floorError)));
        let value = base + (delta-.83*base)*(n/(n+8.+53.*uncertain));
        let estimate=max(value,vec3f(0.));
        let old=textureLoad(lastEstimate,p,0).rgb;
        let change=abs(estimate-old)/(.014/frame.camera.z.w+max(estimate,old));
        let rate=min(.38,.1/max(.001,max(change.x,max(change.y,change.z))));
        store(p,vec4f(mix(old,estimate,rate),1.));
    } else {
        store(p,vec4f(delta,mix(noise/(weight*weight),x.w,keep)));
    }
}
