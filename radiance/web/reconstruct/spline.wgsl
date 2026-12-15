// Clamp separable Catmull-Rom interpolation to the valid central samples.
// The lighting history stores age in alpha, the display history stores depth.
fn historySample(source:texture_2d<f32>,base:vec2i,f:vec2f,center:vec3f,depth:f32)->vec3f{
    let a=.5*f*(1.-f);
    let u=1.-f;
    let low=-u*a;
    let high=-f*a;
    let b=u+(2.-3.*f)*a;
    let c=f+(3.*f-1.)*a;
    let x=vec4f(low.x,b.x,c.x,high.x);
    let y=vec4f(low.y,b.y,c.y,high.y);
    var value=vec3f(0.);
    var support=0.;
    var lo=vec3f(1.e8);
    var hi=vec3f(0.);
    let size=vec2i(textureDimensions(source));
    for(var j=0;j<4;j++){
        for(var i=0;i<4;i++){
            let q=base+vec2i(i-1,j-1);
            if(any(q<vec2i(0)) || any(q>=size)){continue;}
            let h=textureLoad(source,q,0);
            if(select((h.w<.1),abs(h.w-depth)>.011*depth+.0002,depth>0.)){continue;}
            let w=x[i]*y[j];
            value+=w*h.rgb;
            support+=w;
            if(i>0 && i<3 && j>0 && j<3){lo=min(lo,h.rgb);hi=max(hi,h.rgb);}
        }
    }
    let bounded=clamp(value/max(.1,support),min(lo,center),max(hi,center));
    return mix(center,bounded,smoothstep(.90,.997,support));
}
