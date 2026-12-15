override DILATION: u32 = 1u;
@group(0) @binding(1) var<storage, read> history: array<History>;
@group(0) @binding(2) var<storage, read> inputField: array<Fields>;
@group(0) @binding(3) var<storage,read_write> filtered: array<Fields>;

@compute @workgroup_size(8,8)
fn spatial(@builtin(global_invocation_id) gid: vec3u) {
    let c = gid.xy;
    if (any(c>=cellSize())) { return; }
    let i = cellIndex(c);
    let e = history[i];
    let g = unpack(e.guides);
    let attrs = unpack(e.attrs);
    let center = inputField[i];
    if (g.w<=0.) { filtered[i] = center; return; }
    let pos = samplePos(c,attrs.w)+frame.jitter.xy;
    let p = unproject(frame.camera,pos,g.w);
    let current = colors(center);
    let variance = fourth(center);
    let stats = luminances(current);
    let ages = fourth(e.value);
    let tol = g.w*(.0014+.23*f32(DILATION)*frame.flags.x/frame.camera.eye.w);
    let minimum = vec3f(.006,.021,.003)/frame.camera.z.w;
    let sigma = sqrt(variance);
    let phi = vec3f(1.45,2.2,1.65)*sigma + minimum + stats*vec3f(.07,.16,.09);
    let young = 1.-smoothstep(vec3f(1.),vec3f(6.),ages);
    let glossy = smoothstep(.04,.41,attrs.y);
    let wide = smoothstep(.5,4.5,f32(DILATION));
    let gain = vec3f(1.-wide*.8,1.,mix(.16,1.,glossy));
    var sum = current;
    var sumW = vec3f(1.);
    var varSum = variance;
    for (var dy=-1;dy<=1;dy++) {
        for (var dx=-1;dx<=1;dx++) {
            if (dx==0 && dy==0) { continue; }
            let q = vec2i(c)+vec2i(dx,dy)*i32(DILATION);
            if (any(q<vec2i(0)) || any(q>=vec2i(cellSize()))) { continue; }
            let k = cellIndex(vec2u(q));
            let other = history[k];
            let qMeta = unpack(other.attrs);
            let qPos = samplePos(vec2u(q),qMeta.w)+frame.jitter.xy;
            let gate = guideWeight(other,attrs.x,g.xyz,p,qPos,frame.camera,tol);
            if (gate<.003) { continue; }
            let field = inputField[k];
            let source = colors(field);
            let level = luminances(source);
            let neighborVariance = fourth(field);
            let error = (level-stats)/(phi+sqrt(neighborVariance)+.0001);
            let edge = 1./(1.+error*error);
            let stable = mix(edge,vec3f(1.),young*vec3f(.32,.935,.72));
            let horizontal=dx==0 || dy==0;
            var weight = gain*stable*gate*select(.25,.5,horizontal);
            if(BROAD){
                // With very few observations a zero variance estimate is uninformative.
                let count=min(ages,fourth(other.value));
                let trust=smoothstep(vec3f(1.),vec3f(6.,9.,6.),count);
                let pairSigma=sqrt(variance+neighborVariance);
                let margin=minimum+.5*(level+stats)*vec3f(.065,.17,.085);
                let distance=(level-stats)/(margin+pairSigma*vec3f(2.,2.6,2.)+.0001);
                let reject=1./(1.+distance*distance);
                let baseGain=mix(vec3f(.82,1.,.84),vec3f(.39,.95,.57),wide);
                let sharpness=mix(vec3f(.32,.05,.21),vec3f(1.),trust);
                weight=baseGain*gate*select(.39,.66,horizontal)*mix(vec3f(1.),reject,sharpness);
                weight.z*=mix(.11,1.,glossy);
                if(SOFT){weight=vec3f(gate*select(.32,.58,horizontal)*mix(vec2f(1.),reject.xy,trust.xy*.62),weight.z);}
            }
            if(ANGULAR_FILTER){
                // Along a curved surface the footprint can be long in its tangent direction.
                let dn=g.xyz-unpack(other.guides).xyz;
                let rough=min(attrs.y,qMeta.y);
                let radius=select(.058+.80*sq(rough),select(.018+.69*sq(rough),.007+.36*sq(rough),FOCUSED),TANGENT);
                // Broaden the angular footprint in dim regions without washing out the peak.
                let dim=1.-smoothstep(.009,.06,.5*(level.z+stats.z)*frame.camera.z.w);
                let scale=1.-smoothstep(.15,.27,rough);
                let width=select(radius,radius+scale*mix(0.,.04,dim),RECONNECT);
                let angular=1./(1.+dot(dn,dn)/sq(width));
                let support=min(ages.z,fourth(other.value).z);
                let uncertainty=sqrt(variance.z+neighborVariance.z);
                let residual=(level.z-stats.z)/(minimum.z+.085*(level.z+stats.z)+3.*uncertainty);
                let detail=smoothstep(1.,9.,support)*.89;
                weight.z=gate*angular*select(.43,.68,horizontal)*mix(1.,1./(1.+sq(residual)),detail);
                if(RECONNECT){
                    let edge=abs(level.z-stats.z)/(.007/frame.camera.z.w+level.z+stats.z);
                    let flat=1.-smoothstep(.09,.45,edge);
                    weight.z*=1.+dim*scale*mix(.30,1.,flat)*1.20;
                    weight.z*=mix(1.,1./(1.+sq(edge/.32)),dim*.89);
                }
                if(DILATION>8u){weight*=vec3f(.05,1.,.55);}
            }else if(POOL){
                // Wide support for a rare return, with the angular radius set by
                // the specular cone. The narrow stencils remain available.
                let rough=min(attrs.y,qMeta.y);
                let cone=.023+.064*smoothstep(.04,.18,rough)+.92*rough*rough;
                let dn=g.xyz-unpack(other.guides).xyz;
                let angular=1./(1.+dot(dn,dn)/sq(cone));
                let support=min(ages,fourth(other.value));
                let trust=smoothstep(vec3f(1.),vec3f(7.,14.,9.),support);
                let uncertainty=sqrt(variance+neighborVariance);
                let diff=level-stats;
                let scale=minimum+.5*(level+stats)*vec3f(.041,.25,.18)+uncertainty*vec3f(2.1,4.,2.75);
                let edgeWeight=1./(1.+(diff*diff)/(scale*scale+.000001));
                let reject=mix(vec3f(.32,.04,.11),vec3f(1.,.52,.90),trust);
                let spatial=gate*select(.39,.66,horizontal);
                let sharp=mix(.13,1.,smoothstep(.045,.168,rough));
                let amount=vec3f(mix(.80,.18,wide),1.12,angular*sharp*mix(1.,.75,wide));
                weight=spatial*amount*mix(vec3f(1.),edgeWeight,reject);
                if(DILATION>8u){weight*=vec3f(.05,1.,.46);}
            }else if(frame.stability.z>0.){
                let response=glossAgreement(g.xyz,unpack(other.guides).xyz,min(attrs.y,qMeta.y));
                weight.z*=response*mix(1.,.11,wide*(1.-glossy));
            }
            if(CURVE && frame.stability.x<0. && attrs.y>.38){
                let support=smoothstep(2.,10.,fourth(other.value).y);
                weight.y*=mix(1.,16.,young.y*support);
            }
            sum = accumulateFields(sum,source,weight);
            sumW += weight;
            varSum += neighborVariance*weight*weight;
        }
    }
    let inv = 1./sumW;
    let out = multiplyFields(sum,inv);
    filtered[i] = storeFields(out,varSum*inv*inv);
}
