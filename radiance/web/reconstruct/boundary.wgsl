// A conservative projected edge walk includes geometry between pixel centers.
// The tag is 2 for an edge in front of a different center surface and 1 for
// a potential boundary on the center surface, including its interior seams.
@group(1) @binding(4) var<storage,read_write> tags:array<atomic<u32>>;
@group(1) @binding(5) var<storage,read_write> activePixels:array<u32>;
@group(1) @binding(6) var<storage,read> dispatch:array<u32>;
@group(1) @binding(7) var<storage,read_write> nextDispatch:array<atomic<u32>>;
@group(1) @binding(8) var<storage,read_write> uncovered:array<vec4u>;
@group(1) @binding(9) var outputImage:texture_storage_2d<rgba16float,write>;

@compute @workgroup_size(32)
fn mark(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) lane:u32) {
    let index=group.x+65535u*group.y;
    if(index>=atomicLoad(&tags[0])){return;}
    let t=faces[index];
    if(t.c.w>0.){return;}
    let id=surfaces[u32(t.a.w)].style.z;
    let corners=array<vec3f,3>(t.a.xyz,t.a.xyz+t.b.xyz,t.a.xyz+t.c.xyz);
    var a=corners[group.z];
    var b=corners[(group.z+1u)%3u];
    let camera=frame.camera;
    let z=vec2f(dot(a-camera.eye.xyz,camera.z.xyz),dot(b-camera.eye.xyz,camera.z.xyz));
    if(all(z<vec2f(NEAR))){return;}
    if(z.x<NEAR){a=mix(a,b,(NEAR-z.x)/(z.y-z.x));}
    if(z.y<NEAR){b=mix(b,a,(NEAR-z.y)/(z.x-z.y));}
    var p=screen(camera,a);
    var q=screen(camera,b);
    let vertical=abs(p.y-q.y)>abs(p.x-q.x);
    var extent=vec2i(frame.crop.zw);
    if(vertical){p=p.yxz;q=q.yxz;extent=extent.yx;}
    if(p.x>q.x){let v=p;p=q;q=v;}
    let dx=max(q.x-p.x,1e-7);
    let end=min(i32(floor(q.x)),extent.x-1);
    for(var x=max(0,i32(floor(p.x)))+i32(lane);x<=end;x+=32){
        let ab=clamp((vec2f(f32(x),f32(x+1))-p.x)/dx,vec2f(0.),vec2f(1.));
        let yy=vec2i(floor(mix(vec2f(p.y),vec2f(q.y),ab)));
        let close=1./max(mix(1./p.z,1./q.z,ab.x),mix(1./p.z,1./q.z,ab.y));
        let bottom=min(max(yy.x,yy.y),extent.y-1);
        for(var y=max(min(yy.x,yy.y),0);y<=bottom;y++){
            let u=select(vec2i(x,y),vec2i(y,x),vertical);
            let d=textureLoad(coverageGuides,u,0).w;
            if(d>0. && close>d*1.01){continue;}
            let same=d>0. && id==textureLoad(coverageMotion,u,0).z && abs(d-close)<d*.01;
            atomicMax(&tags[1+u.x+i32(frame.crop.z)*u.y],select(2u,1u,same));
        }
    }
}

fn boundary(p:vec2i) -> bool {
    let g=textureLoad(coverageGuides,p,0);
    let id=textureLoad(coverageMotion,p,0).z;
    for(var i=0;i<4;i++){
        let q=p+array<vec2i,4>(vec2i(-1,0),vec2i(1,0),vec2i(0,-1),vec2i(0,1))[i];
        let neighbor=textureLoad(coverageGuides,q,0);
        if(g.w<0. && neighbor.w<0. && kinetic(RIGID_SCENE)){continue;}
        if(textureLoad(coverageMotion,q,0).z!=id || abs(g.w-neighbor.w)>g.w*.01 ||
           dot(g.xyz,neighbor.xyz)<.9){return true;}
    }
    return false;
}

