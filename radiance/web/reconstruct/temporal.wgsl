@group(0) @binding(1) var normalDepth: texture_2d<f32>;
@group(0) @binding(2) var material: texture_2d<f32>;
@group(0) @binding(3) var motion: texture_2d<f32>;
@group(0) @binding(4) var directLight: texture_2d<f32>;
@group(0) @binding(5) var indirectLight: texture_2d<f32>;
@group(0) @binding(6) var specularLight: texture_2d<f32>;
@group(0) @binding(7) var<storage,read> prior: array<History>;
@group(0) @binding(8) var<storage,read_write> history: array<History>;
@group(0) @binding(9) var<storage,read_write> initial: array<Fields>;

@group(0) @binding(13) var reflectedMotion:texture_storage_2d<rgba16float,write>;
@group(0) @binding(14) var emitters:texture_2d<f32>;
var<private> displacement:vec4f;
@group(0) @binding(18) var pairedLight:texture_2d<f32>;
@group(0) @binding(10) var warp: texture_storage_2d<rgba32uint,write>;

struct Reprojected {
    base: vec2i, taps:vec4f,
    sharp:vec4f, value: SignalSet, age: vec3f, second: vec3f, confidence: f32,
}

fn reproject(nd: vec4f, m: vec4f, pos: vec2f, rough: f32, shift:vec2f) -> Reprojected {
    var h: Reprojected;
    if (frame.timing.y > 0. || m.w <= 0. || nd.w <= 0.) { return h; }
    let at = pos + m.xy;
    let world = unproject(frame.previous,at,m.w);
    var uv = (at+shift-frame.jitter.zw)/frame.flags.x-.5;
    if(PHASE_HISTORY && frame.stability.y>=2. && frame.flags.x>1.){
        // The previous coherent quarter-resolution sample sits off center.
        let phase=u32(unpack(prior[0].attrs).w);
        uv-=(vec2f(f32(phase&1u),f32(phase>>1u))-.5)*.5;
    }
    let base = vec2i(floor(uv));
    let f = fract(uv);
    h.base=base;
    var specConfidence=0.;
    let tol = max(.0006,m.w*.0016);
    for (var k=0; k<4; k++) {
        let off = vec2i(k&1,k>>1);
        let q = base+off;
        if (any(q<vec2i(0)) || any(q>=vec2i(cellSize()))) { continue; }
        let e = prior[cellIndex(vec2u(q))];
        let attrs = unpack(e.attrs);
        let qPos = samplePos(vec2u(q),attrs.w)+frame.jitter.zw;
        let a = guideWeight(e,m.z,nd.xyz,world,qPos,frame.previous,tol);
        let tap = 1.-abs(f-vec2f(off));
        let w = a*tap.x*tap.y;
        h.taps[k]=w;
        h.confidence += w;
        var specWeight=w;
        if(frame.stability.z>0. || (COMBINED_INPUT && ANGULAR_FILTER)){
            let other=unpack(e.guides).xyz;
            if(SURFACE_HISTORY){
                let spread=.055+.74*sq(min(rough,attrs.y));
                specWeight/=1.+dot(nd.xyz-other,nd.xyz-other)/sq(spread);
            }else{
                specWeight*=glossAgreement(nd.xyz,other,min(rough,attrs.y));
            }
        }
        if(COMBINED_INPUT && ANGULAR_FILTER){
            // The public signal contains both lobes. A sharp material is dominated by
            // reflection, so reject the same normal mismatch in the learned history.
            h.taps[k]=mix(specWeight,w,smoothstep(.09,.36,rough));
        }
        if(RECONNECT && rough<.35){h.sharp+=textureLoad(beforeSpot,q,0)*specWeight;}
        specConfidence+=specWeight;
        let weights=vec3f(w,w,specWeight);
        h.age += weights*fourth(e.value);
        h.value = accumulateFields(h.value,colors(e.value),weights);
        h.second += weights*unpack(e.moments).xyz;
    }
    let support=vec3f(h.confidence,h.confidence,specConfidence);
    let r = 1./max(support,vec3f(1e-6));
    h.taps *= .97*(1.-smoothstep(.09,.5,frame.flags.z))/max(.35,h.confidence);
    h.value = multiplyFields(h.value,r);
    h.second *= r;
    h.sharp*=vec4f(vec3f(r.z),r.z*smoothstep(.1,.52,specConfidence));
    if(RECONNECT && rough<.235 && h.sharp.w>.5 && specConfidence>.65 &&
       frame.stability.x<0.){
        let refined=historySample(beforeSpot,base,f,h.sharp.rgb,0.);
        h.sharp=vec4f(refined,h.sharp.w);
    }
    let specAge=h.age.z;
    h.age *= r*smoothstep(vec3f(.01),vec3f(.65),support);
    // Reprojection of a primary surface is unreliable for a moving reflected image.
    let travel = length(m.xy)+length(frame.previous.eye.xyz-frame.camera.eye.xyz)*frame.camera.eye.w/max(nd.w,.05);
    h.age.z = min(h.age.z,mix(1.,32.,rough*rough)/(1.+.022*travel)+32.*exp(-2.*travel));
    if(SURFACE_HISTORY){
        let limit=mix(9.,30.,smoothstep(.025,.5,rough))/(1.+.028*travel)+15.*exp(-travel);
        h.age.z=min(smoothstep(.025,.42,specConfidence)*r.z*specAge,limit);
    }
    if(REFLECTION_HISTORY){
        let limit=mix(1.,18.,smoothstep(.035,.37,rough))/(1.+.06*travel)+28.*exp(-1.7*travel);
        h.age.z=min(smoothstep(.01,.65,specConfidence)*r.z*specAge,limit);
    }
    if(STABLE_WORLD && frame.stability.x<0.){
        let limit=mix(3.,38.,smoothstep(.075,.6,rough))/(1.+.017*travel);
        h.age.z=min(smoothstep(.03,.55,specConfidence)*r.z*specAge,limit);
    }
    return h;
}

