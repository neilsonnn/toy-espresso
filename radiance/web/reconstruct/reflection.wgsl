@group(1) @binding(11) var finish:texture_2d<f32>;
@group(1) @binding(12) var conductor:texture_2d<f32>;
@group(1) @binding(14) var depth:texture_depth_2d;
@group(1) @binding(13) var<storage,read_write> grid:array<Entry>;

fn reflectedRadiance(o:vec3f,d:vec3f,index:f32,secondaryRays:bool)->vec4f{
    let x=intersect(o,d,FAR,false);
    if(x.index<0){return vec4f(environment(d),1.);}
    let triangle=faces[x.index];
    let slot=u32(triangle.a.w);
    let mat=surfaces[slot];
    let point=o+x.t*d;
    let normal=triangle.na.xyz*(1.-x.uv.x-x.uv.y)+triangle.nb.xyz*x.uv.x+triangle.nc.xyz*x.uv.y;
    let outward=normalize(select(normal,point-triangle.a.xyz,triangle.c.w>0.));
    let front=dot(outward,d)<0.;
    let n=select(-outward,outward,front);
    if(mat.style.w>0.){return vec4f(select(vec3f(0.),mat.glow.rgb,front),1.);}
    if(mat.glow.w>.4){return vec4f(0.);}

    // A single pixel can span a long footprint on a foreshortened face.
    // Compare plane distance at the matched sample and fade to the indirect
    // cache before the screen projection collapses to a line.
    let uv=screen(frame.camera,point);
    let q=vec2i(floor(uv.xy-frame.jitter.xy));
    var screenValue=vec4f(0.);
    if(uv.z>NEAR && all(q>=vec2i(0)) && all(q<vec2i(frame.crop.zw)) &&
       textureLoad(coverageMotion,q,0).z==mat.style.z){
        let g=textureLoad(coverageGuides,q,0);
        let incident=textureLoad(coverageColor,q,0);
        let hit=point-frame.camera.eye.xyz;
        let local=cameraRay(frame.camera,vec2f(q)+.5+frame.jitter.xy)*g.w;
        let separation=abs(dot(n,hit-local));
        if(incident.w>0. && separation<.001*g.w && dot(n,g.xyz)>.94){
            let projected=dot(n,normalize(-hit));
            let trust=smoothstep(.145,.38,projected);
            let ratio=(1.-fresnelPower(-dot(n,d)))/max(.2,1.-fresnelPower(projected));
            screenValue=vec4f(incident.rgb*clamp(ratio,.1,1.18),1.)*trust;
            if(trust==1.){return screenValue;}
        }
    }
    let position=point/SPACING;
    let plane=planeKey(position,n,slot);
    let light=probe(position,plane);
    let weight=select(1.,.41,kinetic(FADE_GRID) && frame.stability.x==0.);
    let support=weight*smoothstep(.35,7.,light.w);
    let transmission=.96*(1.-fresnelPower(-dot(n,d)))*(1.-mat.glow.w);
    let albedo=paint(mat,point,n,x.t/frame.camera.eye.w).rgb;
    var bounce=vec4f(albedo*(transmission*support/max(.01,light.w))*light.rgb,support);
    if(secondaryRays && frame.scene.y>0. && frame.scene.y<8.){
        let origin=point+n*EPS;
        var shade=vec3f(0.);
        let h=Hit(point,n,albedo,mat.base.w,mat.glow.w,vec3f(0.),-1,x.t);
        for(var j=0;j<i32(frame.scene.y);j++){
            let xi=fract(.5+index*vec2f(.381966,.8191725)+f32(j)*vec2f(.317,.677));
            let sample=propose(h,-d,origin,vec3f(0.,xi),false,j);
            if(sample.limit>0. && intersect(origin,sample.direction,sample.limit,true).index<0){
                shade+=sample.light.diffuse*albedo+min(sample.light.specular,vec3f(.32/frame.camera.z.w));
            }
        }
        let extra=probe(position/RELAY_SCALE,plane^RELAY_SALT);
        let influence=smoothstep(1.,14.,extra.w);
        shade+=albedo*transmission*extra.rgb/max(1.,extra.w)*influence;
        let fresh=.91*(1.-smoothstep(5.,8.,frame.scene.y))*(.29+.71*influence);
        bounce=bounce+(1.-bounce.w)*fresh*vec4f(shade,1.);
    }
    return screenValue+(1.-screenValue.w)*bounce;
}

fn gradientAt(p:vec2i,axis:vec2i,g:vec4f)->vec3f{
    let a=textureLoad(coverageGuides,p-axis,0);
    let b=textureLoad(coverageGuides,p+axis,0);
    let va=dot(a.xyz,g.xyz)>.79 && abs(g.w-a.w)<.025*g.w;
    let vb=dot(b.xyz,g.xyz)>.79 && abs(g.w-b.w)<.025*g.w;
    return (select(g.xyz,b.xyz,vb)-select(g.xyz,a.xyz,va))/select(1.,2.,va && vb);
}

