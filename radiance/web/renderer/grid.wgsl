struct Entry {
    tag:atomic<u32>, count:atomic<u32>, r:atomic<u32>, g:atomic<u32>, b:atomic<u32>,
}

const INVALID = 0x80000000u;
const PRECISION = 16384.;
const RELAY_SALT=0x39549697u;
const RELAY_SCALE=3.;
const BROAD_SCALE = 12.;
const BROAD_SALT = 0xaad16b1au;

fn planeKey(p:vec3f,n:vec3f,materialId:u32) -> u32 {
    let face = vec3u(round((n+1.)*7.));
    let layer = bitcast<u32>(i32(round(dot(n,p)*4.)));
    return hash((materialId<<12u) | (face.x<<8u) | (face.y<<4u) | face.z) ^ hash(layer);
}

fn locationKey(cell:vec3i,plane:u32) -> u32 {
    let p = bitcast<vec3u>(cell);
    // Nonlinear mixing between axes prevents mirrored cells sharing the same tag.
    let xy=hash(p.x+0x8da6b343u) ^ hash(p.y+0xd8163841u);
    return max(1u,hash(plane ^ xy ^ hash(p.z+0xcb1ab31fu)));
}

fn probe(position:vec3f,plane:u32) -> vec4f {
    let origin = floor(position-.5);
    let f = position-.5-origin;
    var sum = vec3f(0.);
    var total = 0.;
    for (var i=0u; i<8u; i++) {
        let corner = (vec3u(i)>>vec3u(0u,1u,2u)) & vec3u(1u);
        let key = locationKey(vec3i(origin)+vec3i(corner),plane);
        let slot = key & (arrayLength(&grid)-1u);
        let n = atomicLoad(&grid[slot].count);
        if (n==0u || n>=INVALID || atomicLoad(&grid[slot].tag)!=key) { continue; }
        let v = vec3u(atomicLoad(&grid[slot].r),atomicLoad(&grid[slot].g),atomicLoad(&grid[slot].b));
        let w = select(1.-f,f,corner!=vec3u(0u));
        let weight = w.x*w.y*w.z;
        sum += vec3f(v)*weight;
        total += f32(n)*weight;
    }
    return vec4f(sum/PRECISION,total);
}
