// Sample light -> smooth object -> visible diffuse surface. The eye
// integrator omits the same diffuse term when this pass is active.
override COUNT:u32;
override TRANSMIT:bool=false;
struct Flux {
    r:atomic<u32>, g:atomic<u32>, b:atomic<u32>, count:atomic<u32>,
}
@group(1) @binding(0) var<storage,read> areas:array<vec2f>;
@group(1) @binding(1) var normalDepth:texture_2d<f32>;
@group(1) @binding(2) var motion:texture_2d<f32>;
@group(1) @binding(3) var<storage,read_write> density:array<Flux>;

fn opticalTriangle(point:f32, count:u32)->Triangle {
    var lo=0u;
    var hi=count-1u;
    while(lo<hi){
        let middle=(lo+hi)/2u;
        if(point<areas[middle].x){hi=middle;}else{lo=middle+1u;}
    }
    return faces[u32(areas[lo].y)];
}

fn faceNormal(t:Triangle)->vec3f {
    return normalize(cross(t.b.xyz,t.c.xyz));
}

@compute @workgroup_size(64)
fn scatter(@builtin(global_invocation_id) id:vec3u) {
    if(id.x>=COUNT || frame.scene.y==0. || frame.sampling.w==0u){return;}
    let count=atomicLoad(&density[0].g);
    let area=areas[count-1u].x;
    var rng=Sequence(hash(frame.sampling.x^id.x^0x9e9a7aa3u),frame.sampling.y,0u);
    let a=drawPoint(&rng);
    let b=drawPoint(&rng);
    let c=drawPoint(&rng);
    let light=lights[lightIndex(a.x)];
    let source=light.center.xyz+light.u.xyz*(a.y-.5)+light.v.xyz*(a.z-.5);
    let tri=opticalTriangle(b.x*area,count);
    let root=sqrt(b.y);
    let uvw=vec3f(1.-root,root*(1.-b.z),root*b.z);
    let p=tri.a.xyz+uvw.y*tri.b.xyz+uvw.z*tri.c.xyz;
    let delta=source-p;
    let wi=normalize(delta);
    let lampCos=-dot(cross(light.u.xyz,light.v.xyz),wi)/light.u.w;
    if(lampCos<=0. || light.center.w<=0. || all(light.emission.rgb<=vec3f(0.))){return;}
    let normal=normalize(uvw.x*tri.na.xyz+uvw.y*tri.nb.xyz+uvw.z*tri.nc.xyz);
    if(TRANSMIT && dot(normal,wi)<=0.){return;}
    let n=select(-normal,normal,dot(normal,wi)>0.);
    let o=p+n*EPS;
    if(intersect(o,source-o,1.-EPS,true).index>=0){return;}
    let origin=makeHit(u32(tri.a.w),p,n,-1,true,length(delta));
    var receiver:Hit;
    var wo:vec3f;
    var ratio:vec3f;
    if(TRANSMIT){
        let path=throughGlass(origin,wi,&rng,0u);
        if(all(path.weight==vec3f(0.))){return;}
        receiver=path.hit;
        wo=-path.wo;
        ratio=path.weight*abs(dot(faceNormal(tri),wi));
    }else{
        wo=sampleDirection(origin,wi,c.x,c.y,c.z);
        let bsdf=evaluate(origin,wi,wo);
        if(bsdf.pdf<=0.){return;}
        receiver=trace(o,wo);
        let conversion=abs(dot(faceNormal(tri),wo))/max(dot(n,wo),1e-6);
        ratio=bsdf.specular*(dot(n,wi)*conversion/bsdf.pdf);
    }
    if(receiver.distance<=0. || receiver.lamp>=0 || abs(receiver.metal)>=1.){return;}
    let pos=screen(frame.camera,receiver.p);
    if(pos.z<=NEAR || any(pos.xy<vec2f(0.)) || any(pos.xy>=frame.crop.zw)){return;}
    let cell=vec2u(pos.xy/frame.flags.x);
    let dims=vec2u(frame.crop.zw);
    let pixel=min(sampledPixel(cell),dims-1u);
    let g=textureLoad(normalDepth,pixel,0);
    let m=textureLoad(motion,pixel,0);
    let surface=surfaces[surfaceSlot];
    if(g.w<=0. || m.z!=surface.style.z || dot(g.xyz,receiver.n)<.9){return;}
    let v=cameraRay(frame.camera,vec2f(pixel)+.5+frame.jitter.xy);
    let gap=dot(v*g.w-(receiver.p-frame.camera.eye.xyz),receiver.n);
    if(abs(gap)>.0015*g.w){return;}
    // Convert between the BSDF's shading cosines and the geometric
    // Jacobians of the two surface area measures.
    let view=cameraRay(frame.camera,pos.xy);
    let cosV=dot(receiver.n,-normalize(view));
    let cosL=dot(receiver.n,-wo);
    if(cosV<=0. || cosL<=0.){return;}
    let geometric=faceNormal(faces[traceSlot]);
    let footprint=sq(frame.camera.eye.w/(pos.z*frame.flags.x))*abs(dot(geometric,view));
    let shaderCos=cosL/max(1e-5,abs(dot(geometric,wo)));
    let diffuse=.96*(1.-receiver.metal)*(1.-fresnelPower(cosV))*(1.-fresnelPower(cosL))/PI;
    let incoming=light.emission.rgb*(light.u.w*lampCos/(light.center.w*dot(delta,delta)));
    let flux=incoming*ratio*(area/f32(COUNT));
    let value=flux*(shaderCos*diffuse*footprint);
    let index=1u+cell.x+cell.y*u32(ceil(frame.crop.z/frame.flags.x));
    let packed=vec3u(round(clamp(value,vec3f(0.),vec3f(65500.))*16384.));
    let r=atomicAdd(&density[index].r,packed.r);
    let green=atomicAdd(&density[index].g,packed.g);
    let blue=atomicAdd(&density[index].b,packed.b);
    atomicAdd(&density[index].count,1u);
    if(any(vec3u(r,green,blue)>vec3u(0xffffffffu)-packed) || any(value>vec3f(65500.))){
        atomicAdd(&density[0].count,1u);
    }
}
