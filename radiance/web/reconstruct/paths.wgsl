@group(0) @binding(16) var beforeSpot:texture_2d<f32>;
@group(0) @binding(17) var afterSpot:texture_storage_2d<rgba16float,write>;
var<private> spot:vec4f;
struct Beam { endpoint:vec3f, plane:u32, energy:vec3f, occupied:u32, coefficients:vec4u }
@group(0) @binding(15) var<storage,read> beams:array<Beam>;
fn shortPath(q:u32)->vec3f{
    return vec3f(vec3u(q,q>>9u,q>>18u)&vec3u(511u))*(exp2(f32(q>>27u)-15.)/511.);
}

struct Receiver { point:vec3f, normal:vec3f, view:vec3f }
struct Path { radiance:vec3f, bounce:vec3f, offset:vec3f, ok:bool, flat:f32 }
fn unpackPath(c:vec2u,index:u32)->Path{
    let size=cellSize();
    let b=beams[cellIndex(c)+size.x*size.y*index];
    let endpoint=b.endpoint*bitcast<f32>(b.occupied&0xfffffffcu);
    return Path(shortPath(b.coefficients.w),shortPath(b.plane),endpoint-frame.camera.eye.xyz,b.occupied>1u,f32((b.occupied>>1u)&1u));
}
fn receiver(p:vec2u,g:vec4f)->Receiver{
    let ray=cameraRay(frame.camera,vec2f(p)+.5+frame.jitter.xy);
    return Receiver(ray*g.w,normalize(g.xyz),-normalize(ray));
}
fn ggxDenom(hit:Receiver,wi:vec3f,a2:f32)->f32{
    let m=normalize(wi+hit.view);
    let slope=cross(hit.normal,m);
    return a2+dot(slope,slope);
}
// The same path endpoint can be plausible for a neighboring reflection ray.
// A normalized lobe weight approximates reconnection without a visibility ray.
fn lobeWeight(path:Path,b:Receiver,a2:f32)->f32{
    let wi=normalize(path.offset-b.point);
    let other=ggxDenom(b,wi,a2);
    return sq(a2/other);
}
fn transportSamples(c:vec2u,p:vec2u,g:vec4f,id:f32,rough:f32,observed:vec3f)->vec3f{
    let size=cellSize();
    if(!RECONNECT || rough>=.235 || g.w<=0. || textureLoad(emitters,p,0).w<=.8 ||
       arrayLength(&beams)<2u*size.x*size.y || textureLoad(indirectLight,c,0).w!=2.){return observed;}
    let a=receiver(p,g);
    let left=unpackPath(c,0u);
    let right=unpackPath(c,1u);
    if(!left.ok || !right.ok){return observed;}
    let center=.5*(left.radiance+right.radiance);
    let bounced=.5*(left.bounce+right.bounce);
    let alpha=max(.002,sq(rough));
    let a2=sq(alpha*.58);
    var radiance=vec3f(0.);
    var mass=0.;
    var planar=vec3f(0.);
    var wide=vec3f(0.);
    var extent=0.;
    var floorSum=vec3f(0.);
    var floorMass=0.;
    // Cached diffuse irradiance varies more slowly than a reflected emitter.
    let ds=sq(alpha*1.5);
    let radius=3;
    for(var y=-radius;y<=radius;y++){
        for(var x=-radius;x<=radius;x++){
            let q=vec2u(vec2i(c)+vec2i(x,y));
            if(any(q>=size)){continue;}
            let cell=sampledPixel(q);
            if(textureLoad(motion,cell,0).z!=id){continue;}
            let other=textureLoad(normalDepth,cell,0);
            if(dot(g.xyz,other.xyz)<.98){continue;}
            let b=receiver(cell,other);
            let delta=b.point-a.point;
            if(abs(dot(delta,g.xyz))>g.w*.0025){continue;}
            let v=unpackPath(q,0u);
            let w=unpackPath(q,1u);
            if(!v.ok || !w.ok){continue;}
            let neighbor=vec2f(lobeWeight(v,a,a2),lobeWeight(w,a,a2));
            let weight=1./(1.+.29*f32(x*x+y*y));
            radiance+=weight*(neighbor.x*v.radiance+neighbor.y*w.radiance);
            mass+=weight*(neighbor.x+neighbor.y);
            let w2=vec2f(lobeWeight(v,a,ds),lobeWeight(w,a,ds));
            let planarity=vec2f(v.flat,w.flat);
            extent+=weight*dot(planarity,w2);
            planar+=weight*(neighbor.x*v.flat*v.radiance+neighbor.y*w.flat*w.radiance);
            wide+=weight*(w2.x*v.flat*v.radiance+w2.y*w.flat*w.radiance);
            floorSum+=weight*(w2.x*v.bounce+w2.y*w.bounce);
            floorMass+=weight*(w2.x+w2.y);
        }
    }
    let spread=extent/max(.18,floorMass);
    // A small planar inset can form a sharp reflected edge even if its material
    // is rough. Widen only when the second surface covers much of the lobe.
    let fraction=smoothstep(.32,.68,spread);
    let plane=.5*(left.flat*left.radiance+right.flat*right.radiance);
    let detail=center-fraction*plane;
    let estimate=max(vec3f(0.),radiance-fraction*planar)/max(mass,.45);
    let bound=10.;
    let fade=1.-smoothstep(.145,.235,rough);
    spot=vec4f(estimate*(fade*min(1.,bound/(.0001+luminance(estimate)*frame.camera.z.w))),1.);
    let amount=fade*smoothstep(.18,1.32,floorMass);
    let value=(floorSum+fraction*wide)/max(floorMass,.18);
    let raw=max(vec3f(0.),observed-fade*detail-amount*(bounced+fraction*plane));
    return raw+value*amount;
}
