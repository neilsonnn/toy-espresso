@group(0) @binding(1) var<storage, read> history: array<History>;
@group(0) @binding(2) var<storage, read> filtered: array<Fields>;
@group(0) @binding(3) var normalDepth: texture_2d<f32>;
@group(0) @binding(4) var material: texture_2d<f32>;
@group(0) @binding(5) var emission: texture_2d<f32>;
@group(0) @binding(6) var motion: texture_2d<f32>;
@group(0) @binding(7) var previous: texture_2d<f32>;
@group(0) @binding(8) var current: texture_storage_2d<rgba16float,write>;
@group(0) @binding(9) var resolved: texture_storage_2d<rgba16float,write>;

@group(0) @binding(13) var reflectedMotion:texture_2d<f32>;
@group(0) @binding(14) var displayWarp:texture_storage_2d<rgba32uint,write>;
@group(0) @binding(15) var sharpImage:texture_2d<f32>;
var<private> unsupported:bool;

fn gather(pixel: vec2u, nd: vec4f, id: f32) -> SignalSet {
    let cell = pixel/u32(frame.flags.x);
    if (frame.flags.x == 1.) { return colors(filtered[cellIndex(cell)]); }
    let pos = vec2f(pixel)+.5+frame.jitter.xy;
    let p = unproject(frame.camera,pos,nd.w);
    let tolerance = nd.w*(.0014+.6/frame.camera.eye.w);
    var sum: SignalSet;
    var sumW = vec3f(0.);
    var count=0u;
    var loose: SignalSet;
    var looseW = 0.;
    var narrow=vec3f(0.);
    var wide=vec3f(0.);
    var outer=0.;
    for (var y=-1;y<=1;y++) {
        for (var x=-1;x<=1;x++) {
            let q = vec2u(vec2i(cell)+vec2i(x,y));
            if (any(q>=cellSize())) { continue; }
            let i = cellIndex(q);
            let h = history[i];
            let sampleAt = samplePos(q,unpack(h.attrs).w)+frame.jitter.xy;
            let offset = pos-sampleAt;
            let spatial = 1./sq(1.+.42*dot(offset,offset));
            let gate = guideWeight(h,id,nd.xyz,p,sampleAt,frame.camera,tolerance);
            if(gate>.12){count++;}
            var weight = vec3f(gate*spatial);
            if(LOBE_GUIDE){
                let rough=unpack(h.attrs).y;
                let width=.013+.62*rough*rough;
                let dn=nd.xyz-unpack(h.guides).xyz;
                let axis=1./sq(1.+dot(dn,dn)/sq(width));
                weight.z*=axis;
            }
            var src = colors(filtered[i]);
            if(kinetic(SHADOW_VELOCITY) && frame.stability.x==0.){
                // Restore a fraction of the recent change lost to filtering.
                // Correct only direct illumination, with the current hue.
                let delta=textureLoad(reflectedMotion,q,0).z;
                let amount=select(.345,.125,frame.scene.y>8.);
                let bound=luminance(src.key)+.018/frame.camera.z.w;
                let correction=clamp(amount*delta/bound,-.72,.84);
                src.key=max(vec3f(0.),src.key+correction*(src.key+.018/frame.camera.z.w));
            }
            if(RECONNECT && unpack(h.attrs).y<.35){
                let point=textureLoad(sharpImage,q,0).rgb;
                src.spec+=point;
                narrow+=point*weight.z;
                let broad=gate*sqrt(spatial);
                wide+=point*broad;
                outer+=broad;
            }
            let soft = spatial*max(0.,dot(nd.xyz,unpack(h.guides).xyz));
            loose = accumulateFields(loose,src,vec3f(soft));
            looseW += soft;
            sum = accumulateFields(sum,src,weight);
            sumW += weight;
        }
    }
    let fallback=multiplyFields(loose,vec3f(1./max(looseW,.00001)));
    unsupported=RESCUE && (sumW.x<.04 || count<2u);
    if(sumW.x<.014){return fallback;}
    var result=multiplyFields(sum,1./max(sumW,vec3f(1e-10)));
    if(LOBE_GUIDE && sumW.z<1e-9){result.spec=fallback.spec;}
    if(RECONNECT && outer>.1 && sumW.z>.01){
        let high=narrow/sumW.z;
        let low=wide/outer;
        // Restrict local contrast recovery to the short-path signal.
        let gain=.6;
        let d=clamp((high-low)*gain,-.42*high,.75*high);
        result.spec+=d;
    }
    return result;
}