fn slope(p:vec2i,e:vec2i,n:vec3f,id:f32)->vec3f{
    let a=textureLoad(normalDepth,p-e,0);
    let b=textureLoad(normalDepth,p+e,0);
    let va=textureLoad(motion,p-e,0).z==id && dot(a.xyz,n)>.988;
    let vb=textureLoad(motion,p+e,0).z==id && dot(b.xyz,n)>.988;
    let delta=select(n,b.xyz,vb)-select(n,a.xyz,va);
    return delta/select(2.,4.,va && vb);
}

// Differentiate the reflection constraint with respect to a pixel on the surface.
// The last term accounts for the parallax of a finite-distance reflected point.
fn curvature(dp:vec3f,dn:vec3f,n:vec3f,v:vec3f,r:vec3f,inv:vec2f)->vec3f{
    let dv=(dp-v*dot(dp,v))*inv.x;
    let dr=reflect(dv,n)-2.*(dot(v,dn)*n+dot(v,n)*dn);
    return dr+(dp-r*dot(dp,r))*inv.y;
}

fn transport(c:vec2u,nd:vec4f,pos:vec2f,m:vec4f,rough:f32,dist:f32,h:Reprojected)->Reprojected{
    let ray=cameraRay(frame.camera,pos);
    let n=normalize(nd.xyz);
    if(dot(n,ray)>-.13){return h;}
    let point=frame.camera.eye.xyz+ray*nd.w;
    let d=point-frame.previous.eye.xyz;
    let v=normalize(d);
    let r=reflect(normalize(ray),n);
    let error=reflect(v,n)-r;
    let inv=vec2f(1./length(d),select(1./max(.2,dist),0.,dist<0.));
    let depth=nd.w/frame.camera.eye.w;
    let plane=ray/dot(n,ray);
    let x=frame.camera.x.xyz;
    let y=-frame.camera.y.xyz;
    let dx=(x-plane*dot(n,x))*depth;
    let dy=(y-plane*dot(n,y))*depth;
    let nx=slope(vec2i(c),vec2i(2,0),n,m.z);
    let ny=slope(vec2i(c),vec2i(0,2),n,m.z);
    let jx=curvature(dx,nx,n,v,r,inv);
    let jy=curvature(dy,ny,n,v,r,inv);
    let lambda=sq(.00012+.014*rough*rough);
    let a=dot(jx,jx)+lambda;
    let b=dot(jx,jy);
    let e=dot(jy,jy)+lambda;
    let t=vec2f(dot(jx,error),dot(jy,error));
    let shift=(vec2f(t.y,t.x)*b-t*vec2f(e,a))/max(1e-17,a*e-b*b);
    if(dot(shift,shift)>625.){return h;}
    let q=point+shift.x*dx+shift.y*dy;
    let local=screen(frame.previous,q);
    let qn=normalize(n+shift.x*nx+shift.y*ny);
    let warped=reproject(vec4f(qn,nd.w),vec4f(local.xy-pos,m.z,local.z),pos,rough,vec2f(0.));
    let cost=length(error+shift.x*jx+shift.y*jy);
    let faith=1.-smoothstep(.002,.016,cost);
    let accept=faith*smoothstep(.16,.74,warped.confidence)*smoothstep(0.,1.,warped.age.z);
    var result=h;
    if(GLIDE && accept>.48 && textureLoad(emitters,c,0).w>.8){
        displacement=vec4f(local.xy-pos-m.xy,local.z-m.w,accept);
        result.base=warped.base;
        result.taps=warped.taps;
    }
    result.sharp=mix(h.sharp,warped.sharp,accept);
    result.value.spec=mix(h.value.spec,warped.value.spec,accept);
    result.age.z=mix(h.age.z,warped.age.z,accept);
    result.second.z=mix(h.second.z,warped.second.z,accept);
    return result;
}

