@group(1) @binding(0) var partial:texture_2d<f32>;
@group(1) @binding(1) var result:texture_storage_2d<rgba16float,write>;
@group(1) @binding(2) var<storage,read> counts:array<u32>;
@group(1) @binding(3) var<storage,read> pixels:array<u32>;
@group(1) @binding(4) var missing:texture_multisampled_2d<f32>;

// The primitive came from a visible raster sample. Intersect its plane at the
// center of that subpixel, then project barycentrics onto the triangle.
fn recover(face:u32,pixel:vec2f)->Hit{
    let tri=faces[face];
    let ray=cameraRay(frame.camera,pixel);
    let s=frame.camera.eye.xyz-tri.a.xyz;
    let h=cross(ray,tri.c.xyz);
    let q=cross(s,tri.b.xyz);
    let det=dot(tri.b.xyz,h);
    let uv=vec2f(dot(s,h),dot(ray,q))/select(1e-18,det,abs(det)>1e-18);
    var weights=max(vec3f(0.),vec3f(1.-uv.x-uv.y,uv));
    weights/=dot(weights,vec3f(1.));
    let p=tri.a.xyz+tri.b.xyz*weights.y+tri.c.xyz*weights.z;
    let n=normalize(tri.na.xyz*weights.x+tri.nb.xyz*weights.y+tri.nc.xyz*weights.z);
    let front=dot(n,ray)<0.;
    let z=dot(p-frame.camera.eye.xyz,frame.camera.z.xyz);
    return makeHit(u32(tri.a.w),p,select(-n,n,front),i32(tri.b.w),front,z);
}

@compute @workgroup_size(64,1)
fn resampleEdge(@builtin(global_invocation_id) id:vec3u){
    if(id.x>=counts[3]){return;}
    let width=textureDimensions(result).x;
    let key=pixels[id.x];
    let pixel=vec2u(key%width,key/width);
    var sum=vec4f(0.);
    var candidates:array<u32,16>;
    var n=0u;
    for(var y=0;y<GRID.y;y++){
        for(var x=0;x<GRID.x;x++){
            let p=tileAddress(vec2i(pixel),vec2i(x,y),textureDimensions(result));
            let color=textureLoad(partial,p,0);
            sum+=color;
            if(color.w==0.){continue;}
            for(var i=0;i<SUBSAMPLES;i++){
                let face=pack4x8unorm(textureLoad(missing,p,i));
                if(face==0u){continue;}
                candidates[n]=(face-1u)*16u+u32(x+y*GRID.x);
                n++;
            }
        }
    }
    var c=sum/f32(GRID.x*GRID.y);
    let seed=pixelSeed(pixel+vec2u(frame.crop.xy))^0x9c3b3219u;
    // Keep the extra path count bounded even on fine screens and gratings.
    let budget=u32(frame.crop.z*frame.crop.w)/36u;
    let samples=clamp(budget/counts[3],1u,MAX_PATHS);
    var light=vec3f(0.);
    for(var j=0u;j<samples && n>0u;j++){
        let index=frame.sampling.y*MAX_PATHS+j;
        let item=candidates[missingSlot(seed,n,samples,j,frame.sampling.y)];
        let tile=item&15u;
        let offset=vec2u(tile%u32(GRID.x),tile/u32(GRID.x));
        var pos=vec2f(pixel)+(vec2f(offset)+.5)/vec2f(GRID);
        if(TILED){pos=vec2f(pixel)+.5+layerOffset(tile);}
        let hit=recover(item>>4u,pos);
        light+=shadeMissing(hit,normalize(frame.camera.eye.xyz-hit.p),seed,index);
    }
    textureStore(result,pixel,vec4f(min(vec3f(65000.),c.rgb+light*(c.w/f32(samples))),c.w));
}
