// Evaluate diffuse light reflected in a glossy object by looking up the
// receiver in this frame's light film. A miss leaves the eye estimator intact.
fn secondaryFocus(h:Hit,wo:vec3f)->vec4f {
    let at=screen(frame.camera,h.p);
    if(at.z<=NEAR || any(at.xy<vec2f(0.)) || any(at.xy>=frame.crop.zw)){return vec4f(0.);}
    let incoming=textureLoad(normalDepth,vec2u(at.xy),0);
    if(abs(incoming.w-at.z)>.002*at.z || dot(incoming.xyz,h.n)<.95){return vec4f(0.);}
    let view=normalize(frame.camera.eye.xyz-h.p);
    let t=1.-fresnelPower(dot(h.n,view));
    if(t<.4){return vec4f(0.);}
    let pos=at.xy/frame.flags.x;
    let center=vec2i(pos);
    let extent=vec2i(ceil(frame.crop.zw/frame.flags.x));
    var sum=vec3f(0.);
    var weight=0.;
    for(var y=-1;y<=1;y++){
        for(var x=-1;x<=1;x++){
            let c=center+vec2i(x,y);
            if(any(c<vec2i(0))||any(c>=extent)){continue;}
            let v=vec2f(c)+.5-pos;
            let k=1./(1.+dot(v,v));
            let q=min(sampledPixel(vec2u(c)),vec2u(frame.crop.zw)-1u);
            let g=textureLoad(normalDepth,q,0);
            if(dot(g.xyz,h.n)<.95 || abs(g.w-at.z)>.012*at.z){continue;}
            sum+=vec3f(lightDensity[1+c.x+c.y*extent.x].rgb)*k;
            weight+=k;
        }
    }
    if(weight<.5){return vec4f(0.);}
    let scale=(1.-fresnelPower(dot(h.n,wo)))/(16384.*weight*t);
    return vec4f(sum*scale,1.);
}
