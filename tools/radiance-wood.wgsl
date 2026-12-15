// scene.detail follows the environment alias table. Each image has two
// vec4 records describing the image and the same projection as model.js.
fn cremaWood(layer:u32, p:vec3f) -> vec3f {
    let base = 2u * u32(frame.timing.z * frame.timing.w);
    let info = skyMap[base + 2u*layer];
    let transform = bitcast<vec4f>(skyMap[base + 2u*layer + 1u]);
    let mm = vec2f(p.x, select(-p.z, p.y, info.w==2u)) * 1000.;
    let uv = (mm - transform.xy) / transform.zw + .5;
    let size = vec2i(info.xy);
    let coord = fract(vec2f(uv.x,1.-uv.y)) * vec2f(size) - .5;
    let corner = vec2i(floor(coord));
    let f = fract(coord);
    var sampleColor = vec3f(0.);
    for (var i=0; i<4; i++) {
        let d = vec2i(i&1,i>>1);
        let q = vec2u((corner+d+size)%size);
        let word = info.z + q.x + q.y*info.x;
        let srgb = unpack4x8unorm(skyMap[base+(word>>2u)][word&3u]).rgb;
        let linear = select(srgb/12.92,pow((srgb+.055)/1.055,vec3f(2.4)),srgb>vec3f(.04045));
        let w = 1. - abs(vec2f(d)-f);
        sampleColor += linear*w.x*w.y;
    }
    return sampleColor;
}
