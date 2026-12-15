@group(0) @binding(5) var<storage,read> skyMap: array<vec4u>;

// The panorama keeps its two float4 entries per direction. The optional
// compact RGBE window tile and sRGB print follow the alias table.
fn patchColor(coord:vec2f,print:bool)->vec3f{
    let size=select(vec2u(2048,1280),vec2u(512),print);
    let start=8u*u32(frame.timing.z*frame.timing.w)+select(0u,2048u*1280u,print && frame.timing.z>0.);
    let base=vec2i(floor(coord));
    let f=fract(coord);
    var value=vec3f(0.);
    for(var i=0;i<4;i++){
        let offset=vec2i(i&1,i>>1);
        let p=vec2u(clamp(base+offset,vec2i(0),vec2i(size)-1));
        let index=start+p.x+p.y*size.x;
        let bits=skyMap[index>>2u][index&3u];
        let rgb=unpack4x8unorm(bits).xyz;
        var texel:vec3f;
        if(print){texel=vec3f(.013)+.81*pow(rgb,vec3f(2.2));}
        else{texel=255.*rgb*exp2(f32(bits>>24u)-136.);}
        let w=1.-abs(f-vec2f(offset));
        value+=texel*w.x*w.y;
    }
    return value;
}

fn environmentTexel(d: vec3f) -> vec4f {
    if (frame.scene.z == 0.) { return vec4f(0.); }
    let window=kinetic(RIGID_SCENE) && frame.extra2.w<0.;
    let direction=select(d,vec3f(d.x,.99756*d.y+.06976*d.z,.99756*d.z-.06976*d.y),window);
    let w = rotateY(direction,frame.scene.w);
    let uv = vec2f(fract(atan2(w.z,w.x)/(2.*PI)+.5),acos(clamp(w.y,-1.,1.))/PI);
    let p = vec2u(min(floor(uv*frame.timing.zw),frame.timing.zw-1.));
    let e = bitcast<vec4f>(skyMap[2u*(p.x+p.y*u32(frame.timing.z))]);
    if(window){
        let tile=uv*vec2f(8192.,4096.)-vec2f(384.5,1408.5);
        if(frame.extra.w>0. && all(tile>vec2f(0.)) && all(tile<vec2f(2047.,1279.))){
            return vec4f(patchColor(tile,false)*frame.scene.z*frame.extra2.xyz,0.);
        }
        let size=vec2u(frame.timing.zw);
        let pos=uv*frame.timing.zw-.5;
        let base=vec2i(floor(pos));
        let t=fract(pos);
        var rgb=vec3f(0.);
        for(var i=0;i<4;i++){
            let offset=vec2i(i&1,i>>1);
            let xy=base+offset;
            let x=u32(xy.x+i32(size.x))%size.x;
            let y=u32(clamp(xy.y,0,i32(size.y)-1));
            let wgt=1.-abs(t-vec2f(offset));
            rgb+=bitcast<vec4f>(skyMap[2u*(x+y*size.x)]).xyz*wgt.x*wgt.y;
        }
        return vec4f(rgb*frame.scene.z*frame.extra2.xyz,0.);
    }
    return vec4f(e.xyz*frame.scene.z,e.w);
}

fn environment(d: vec3f) -> vec3f { return environmentTexel(d).xyz; }

fn sampleSky(u: f32, v: f32, w: f32) -> vec3f {
    let n = frame.timing.z * frame.timing.w;
    let y = u*n;
    let entry = bitcast<vec4f>(skyMap[2u*u32(y)+1u]);
    let index = select(u32(entry.y),u32(y),fract(y)<entry.x);
    let i = index%u32(frame.timing.z);
    let j = index/u32(frame.timing.z);
    let theta = PI/frame.timing.w;
    let azimuth = ((f32(i)+v)/frame.timing.z - .5)*2.*PI;
    let cosT = mix(cos(f32(j)*theta),cos(f32(j+1u)*theta),w);
    let sinT = sqrt(max(0.,1.-cosT*cosT));
    return rotateY(vec3f(sinT*cos(azimuth),cosT,sinT*sin(azimuth)),-frame.scene.w);
}