// A glossy highlight can be narrower than the cell on a curved edge.
// Integrate its footprint and test visibility toward the strongest sample.
fn narrowGlints(p:vec2i,fallback:vec3f,mat:vec4f,metal:f32)->vec3f{
    if(mat.w<.18 || mat.w>.5 || metal<0. || frame.scene.y>8.){return fallback;}
    let g=textureLoad(coverageGuides,p,0);
    let dx=gradientAt(p,vec2i(1,0),g);
    let dy=gradientAt(p,vec2i(0,1),g);
    let slope=max(dot(dx,dx),dot(dy,dy));
    let alpha=sq(mat.w);
    let amount=smoothstep(.09,1.,slope/sq(alpha));
    if(amount<.04){return fallback;}
    let cell=vec2u(p)/u32(frame.flags.x);
    let src=sampledPixel(cell);
    let m=textureLoad(coverageMotion,p,0);
    let sameSurface=m.z==textureLoad(coverageMotion,src,0).z;
    if(!sameSurface && metal<.7){return fallback;}
    let fieldValue=colors(field[cellIndex(cell)]);
    let n=normalize(g.xyz);
    let d=cameraRay(frame.camera,vec2f(p)+.5+frame.jitter.xy);
    let v=normalize(d);
    let z=NEAR/textureLoad(depth,p,0);
    let origin=frame.camera.eye.xyz+d*z;
    let o=origin+n*EPS;
    var radiance=vec3f(0.);
    for(var j=0;j<i32(frame.scene.y);j++){
        let lamp=lights[j];
        if(lamp.center.w<=0.){continue;}
        let count=select(7,15,kinetic(WIDE_PROBE));
        var value=vec3f(0.);
        var brightest=0.;
        var ray:Candidate;
        for(var k=0;k<count;k++){
            let r=f32(k);
            let f=fract(.5+r*vec2f(.75487766,.56984029))-.5;
            let normal=normalize(n+dx*f.x+dy*f.y);
            let h=Hit(origin,normal,mat.rgb,mat.w,metal,vec3f(0.),-1,z);
            let uv=fract(.5+r*vec2f(.38196601,.81917251));
            let candidate=propose(h,-v,o,vec3f(0.,uv),false,j);
            let power=luminance(candidate.light.specular);
            if(power>brightest){ray=candidate;brightest=power;}
            if(candidate.limit>0.){value+=candidate.light.specular;}
        }
        if(brightest>.00003 && intersect(o,ray.direction,ray.limit,true).index<0){radiance+=value/f32(count);}
    }
    let diffuse=select(.011*mat.rgb/frame.camera.z.w,mat.rgb*(fieldValue.key+fieldValue.fill),sameSurface);
    let indirect=min(max(fallback-diffuse,vec3f(0.)),.02/frame.camera.z.w+.08*diffuse);
    let base=diffuse+indirect;
    let weight=.77;
    return mix(fallback,base+radiance,amount*weight);
}

fn reflectDetail(p:vec2i,fallback:vec3f)->vec3f{
    let mat=textureLoad(finish,p,0);
    let metal=textureLoad(conductor,p,0).w;
    if(metal>1.){return fallback;}
    if(mat.w>.20 || metal<.8){
        if(kinetic(BEVEL_LIGHTING)){return narrowGlints(p,fallback,mat,metal);}
        return fallback;
    }
    let g=textureLoad(coverageGuides,p,0);
    let n=normalize(g.xyz);
    let d=cameraRay(frame.camera,vec2f(p)+.5+frame.jitter.xy);
    let v=normalize(d);
    // Half precision depth error can exceed the offset and return the
    // reflector itself. Reconstruct the origin from the raster depth.
    let z=NEAR/textureLoad(depth,p,0);
    let origin=frame.camera.eye.xyz+d*z+n*EPS;
    let reflectance=mix(vec3f(.04),mat.rgb,metal);
    let fresnel=reflectance+(1.-reflectance)*fresnelPower(-dot(v,n));
    // Rotate the screen tangent into the visible hemisphere without a
    // pole on the reflector that could rotate the pattern in one frame.
    let right=frame.camera.x.xyz;
    let t=right-(n-v)*dot(n,right)/max(.03,1.-dot(v,n));
    let tangent=normalize(t-dot(t,n)*n);
    let bitangent=cross(n,tangent);
    var sum=vec4f(0.);
    let a=textureLoad(coverageGuides,p+vec2i(1,0),0).xyz;
    let b=textureLoad(coverageGuides,p+vec2i(0,1),0).xyz;
    let dx=select(vec3f(0.),a-g.xyz,dot(a,n)>.97);
    let dy=select(vec3f(0.),b-g.xyz,dot(b,n)>.97);
    // Narrow, flat mirrors have little angular spread. Rough metals
    // already get most of their energy from the sparse reconstruction.
    let planar=mat.w<.07 && max(dot(dx,dx),dot(dy,dy))<1e-6;
    let detailed=(!planar && mat.w<.185) || kinetic(WIDE_PROBE);
    let taps=select(select(5,13,detailed),25,kinetic(WIDE_PROBE));
    var peak=vec4f(0.);
    var second=0.;
    for(var j=0;j<taps;j++){
        let k=f32(j);
        let r=(k+.23)/f32(taps);
        let angle=k*2.399963;
        let slope=max(.002,sq(mat.w))*sqrt(r/(1.-r));
        let footprint=fract(.5+k*vec2f(.754877666,.56984029))-.5;
        let halfVector=normalize(n+slope*(tangent*cos(angle)+bitangent*sin(angle))+
                                 dx*footprint.x+dy*footprint.y);
        let ray=reflect(v,halfVector);
        if(dot(n,ray)>0.){
            let incoming=reflectedRadiance(origin,ray,k,detailed && kinetic(REFLECT_SHADOWS));
            sum+=incoming;
            let power=luminance(incoming.xyz);
            if(power>peak.w){second=peak.w;peak=vec4f(incoming.xyz,power);}
            else{second=max(second,power);}
        }
    }
    let support=sum.w/f32(taps);
    let strength=smoothstep(.18,.84,support)*(1.-smoothstep(.12,.21,mat.w));
    var rgb=sum.rgb;
    if(kinetic(TRIM_PROBE)){
        let cap=.18/frame.camera.z.w+max(2.*second,4.*luminance(fallback));
        rgb-=peak.xyz*(.75*max(0.,peak.w-cap)/max(peak.w,.001));
    }
    return mix(fallback,fresnel*rgb/max(1.,sum.w),.78*strength);
}