// Integrate the HDR panorama over the projected pixel before exposure.
// A clear sky pixel needs no more intersection tests after the edge walk.
fn windowPixel(p:vec2i)->vec3f{
    let count=select(4,2,frame.camera.eye.w>850.);
    var sky=vec3f(0.);
    for(var y=0;y<count;y++){
        for(var x=0;x<count;x++){
            let st=(vec2f(f32(x),f32(y))+.5)/f32(count);
            sky+=environment(normalize(cameraRay(frame.camera,vec2f(p)+st)));
        }
    }
    return sky/f32(count*count);
}

fn reserve()->u32 {
    let index=atomicAdd(&nextDispatch[3],1u);
    if((index&63u)==0u){atomicAdd(&nextDispatch[0],1u);}
    return index;
}

@compute @workgroup_size(8,8)
fn collect(@builtin(global_invocation_id) id:vec3u) {
    let extent=vec2u(frame.crop.zw);
    if(any(id.xy>=extent)){return;}
    let p=vec2i(id.xy);
    let i=id.x+id.y*extent.x;
    let tag=atomicLoad(&tags[1u+i]);
    let c=textureLoad(coverageColor,p,0);
    let missing=c.w<0. && textureLoad(coverageGuides,p,0).w>0.;
    if(missing || tag==2u || ((tag==1u || (frame.extra.y==0. && frame.extra.z>0.)) && boundary(p))){
        activePixels[reserve()]=i;
    }else{
        var color=c.rgb;
        if(kinetic(RIGID_SCENE) && c.w<0. && frame.extra2.w<0. && frame.flags.y==0.){
            color=windowPixel(p);
        }
        if(kinetic(REFLECT_DETAIL) && frame.flags.y==0. && c.w>0.){
            color=reflectDetail(p,color);
        }
        textureStore(outputImage,p,vec4f(color,0.));
    }
}

fn location(pixel:vec2u,sample:u32)->vec2f {
    return vec2f(pixel)+.5+layerOffset(sample);
}

// Narrow inlays often have no center sample of their material anywhere
// nearby. Borrow incident diffuse light from the underlying plane and
// shade the true subpixel material instead of copying the donor color.
fn planeLight(pixel:vec2f,p:vec3f,n:vec3f,mat:Surface)->vec4f{
    if(mat.glow.w>.4 || mat.base.w<.22){return vec4f(0.,0.,0.,1.);}
    let relative=p-frame.camera.eye.xyz;
    let depth=dot(relative,frame.camera.z.xyz);
    let extent=depth/frame.camera.eye.w;
    let tol=max(.0006,extent*.52);
    let center=vec2i(pixel/frame.flags.x);
    var light=vec3f(0.);
    var glossy=vec3f(0.);
    var mass=0.;
    for(var y=-1;y<=1;y++){
        for(var x=-1;x<=1;x++){
            let q=vec2u(center+vec2i(x,y));
            if(any(q>=cellSize())){continue;}
            let src=sampledPixel(q);
            let g=textureLoad(coverageGuides,src,0);
            if(g.w<=0. || dot(g.xyz,n)<.984){continue;}
            let offset=vec2f(src)+.5+frame.jitter.xy;
            let distance=dot(cameraRay(frame.camera,offset)*g.w-relative,n);
            if(abs(distance)>tol){continue;}
            let v=colors(field[cellIndex(q)]);
            let weight=1./(1.+dot(offset-pixel,offset-pixel)+sq(distance/tol));
            light+=(v.key+v.fill)*weight;
            glossy+=v.spec*weight;
            mass+=weight;
        }
    }
    if(mass<.045){return vec4f(0.,0.,0.,1.);}
    let material=paint(mat,p,n,extent);
    return vec4f((material.rgb*light+glossy)/mass,0.);
}

// Near an emitter the narrow BRDF spans only a fraction of the source.
// Keep the regular path estimate there instead of undersampling the peak.
fn distantPanels(at:vec3f)->bool{
    for(var j=0;j<i32(frame.scene.y);j++){
        let l=lights[j];
        let d=l.center.xyz-at;
        if(l.emission.w!=0. || l.u.w>.34*dot(d,d)){return false;}
    }
    return true;
}