@compute @workgroup_size(8,8)
fn resolve(@builtin(global_invocation_id) gid: vec3u) {
    let p = gid.xy;
    if (any(p>=vec2u(frame.crop.zw))) { return; }
    let g = textureLoad(normalDepth,p,0);
    let base = textureLoad(material,p,0);
    let lamp = textureLoad(emission,p,0).xyz;
    let m = textureLoad(motion,p,0);
    let mode = i32(frame.flags.y);
    var color = select(lamp,vec3f(0.),mode==2 || mode==3);
    if(COMBINED_INPUT){
        let s=colors(filtered[cellIndex(p)]);
        color=lamp+max(base.rgb,vec3f(.085))*s.fill+s.spec;
    } else if (g.w <= 0.) {
        color = environment(normalize(cameraRay(frame.camera,vec2f(p)+.5+frame.jitter.xy)));
        if (mode!=0) { color=vec3f(0.); }
    } else if (textureLoad(emission,p,0).w>=0.) {
        let s = gather(p,g,m.z);
        color = base.rgb*(s.key+s.fill)+s.spec;
        if (mode == 1) { color = base.rgb*s.key; }
        if (mode == 2) { color = base.rgb*s.fill; }
        if (mode == 3) { color = s.spec; }
    }
    let stationary = frame.stability.x>0. && length(m.xy)<.025;
    var slip=vec4f(0.);
    if(GLIDE && (frame.stability.x<0. || portalMotion()) && base.w<.35 && textureLoad(emission,p,0).w>.8){
        let cell=p/u32(frame.flags.x);
        let h=history[cellIndex(cell)];
        if(m.z==unpack(h.attrs).x && dot(unpack(h.guides).xyz,g.xyz)>.996){
            slip=textureLoad(reflectedMotion,cell,0);
        }
    }
    let pos = vec2f(p)+m.xy+slip.xy;
    let baseCoord = vec2i(floor(pos));
    let f = fract(pos);
    var sum = vec4f(0.);
    var weight = 0.;
    var taps=vec4f(0.);
    for(var i=0;i<4;i++){
        let off = vec2i(i&1,i>>1);
        let q = baseCoord+off;
        if (any(q<vec2i(0)) || any(q>=vec2i(frame.crop.zw))) { continue; }
        let h = textureLoad(previous,q,0);
        if ((!stationary || frame.stability.w>0.) && abs(h.w-m.w-slip.z)>.008*abs(g.w)+.0002) { continue; }
        let w = 1.-abs(vec2f(off)-f);
        sum += h*w.x*w.y;
        weight += w.x*w.y;
        if(RECORD_DISPLAY){taps[i]=w.x*w.y;}
    }
    var confidence = 0.;
    var trust=0.;
    var cutoff=vec2f(.19,.64);
    if (weight>.2 && frame.timing.y==0.) {
        var prev = sum.xyz/weight;
        if(RECONNECT && weight>.96 && slip.w>.56){
            prev=historySample(previous,baseCoord,f,prev,m.w+slip.z);
        }
        if(portalMotion()){prev*=stabilityAt(p/u32(frame.flags.x)).x;}
        let l = luminance(color);
        let diff = abs(l-luminance(prev))/(.025+l+luminance(prev));
        trust = select(.77/(1.+.15*length(m.xy)+frame.flags.z*40.),-.87,stationary);
        if(RESPONSIVE){
            trust=.32/(1.+.32*length(m.xy));
            cutoff=vec2f(.04,.26);
        }
        if(STABLE_WORLD && frame.stability.x<0.){
            // A rough surface can carry radiance with the primary point.
            // Keep a shorter history for view-dependent reflection.
            let support=smoothstep(.15,.55,base.w);
            trust=mix(.55,.91,support)/(1.+mix(.09,.009,support)*length(m.xy));
            trust*=smoothstep(.15,.78,weight);
            cutoff=vec2f(.26,.78);
            if(GLIDE && slip.w>0.){
                let valid=smoothstep(.48,.92,slip.w)*smoothstep(.3,.88,weight);
                trust=select(mix(.18,.76,valid),mix(.24,.87,valid),RECONNECT);
                cutoff=select(vec2f(.16,.6),vec2f(.23,.67),RECONNECT);
            }
            if(CURVE && base.w>.38){
                let fresh=history[cellIndex(p/u32(frame.flags.x))];
                let valid=unpack(fresh.attrs).x==m.z;
                let age=smoothstep(1.,7.,fourth(fresh.value).y);
                let retained=smoothstep(.27,.9,unpack(fresh.moments).w);
                trust*=select(.0,mix(.25,1.,age*retained),valid);
            }
        }
        if(portalMotion()){
            let glossy=mix(.18,0.6,smoothstep(.34,.88,slip.w));
            trust=mix(glossy,0.82,smoothstep(.16,.5,base.w))*smoothstep(.15,.78,weight);
            cutoff=vec2f(.21,.66);
        }
        if(kinetic(CHECK_LIGHT) && frame.stability.x==0.){
            let cell=p/u32(frame.flags.x);
            let risk=textureLoad(reflectedMotion,cell,0).w;
            let same=unpack(history[cellIndex(cell)].attrs).x==m.z;
            trust*=select(0.,(1.-risk)*smoothstep(.32,.97,weight),same);
            cutoff=vec2f(.075,.32);
        }
        trust*=stabilityAt(p/u32(frame.flags.x)).w;
        confidence=select(trust*(1.-smoothstep(cutoff.x,cutoff.y,diff)),-trust,trust<0.);
        color = mix(color,prev,confidence);
    }
    if(RECORD_DISPLAY){
        // Store only the geometry-dependent support. The luminance gate
        // has to be reevaluated after every learned prediction.
        let xy=bitcast<vec2u>(baseCoord);
        let bounds=vec2u(round(100.*cutoff));
        let gate=pack2x16float(vec2f(trust,0.))|(bounds.x<<16u)|(bounds.y<<24u);
        textureStore(displayWarp,p,vec4u((xy.x&65535u)|(xy.y<<16u),gate,pack(taps/max(weight,.00001))));
    }
    let bounded = min(color,vec3f(65000.));
    textureStore(current,p,vec4f(bounded,select(g.w,-g.w,unsupported)));
    if(frame.stability.w==0.){textureStore(resolved,p,vec4f(bounded,confidence));}
}