// Judge direct-light changes before feeding any of the recurrent stages.
// A surface may still project perfectly when a shadow has just moved off it.
fn illuminationChange(c:vec2u,g:vec4f,id:f32,h:Reprojected,paired:bool)->vec4f {
    var difference=vec4f(0.);
    var sum=vec3f(0.);
    var moment=0.;
    var n=0.;
    for(var y=-1;y<=1;y++){
        for(var x=-1;x<=1;x++){
            let q=vec2u(vec2i(c)+vec2i(x,y));
            if(any(q>=cellSize())){continue;}
            let px=sampledPixel(q);
            let guide=textureLoad(normalDepth,px,0);
            if(textureLoad(motion,px,0).z!=id || dot(guide.xyz,g.xyz)<.89){continue;}
            let value=textureLoad(directLight,q,0).rgb;
            sum+=value;
            moment+=sq(luminance(value));
            if(paired){difference+=textureLoad(pairedLight,q,0);}
            n+=1.;
        }
    }
    var now=sum/max(n,1.);
    let then=h.value.key;
    let sigma=sqrt(max(moment/max(n,1.)-sq(luminance(now)),0.)/max(n,1.));
    let error=luminance(abs(now-then));
    let scale=select(.022/frame.camera.z.w+.13*luminance(now+then),
                     .009/frame.camera.z.w+.064*luminance(now+then),kinetic(SENSITIVE_LIGHT_CHECK));
    var delta=smoothstep(.55,2.25,(error-1.15*sigma)/scale);
    if(paired){
        let v=difference/max(n,1.);
        let diffuse=luminance(abs(v.rgb));
        let response=(diffuse+.65*v.w)/(.012/frame.camera.z.w+.1*luminance(now+then));
        let change=smoothstep(.14,1.1,response);
        // During scene motion the reflection-warp buffer carries the direct
        // change, geometric confidence, signed irradiance slope and risk.
        displacement.x=response;
        displacement.z=luminance(v.rgb);
        delta=max(change*.88,delta*mix(.035,1.,change));
    }
    return vec4f(now,max(delta,1.-smoothstep(.2,.87,h.confidence)));
}

