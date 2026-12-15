// The input lobes stay available for raw replay.
struct Record {
    position:vec3f, plane:u32, irradiance:vec3f, valid:u32, throughput:vec4u,
}
@group(1) @binding(7) var<storage,read_write> samples:array<Record>;
@group(1) @binding(8) var<storage,read_write> grid:array<Entry>;
@group(1) @binding(9) var indirectIn:texture_2d<f32>;
@group(1) @binding(10) var glossyIn:texture_2d<f32>;
@group(1) @binding(11) var sharedBounce:texture_storage_2d<rgba16float,write>;
@group(1) @binding(12) var sharedGloss:texture_storage_2d<rgba16float,write>;

override LIFETIME:f32=1.;

@compute @workgroup_size(128)
fn decay(@builtin(global_invocation_id) gid:vec3u){
    let i=gid.x;
    let n=atomicLoad(&grid[i].count);
    if(n==0u){return;}
    // Stochastic rounding lets sparse cells age out.
    let coin=f32(hash(i^hash(frame.sampling.y))>>8u)/16777216.;
    var retention=1.-1./LIFETIME;
    // Retain a short world-space history across blocker motion, reducing
    // it on emitter motion and clearing it entirely on light switches.
    if(kinetic(RETAIN_IRRADIANCE) && frame.stability.x==0.){retention=frame.timing.x;}
    var factor=1.;
    if(frame.extra.y>0. && frame.timing.x>=0.){
        // Approximate the change in available light by the opening ratio.
        // Opening the door can reveal new sources, so forget faster on a rise.
        let before=frame.timing.x;
        let ratio=(frame.scene.w+0.012)/(before+0.012);
        let severity=abs(log2(ratio));
        retention=0.58*(1.-smoothstep(.04,select(0.41,0.175,ratio>1.),severity));
        factor=clamp(pow(ratio,1.1),.6,1.5);
    }
    var keep=select(min(2048u,u32(f32(n)*retention+coin)),0u,n>=INVALID);
    if(keep==n && factor==1.){return;}
    var scale=f32(keep)/f32(n)*factor;
    let r=atomicLoad(&grid[i].r);
    let g=atomicLoad(&grid[i].g);
    let b=atomicLoad(&grid[i].b);
    if(f32(max(r,max(g,b)))*scale>4294900000.){keep=0u;scale=0.;}
    if(keep==0u){atomicStore(&grid[i].tag,0u);}
    atomicStore(&grid[i].r,u32(round(scale*f32(r))));
    atomicStore(&grid[i].g,u32(round(scale*f32(g))));
    atomicStore(&grid[i].b,u32(round(scale*f32(b))));
    atomicStore(&grid[i].count,keep);
}

fn sharedColor(rgb:vec3f)->u32{
    let peak=max(max(rgb.x,rgb.y),rgb.z);
    if(peak<=0.){return 0u;}
    let order=clamp(ceil(log2(peak)),-15.,16.);
    let v=vec3u(clamp(round(rgb*(511.*exp2(-order))),vec3f(0.),vec3f(511.)));
    return v.x|(v.y<<9u)|(v.z<<18u)|(u32(order+15.)<<27u);
}
fn saveSecondary(index:u32,value:Signal,primary:Hit,paths:u32) {
    if (index>=arrayLength(&samples)) { return; }
    samples[index].valid=0u;
    let activePath=paths==2u && primary.metal>.8 && primary.rough<.35 && dot(direction,direction)>.5;
    // Two low mantissa bits signal a cache record and a rough planar second hit.
    let spacingBits=select(0u,(bitcast<u32>(SPACING)&0xfffffffcu)|select(0u,2u,broadPlane),activePath);
    let pathColor=select(0u,sharedColor(shortLight),activePath);
    if(activePath){
        let t=select(value.distance,1000.,value.distance<0.);
        let endpoint=(primary.p+direction*t)/SPACING;
        samples[index]=Record(endpoint,0u,shortLight,spacingBits,vec4u(0u,0u,0u,pathColor));
    }else{samples[index].throughput.w=0u;}
    let e = secondary.irradiance;
    if (secondary.transmission<=0. || any(e>=vec3f(64.))) { return; }
    let p = secondary.p/SPACING;
    let plane = planeKey(p,secondary.n,secondary.surface);
    let d = secondary.diffuse;
    let s = secondary.glossy;
    let packed = vec4u(pack2x16float(d.xy),pack2x16float(vec2f(d.z,s.x)),pack2x16float(s.yz),pathColor);
    // Distant room surfaces reflect a slowly varying field. At grazing angles
    // its footprint can straddle a bright aperture, so keep the fine estimate.
    var flags=1u|spacingBits;
    if (activePath && frame.extra.y>0.) {
        let facing=dot(primary.n,normalize(frame.camera.eye.xyz-primary.p));
        let blend=smoothstep(.42,.68,facing)*smoothstep(1.125,2.5,value.distance);
        // Borrow six mantissa bits until share() restores the spacing.
        flags=(flags&0xffffff03u)|(u32(round(63.*blend))<<2u);
    }
    samples[index] = Record(p,plane,e,flags,packed);
    deposit(p,plane,e);
    // The coarse indirect grid also samples neighboring diffuse paths,
    // so a small mirror has support even at newly exposed receivers.
    if(kinetic(REFLECT_SHADOWS) && (activePath || (hash(index+frame.sampling.y*349u)&3u)==0u)){
        deposit(p/RELAY_SCALE,plane^RELAY_SALT,relayEnergy);
    }
    if(GLASS && projectedGlass() && frame.extra.y==0.){
        deposit(p/RELAY_SCALE,plane^RELAY_SALT,e);
    }
    if (frame.extra.y>0.) {
        deposit(p/BROAD_SCALE,plane^BROAD_SALT,e);
    }
}

