@group(0) @binding(1) var<storage,read> zero: array<Fields>;
@group(0) @binding(2) var<storage,read> one: array<Fields>;
@group(0) @binding(3) var<storage,read> two: array<Fields>;
@group(0) @binding(4) var<storage,read> three: array<Fields>;
@group(0) @binding(5) var<storage,read> four: array<Fields>;
@group(0) @binding(6) var<storage,read> logits: array<vec4f>;
@group(0) @binding(7) var<storage,read> previous: array<Fields>;
@group(0) @binding(8) var<storage,read_write> result: array<Fields>;
@group(0) @binding(9) var warp: texture_2d<u32>;

struct Stencil {
    a:vec4f, b:f32,
}
fn softmax(q:vec4f,tail:f32) -> Stencil {
    let peak=max(tail,max(max(q.x,q.y),max(q.z,q.w)));
    let a=exp(q-peak);
    let b=exp(tail-peak);
    let inv=1./(dot(a,vec4f(1.))+b);
    return Stencil(a*inv,b*inv);
}
fn gainAt(index:u32)->vec3f {
    let v=tanh(logits[index]);
    return vec3f(1.+.42*v.w)+.24*v.rgb;
}

@compute @workgroup_size(8,8)
fn mixFieldsAtCell(@builtin(global_invocation_id) gid:vec3u) {
    let c=gid.xy;
    let size=cellSize();
    if(any(c>=size)){return;}
    let i=cellIndex(c);
    let start=select(select(3u,5u,BOUNDED_GAIN),7u,SEPARATE)*i;
    let a=logits[start];
    let b=logits[start+1u];
    let k=logits[start+2u];
    var d:Stencil;
    var indirect:Stencil;
    var s:Stencil;
    var gates:vec3f;
    if(SEPARATE){
        let v=logits[start+3u];
        d=softmax(a,0.);
        indirect=softmax(b,0.);
        s=softmax(k,v.x);
        gates=v.yzw;
    }else{
        d=softmax(a,b.x);
        indirect=d;
        s=softmax(vec4f(b.zw,k.xy),k.z);
        gates=vec3f(b.y,b.y,k.w);
    }
    var blend=multiplyFields(colors(zero[i]),vec3f(d.a.x,indirect.a.x,s.a.x));
    blend=accumulateFields(blend,colors(one[i]),vec3f(d.a.y,indirect.a.y,s.a.y));
    blend=accumulateFields(blend,colors(two[i]),vec3f(d.a.z,indirect.a.z,s.a.z));
    blend=accumulateFields(blend,colors(three[i]),vec3f(d.a.w,indirect.a.w,s.a.w));
    blend=accumulateFields(blend,colors(four[i]),vec3f(d.b,indirect.b,s.b));
    if(BOUNDED_GAIN){
        // Only the fresh response gets a gain. Scaling feedback can amplify
        // a stationary surface without bound.
        blend.key*=gainAt(start+select(3u,4u,SEPARATE));
        blend.fill*=gainAt(start+select(3u,5u,SEPARATE));
        blend.spec*=gainAt(start+select(4u,6u,SEPARATE));
    }
    let sampleAt=textureLoad(warp,c,0);
    let first=bitcast<vec2i>(sampleAt.xy);
    let w=unpack(sampleAt.zw);
    var old:SignalSet;
    for(var j=0u;j<4u;j++){
        if(w[j]<=0.){continue;}
        let p=vec2u(first)+vec2u(j&1u,j>>1u);
        old=accumulateFields(old,colors(previous[cellIndex(p)]),vec3f(w[j]));
    }
    if(portalMotion()){old=multiplyFields(old,vec3f(stabilityAt(c).x));}
    let alpha=1./(1.+exp(-gates));
    let total=dot(w,vec4f(1.));
    var out=accumulateFields(multiplyFields(blend,1.-alpha*total),old,alpha);
    if(FIXED_GLOSS){
        out.spec=colors(four[i]).spec;
    }
    if(VARIANCE_GLOSS){
        let medium=colors(two[i]).spec;
        let broad=colors(four[i]).spec;
        let signal=length(medium-broad);
        let noise=sqrt(fourth(two[i]).z+fourth(four[i]).z);
        let ratio=signal/(.003/frame.camera.z.w+.05*length(medium+broad)+2.8*noise);
        let strength=mix(select(.15,.62,FOCUSED),1.,smoothstep(.3,1.4,ratio));
        let dim=1.-smoothstep(.009,.06,.5*luminance(medium+broad)*frame.camera.z.w);
        let gate=mix(.12,1.,smoothstep(.19,1.26,ratio));
        let response=select(strength,mix(strength,gate,dim),RECONNECT);
        out.spec=mix(broad,out.spec,response);
    }
    result[i]=storeFields(out,alpha*total);
}
