@group(0) @binding(11) var changes:texture_2d<f32>;
fn stabilityAt(c:vec2u)->vec4f{
    let uv=(vec2f(c)+.5)*.125-.5;
    let p=vec2i(floor(uv));
    let t=fract(uv);
    let hi=vec2i(textureDimensions(changes))-1;
    let lo=vec2i(0);
    let a=textureLoad(changes,clamp(p,lo,hi),0);
    let b=textureLoad(changes,clamp(p+vec2i(1,0),lo,hi),0);
    let d=textureLoad(changes,clamp(p+vec2i(0,1),lo,hi),0);
    let e=textureLoad(changes,clamp(p+vec2i(1,1),lo,hi),0);
    return mix(mix(a,b,t.x),mix(d,e,t.x),t.y);
}

@group(0) @binding(12) var recovered:texture_2d<f32>;
fn recoverAt(c:vec2u,id:f32)->vec3f{
    if(!RECOVER){return vec3f(0.);}
    let uv=(vec2f(c)+.5)*.125-.5;
    let base=vec2i(floor(uv));
    let t=fract(uv);
    let hi=vec2i(textureDimensions(recovered))-1;
    var rgb=vec3f(0.);
    var mass=0.;
    for(var i=0;i<4;i++){
        let off=vec2i(i&1,i>>1);
        let value=textureLoad(recovered,clamp(base+off,vec2i(0),hi),0);
        let w=1.-abs(vec2f(off)-t);
        let weight=select(0.,w.x*w.y,value.w==id);
        rgb+=value.rgb*weight;
        mass+=weight;
    }
    return rgb/max(.35,mass);
}
