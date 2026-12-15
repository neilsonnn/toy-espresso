struct RigidVertex {
    @builtin(position) clip:vec4f,
    @location(0) point:vec3f,
    @location(1) normal:vec3f,
    @location(2) @interpolate(flat) surface:u32,
    @location(3) @interpolate(flat) radius:f32,
    @location(4) @interpolate(flat) rotation:vec3f,
}

@vertex fn rigidVertex(@builtin(vertex_index) index:u32)->RigidVertex {
    let t=faces[index/3u];
    // The spare components of the vertex normals hold the vector part of
    // the unit quaternion from this pose to the previous displayed pose.
    let q=vec3f(t.na.w,t.nb.w,t.nc.w);
    if(t.c.w<=0.){
        let v=projectVertex(index,frame.jitter.xy);
        return RigidVertex(v.clip,v.p,v.n,v.surface,0.,q);
    }
    let corner=array<vec2f,6>(vec2f(-1.,-1.),vec2f(1.,-1.),vec2f(1.,1.),
                             vec2f(-1.,-1.),vec2f(1.,1.),vec2f(-1.,1.))[index%6u];
    let center=screen(frame.camera,t.a.xyz);
    let r=t.c.w;
    let proj=center.xy+frame.crop.xy-.5*viewport(frame.camera);
    let span=r*(frame.camera.eye.w+abs(proj))/max(NEAR,center.z-r);
    let pixel=center.xy+corner*(span+1.)-frame.jitter.xy;
    let xy=pixel/frame.crop.zw*2.-1.;
    let z=select(1.,-1.,center.z+r<NEAR);
    return RigidVertex(vec4f(xy.x,-xy.y,z,1.),t.a.xyz,vec3f(0.),u32(t.a.w),r,q);
}

struct RigidGuides {
    @location(0) normalDepth:vec4f,
    @location(1) material:vec4f,
    @location(2) motion:vec4f,
    @location(3) emission:vec4f,
    @builtin(frag_depth) depth:f32,
}

@fragment fn rigidFragment(in:RigidVertex)->RigidGuides {
    var p=in.point;
    var n=in.normal;
    var depth=in.clip.z;
    if(in.radius>0.){
        let ray=cameraRay(frame.camera,in.clip.xy+frame.jitter.xy);
        let t=ballDistance(frame.camera.eye.xyz,ray,in.point,in.radius);
        if(t<=NEAR){discard;}
        p=frame.camera.eye.xyz+ray*t;
        n=normalize(p-in.point);
        depth=NEAR/t;
    }
    let q=in.rotation;
    let w=sqrt(max(0.,1.-dot(q,q)));
    let previous=p+2.*cross(q,cross(q,p)+w*p)+surfaces[in.surface].toPrevious.xyz;
    let g=surfaceGuides(Vertex(in.clip,p,n,in.surface),previous);
    return RigidGuides(g.normalDepth,g.material,g.motion,g.emission,depth);
}