fn resolveRay(pos:vec2f,lane:u32)->vec4f {
    let d=cameraRay(frame.camera,pos);
    let origin=frame.camera.eye.xyz+NEAR*d;
    let h=intersect(origin,d,FAR,false);
    if(h.index<0){
        return surfaceColor(EdgeVertex(vec4f(0.),vec3f(0.),vec3f(0.),0xffffffffu,0u),pos);
    }
    let tri=faces[h.index];
    let n=tri.na.xyz*(1.-h.uv.x-h.uv.y)+tri.nb.xyz*h.uv.x+tri.nc.xyz*h.uv.y;
    let normal=select(n,origin+h.t*d-tri.a.xyz,tri.c.w>0.);
    let at=origin+h.t*d;
    let shading=surfaceColor(EdgeVertex(vec4f(0.),at,normal,u32(tri.a.w),u32(h.index)),pos);
    let mat=surfaces[u32(tri.a.w)];
    if(kinetic(BEVEL_LIGHTING) && frame.flags.y==0. && frame.scene.y>0. &&
       frame.scene.y<=6. && mat.glow.w>.62 && mat.base.w>=.205 && mat.base.w<.38 && mat.style.w<=0. && distantPanels(at)){
        let n=normalize(select(normal,-normal,dot(normal,d)>0.));
        let o=at+n*EPS;
        let hit=Hit(at,n,mat.base.rgb,mat.base.w,mat.glow.w,vec3f(0.),-1,h.t);
        let v=-normalize(d);
        var directValue=vec3f(0.);
        // Distribute the light samples across visible subpixels of thin metal.
        let count=select(1u,3u,kinetic(WIDE_PROBE));
        for(var j=0;j<i32(frame.scene.y);j++){
            for(var k=0u;k<count;k++){
                let xi=fract(.5+f32(lane*count+k)*vec2f(.75487766,.56984029)+f32(j)*vec2f(.313,.611));
                let sample=propose(hit,v,o,vec3f(0.,xi),false,j);
                if(sample.limit>0. && intersect(o,sample.direction,sample.limit,true).index<0){
                    directValue+=sample.light.specular+mat.base.rgb*sample.light.diffuse;
                }
            }
        }
        directValue/=f32(count);
        let base=select(shading.rgb,.015/frame.camera.z.w*mat.base.rgb,shading.w>0.);
        let value=directValue+min(base,.016/frame.camera.z.w*mat.base.rgb);
        let strength=.91;
        return vec4f(mix(base,value,strength),0.);
    }
    if(kinetic(THIN_SURFACES) && shading.w>0. && frame.flags.y==0.){
        return planeLight(pos,at,normalize(select(normal,-normal,dot(normal,d)>0.)),surfaces[u32(tri.a.w)]);
    }
    return shading;
}

var<workgroup> values:array<vec4f,64>;

@compute @workgroup_size(64)
fn visibilitySamples(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) lane:u32) {
    let id=64u*group.x+group.y*(64u/SAMPLES)+lane/SAMPLES;
    let valid=id<dispatch[3];
    let width=textureDimensions(outputImage).x;
    let i=activePixels[min(id,dispatch[3]-1u)];
    let pixel=vec2u(i%width,i/width);
    if(valid){values[lane]=resolveRay(location(pixel,lane%SAMPLES),lane%SAMPLES);}
    workgroupBarrier();
    if(!valid || lane%SAMPLES!=0u){return;}
    var sum=vec4f(0.);
    var mask=0u;
    for(var j=0u;j<SAMPLES;j++){
        let c=values[lane+j];
        sum+=c;
        if(c.w>0.){mask|=1u<<j;}
    }
    sum/=f32(SAMPLES);
    if(mask==0u){
        textureStore(outputImage,pixel,sum);
    }else{
        uncovered[reserve()]=vec4u(i,mask,pack(sum));
    }
}

@group(1) @binding(10) var<storage,read_write> repairs:array<vec4u>;