fn deposit(p:vec3f,plane:u32,e:vec3f) {
    let key = locationKey(vec3i(floor(p)),plane);
    let slot = key & (arrayLength(&grid)-1u);
    let seen = atomicMax(&grid[slot].tag,key);
    let v = vec3u(round(e*PRECISION));
    let r = atomicAdd(&grid[slot].r,v.x);
    let g = atomicAdd(&grid[slot].g,v.y);
    let b = atomicAdd(&grid[slot].b,v.z);
    // A collision or overflow discards the whole bucket independent of invocation order.
    if ((seen!=0u && seen!=key) || any(vec3u(r,g,b) > vec3u(0xffffffffu)-v)) {
        atomicOr(&grid[slot].count,INVALID);
    }
    atomicAdd(&grid[slot].count,1u);
}

fn estimate(sample:Record) -> vec3f {
    let a=probe(sample.position,sample.plane);
    let e=sample.irradiance;
    let fine=(a.rgb-e*a.w)/(a.w+1.);
    if (sample.valid<2u || frame.extra.y==0.) { return fine; }
    let blend=f32((sample.valid>>2u)&63u)/63.;
    if (blend==0.) { return fine; }
    let b=probe(sample.position/BROAD_SCALE,sample.plane^BROAD_SALT);
    let coarse=b.rgb/max(.0001,b.w);
    // Protect reflected bright regions from spreading across the surface.
    let energy=frame.camera.z.w*max(0.,luminance(coarse));
    let attenuate=1.-smoothstep(.38*.285,.285,energy);
    return mix(fine,coarse-e,attenuate*blend*b.w/(b.w+.05));
}

@compute @workgroup_size(8,8)
fn share(@builtin(global_invocation_id) gid:vec3u) {
    let size = textureDimensions(indirectIn);
    if (any(gid.xy>=size)) { return; }
    let area = size.x*size.y;
    let bounce = textureLoad(indirectIn,gid.xy,0);
    let glossy = textureLoad(glossyIn,gid.xy,0);
    var d = vec3f(0.);
    var s = vec3f(0.);
    let count = min(u32(bounce.w),arrayLength(&samples)/area);
    for (var i=0u; i<count; i++) {
        let index=gid.y*size.x+gid.x+area*i;
        let sample = samples[index];
        if ((sample.valid&1u)==0u) { continue; }
        let change = estimate(sample);
        let mid = unpack2x16float(sample.throughput.y);
        d += change*vec3f(unpack2x16float(sample.throughput.x),mid.x);
        let response=vec3f(mid.y,unpack2x16float(sample.throughput.z));
        s+=change*response;
        if(sample.valid>1u){
            if (frame.extra.y>0.) {
                samples[index].valid=(bitcast<u32>(SPACING)&0xfffffffcu)|(sample.valid&3u);
            }
            samples[index].plane=sharedColor((sample.irradiance+change)*response);
        }
    }
    let inv = 1./bounce.w;
    textureStore(sharedBounce,gid.xy,vec4f(clamp(bounce.rgb+inv*d,vec3f(0.),vec3f(65000.)),bounce.a));
    textureStore(sharedGloss,gid.xy,vec4f(clamp(glossy.rgb+inv*s,vec3f(0.),vec3f(65000.)),glossy.a));
}
