struct Vertex {
    @builtin(position) clip: vec4f,
    @location(0) p: vec3f,
    @location(1) n: vec3f,
    @location(2) @interpolate(flat) surface: u32,
}

fn projectVertex(index:u32, jitterOffset:vec2f) -> Vertex {
    let t = faces[index / 3u];
    let corner = index % 3u;
    let p = t.a.xyz + select(select(vec3f(0.),t.c.xyz,corner == 2u),t.b.xyz,corner == 1u);
    let n = select(select(t.na.xyz,t.nc.xyz,corner == 2u),t.nb.xyz,corner == 1u);
    let cam = frame.camera;
    let offset = p - cam.eye.xyz;
    let z = dot(offset,cam.z.xyz);
    let xy = vec2f(dot(offset,cam.x.xyz),dot(offset,cam.y.xyz))*cam.eye.w;
    let delta = viewport(cam)*0.5 - frame.crop.xy - jitterOffset - frame.crop.zw*0.5;
    let clip = (xy + delta*vec2f(1.,-1.)*z)*2./frame.crop.zw;
    return Vertex(vec4f(clip,NEAR,z),p,n,u32(t.a.w));
}

@vertex fn visibilityVertex(@builtin(vertex_index) index: u32) -> Vertex {
    return projectVertex(index,frame.jitter.xy);
}

struct Guides {
    @location(0) normalDepth: vec4f,
    @location(1) material: vec4f,
    @location(2) motion: vec4f,
    @location(3) emission: vec4f,
}

@fragment fn visibilityFragment(in: Vertex) -> Guides {
    let prev = surfaces[in.surface].toPrevious;
    return surfaceGuides(in,rotateY(in.p,prev.w)+prev.xyz);
}

fn surfaceGuides(in: Vertex, previousPoint: vec3f) -> Guides {
    let p = in.p;
    let s = surfaces[in.surface];
    let back = screen(frame.previous,previousPoint);
    let v = p - frame.camera.eye.xyz;
    let front = dot(in.n,v) < 0.;
    let n = normalize(select(-in.n,in.n,front));
    let depth = dot(v,frame.camera.z.xyz);
    let m = select(paint(s,p,n,depth/frame.camera.eye.w),vec4f(1.),s.style.w>0.);
    let motion = clamp(back.xy - in.clip.xy - frame.jitter.xy,vec2f(-32000.),vec2f(32000.));
    return Guides(vec4f(detailNormal(s,p,n,depth/frame.camera.eye.w),depth),m,vec4f(motion,s.style.z,back.z),
                  vec4f(select(vec3f(0.),s.glow.xyz,front),select(s.glow.w,-1.,s.style.w>0.)));
}