@compute @workgroup_size(64)
fn supplement(@builtin(global_invocation_id) id:vec3u) {
    if(id.x>=dispatch[3]){return;}
    let item=uncovered[id.x];
    let width=textureDimensions(outputImage).x;
    let p=vec2u(item.x%width,item.x/width);
    let c=unpack(item.zw);
    let n=countOneBits(item.y);
    let samples=clamp(u32(frame.crop.z*frame.crop.w)/36u/dispatch[3],min(MAX_PATHS,2u),MAX_PATHS);
    let seed=pixelSeed(p+vec2u(frame.crop.xy))^0x9c3b3219u;
    var light=vec3f(0.);
    var peak=vec3f(0.);
    var guide=vec4f(0.);
    var surface=-1.;
    for(var j=0u;j<samples;j++){
        let index=frame.sampling.y*MAX_PATHS+j;
        var mask=item.y;
        let pick=missingSlot(seed,n,samples,j,frame.sampling.y);
        for(var k=0u;k<pick;k++){mask&=mask-1u;}
        let d=normalize(cameraRay(frame.camera,location(p,firstTrailingBit(mask))));
        let hit=trace(frame.camera.eye.xyz+NEAR*d,d);
        if(hit.distance<=0. || hit.lamp>=0){continue;}
        if(j==0u){
            guide=vec4f(hit.n,hit.distance);
            surface=f32(surfaceSlot);
        }else if(surface!=f32(surfaceSlot) || dot(guide.xyz,hit.n)<.86){
            surface=-1.;
        }
        let radiance=shadeMissing(hit,-d,seed,index);
        light+=radiance;
        if(luminance(radiance)>luminance(peak)){peak=radiance;}
    }
    if(kinetic(FILTER_REPAIRS) && id.x<arrayLength(&repairs)){
        // Bound single-path excursions before sharing light. Visible
        // emitters and reconstructed center samples never enter this pass.
        if(samples>=3u){
            let others=max(light-peak,vec3f(0.));
            let cap=.34/frame.camera.z.w+5.*luminance(others)/f32(samples-1u);
            light=others+peak*min(1.,cap/max(luminance(peak),.00001));
        }
        let rgb=min(vec3f(65000.),light/f32(samples));
        repairs[id.x]=vec4u(pack(vec4f(rgb,surface)),pack(guide));
        atomicStore(&tags[item.x+1u],id.x+3u);
    }else{
        textureStore(outputImage,p,vec4f(min(vec3f(65000.),c.rgb+light*(c.w/f32(samples))),c.w));
    }
}

// Share just the missing radiance along a continuous thin surface. Each
// pixel keeps its own high-resolution visibility mask and supported colors.
@compute @workgroup_size(64)
fn reconcile(@builtin(global_invocation_id) id:vec3u) {
    if(id.x>=min(dispatch[3],arrayLength(&repairs))){return;}
    let item=uncovered[id.x];
    let size=textureDimensions(outputImage);
    let p=vec2u(item.x%size.x,item.x/size.x);
    let c=unpack(item.zw);
    let s=repairs[id.x];
    let v=unpack(s.xy);
    let g=unpack(s.zw);
    var total=vec3f(0.);
    var mass=0.;
    if(v.w>=0.){
        for(var y=-2;y<=2;y++){
            for(var x=-2;x<=2;x++){
                let q=vec2u(vec2i(p)+vec2i(x,y));
                if((x==0 && y==0) || any(q>=size)){continue;}
                let index=atomicLoad(&tags[1u+q.x+q.y*size.x]);
                if(index<3u){continue;}
                let neighbor=repairs[index-3u];
                let h=unpack(neighbor.zw);
                let color=unpack(neighbor.xy);
                if(color.w!=v.w || abs(h.w-g.w)>.024*g.w){continue;}
                let w=smoothstep(.86,.985,dot(g.xyz,h.xyz))/(1.+.38*f32(x*x+y*y));
                total+=w*color.xyz;
                mass+=w;
            }
        }
    }
    let limit=.082/frame.camera.z.w+4.*luminance(total)/max(.001,mass);
    let trust=1.-smoothstep(.6,1.7,mass)*(1.-min(1.,limit/max(.0001,luminance(v.rgb))));
    let estimate=(v.rgb*trust+total)/(1.+mass);
    textureStore(outputImage,p,vec4f(min(vec3f(65000.),c.rgb+estimate*c.w),c.w));
}