@compute @workgroup_size(8,8)
fn temporal(@builtin(global_invocation_id) gid: vec3u) {
    let c = gid.xy;
    if (any(c>=cellSize())) { return; }
    let pixel = min(sampledPixel(c),vec2u(frame.crop.zw)-1u);
    let pos = vec2f(pixel)+.5+frame.jitter.xy;
    let nd = textureLoad(normalDepth,pixel,0);
    let m = textureLoad(motion,pixel,0);
    let surface=textureLoad(material,pixel,0);
    var spec=textureLoad(specularLight,c,0);
    var s=inputSignals(COMBINED_INPUT,textureLoad(directLight,c,0).rgb,textureLoad(indirectLight,c,0).rgb,spec.rgb,surface);
    s.spec=transportSamples(c,pixel,nd,m.z,surface.w,s.spec);
    if(TRIM_PATHS){
        s.fill=limitReturn(indirectLight,c,s.fill,.55)+recoverAt(c,m.z);
        let energy=textureLoad(directLight,c,0).w;
        let evidence=select(max(0.,-energy),abs(energy),kinetic(SWEPT_BOUNDS))*frame.camera.z.w;
        let threshold=mix(.72,.18,smoothstep(.15,.55,surface.w));
        let limit=SHORT_LIMIT*(1.-smoothstep(.26,.43,surface.w));
        let relax=select(0.,smoothstep(.27,.78,surface.w)*min(evidence,4.),RECONNECT);
        s.spec=limitReturn(specularLight,c,s.spec,threshold+min(evidence,limit)+relax);
    }
    if(COMBINED_INPUT){spec=vec4f(0.);}
    let rough=surface.w;
    var h=reproject(nd,m,pos,rough,vec2f(0.));
    if(CURVE && (frame.stability.x<0. || portalMotion()) && nd.w>0. && m.w>0. && rough<.35 && spec.w!=0.){
        h=transport(pixel,nd,pos,m,rough,spec.w,h);
    }
    var risk=0.;
    if(kinetic(CHECK_LIGHT) && frame.stability.x==0. && nd.w>0.){
        var change=vec4f(s.key,1.-smoothstep(.2,.87,h.confidence));
        if(!kinetic(SWEPT_BOUNDS) || textureLoad(directLight,c,0).w>0.){
            var paired=kinetic(PAIRED_SHADOWS) && textureLoad(pairedLight,c,0).w>=0.;
            if(paired){
                // The paired rays hold the receiving point fixed. For an
                // object that moved, use the ordinary reprojection test.
                let point=frame.camera.eye.xyz+unproject(frame.camera,pos,nd.w);
                let priorPos=screen(frame.previous,point);
                paired=length(priorPos.xy-pos-m.xy)<.22 && abs(priorPos.z-m.w)<.0015*nd.w;
            }
            change=illuminationChange(c,nd,m.z,h,paired);
            if(!paired){displacement.x=change.w;}
        }
        risk=change.w;
        h.taps*=1.-.98*risk;
        h.sharp.w*=1.-risk;
        displacement.y=h.confidence;
        displacement.w=risk;
    }
    if(GLIDE){textureStore(reflectedMotion,c,displacement);}
    if(VIRTUAL && frame.timing.y==0. && nd.w>0. && m.w>0. && rough<.38 && spec.w!=0.){
        let ray=unproject(frame.camera,pos,nd.w);
        let point=ray+frame.camera.eye.xyz;
        let travel=length(frame.previous.eye.xyz-frame.camera.eye.xyz);
        let local=screen(frame.previous,point).xy;
        if(travel>1e-5 && length(pos+m.xy-local)<.15){
            // Reflecting the secondary hit behind a plane extends the viewing ray.
            let hit=point+normalize(ray)*select(spec.w,1000.,spec.w<0.);
            let offset=screen(frame.previous,hit).xy-local;
            let mirror=reproject(nd,m,pos,rough,offset);
            let support=smoothstep(.28,.88,mirror.confidence)*(1.-smoothstep(.06,.38,rough));
            h.value.spec=mix(h.value.spec,mirror.value.spec,support);
            h.age.z=mix(h.age.z,mirror.age.z,support);
            h.second.z=mix(h.second.z,mirror.second.z,support);
        }
    }
    var trust=stabilityAt(c);
    if(portalMotion()){
        let matte=smoothstep(.16,.5,rough);
        trust.w*=mix(0.8,1.,matte);
        h.sharp=vec4f(h.sharp.rgb*trust.x,h.sharp.w);
    }
    if(LIGHT_RATIO || portalMotion()){
        let before=luminances(h.value);
        h.value.key*=trust.xyz;
        h.value.fill*=trust.xyz;
        h.value.spec*=trust.xyz;
        let gain=(luminances(h.value)+.00001)/(before+.00001);
        h.second*=gain*gain;
        trust=vec4f(trust.w);
    }
    if(spot.w>0.){
        let ageLimit=select(3.,32.,frame.stability.x>0.);
        let live=min(ageLimit,h.sharp.w);
        let stable=trust.w*live/(1.+(1.-trust.w)*live);
        spot=vec4f(mix(spot.rgb,h.sharp.rgb,stable/(stable+1.)),stable+1.);
    }
    if(RECONNECT){textureStore(afterSpot,c,spot);}
    h.taps*=trust.w;
    if(CURVE && frame.stability.x<0. && rough>.38){
        h.taps*=mix(.28,1.,smoothstep(.5,3.,h.age.y));
    }
    textureStore(warp,c,vec4u(bitcast<vec2u>(h.base),pack(h.taps)));
    let mean = luminances(h.value);
    let sigma = sqrt(abs(h.second-mean*mean));
    let y = luminances(s);
    var maxAge = vec3f(18.,39.,23.)/(1.+frame.flags.z*vec3f(175.,94.,132.));
    if(portalMotion()){maxAge=vec3f(1.,3.,3.);}
    var old = min(h.age,maxAge);
    if(kinetic(CHECK_LIGHT)){
        let reduction=risk*vec3f(.98,.44,.86);
        old*=(1.-reduction)/(1.+reduction*old);
    }
    if(LIMIT_HISTORY){old=min(old,vec3f(AGE_LIMIT));}
    let delta = abs(y-mean);
    let deviation = delta/(.13+mean*.25+sigma);
    // Only sustained low-variance direct illumination responds to one-frame rejection.
    old.x *= 1.-.81*smoothstep(3.,10.,deviation.x)*smoothstep(3.,12.,h.age.x);
    old *= 1.-smoothstep(.16,.53,frame.flags.z);
    if(REACTIVE){
        let retention=min(trust.xyz,vec3f(trust.w));
        old*=retention/(1.+(1.-retention)*old);
    }
    let a = 1./(1.+old);
    let color = mixFields(h.value,s,a);
    let mu = luminances(color);
    let second = mix(h.second,y*y,a);
    let phase = pixel - c * u32(frame.flags.x);
    let attrs = vec4f(m.z,rough,spec.w,f32(phase.x+phase.y*2u));
    let i = cellIndex(c);
    history[i] = History(pack(nd),pack(attrs),storeFields(color,old+1.),pack(vec4f(second,h.confidence)));
    let variance = max(abs(second-mu*mu),.000001*mu*mu);
    initial[i] = storeFields(color,variance*a);
}
