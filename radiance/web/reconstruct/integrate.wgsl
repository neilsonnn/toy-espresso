@group(0) @binding(0) var subsamples:texture_2d<f32>;
@group(0) @binding(1) var result:texture_storage_2d<rgba16float,write>;
@group(0) @binding(2) var<storage,read_write> counts:array<atomic<u32>>;
@group(0) @binding(3) var<storage,read_write> pixels:array<u32>;

fn integrated(pixel:vec2u)->vec4f{
    var c=vec4f(0.);
    for(var y=0;y<GRID.y;y++){
        for(var x=0;x<GRID.x;x++){
            c+=textureLoad(subsamples,tileAddress(vec2i(pixel),vec2i(x,y),textureDimensions(result)),0);
        }
    }
    return c/f32(GRID.x*GRID.y);
}

@compute @workgroup_size(8,8)
fn integrate(@builtin(global_invocation_id) id:vec3u){
    if(any(id.xy>=textureDimensions(result))){return;}
    textureStore(result,id.xy,integrated(id.xy));
}

@compute @workgroup_size(8,8)
fn compact(@builtin(global_invocation_id) id:vec3u){
    let dims=textureDimensions(result);
    if(any(id.xy>=dims)){return;}
    let color=integrated(id.xy);
    if(color.w>0.){
        let index=atomicAdd(&counts[3],1u);
        if((index&63u)==0u){atomicAdd(&counts[0],1u);}
        pixels[index]=id.x+id.y*dims.x;
    }else{
        textureStore(result,id.xy,color);
    }
}
