// Use the paths actually traced to rotate across the missing subpixels.
// Advancing by the cap skips entire surfaces when the budget is smaller.
fn missingSlot(seed:u32,count:u32,samples:u32,j:u32,tick:u32)->u32 {
    return (hash(seed)%count+tick*samples+j)%count;
}

fn shadeMissing(hit:Hit,toEye:vec3f,seed:u32,index:u32)->vec3f {
    edgePath=true;
    let v=integrate(hit,toEye,Sequence(seed,index,2u));
    switch i32(frame.flags.y) {
        case 1: { return v.direct*hit.albedo; }
        case 2: { return v.bounce*hit.albedo; }
        case 3: { return v.glossy; }
        default: { return (v.direct+v.bounce)*hit.albedo+v.glossy; }
    }
}
