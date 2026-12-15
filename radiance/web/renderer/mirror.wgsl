// Two collimated pin spots follow the rotating mirror. Find the ideal
// specular point, snap to the physical band and check its actual beam.
// The receiver visibility ray is only needed inside a beam footprint.
fn beam(delta:vec3f,n:vec3f,metal:f32,source:vec3f)->f32{
    let center=vec3f(frame.extra.w,frame.extra2.xy);
    let point=center+delta;
    let range=length(delta);
    let r=.465;
    if(range<r+.012){
        if(metal<.95){return 0.;}
        let eye=normalize(frame.camera.eye.xyz-point);
        let error=reflect(-source,n)-eye;
        return 8.*exp2(-590.*dot(error,error));
    }

    let bisector=source+delta/range;
    if(dot(bisector,bisector)<.067){return 0.;}
    var ideal=normalize(bisector);
    for(var i=0;i<3;i++){
        ideal=normalize(source+normalize(delta-r*ideal));
    }
    let step=PI/22.;
    let latitude=(floor(asin(clamp(ideal.y,-.99999,.99999))/step)+.5)*step;
    let sides=max(3.,round(44.*cos(latitude)));
    let turn=2.*PI/sides;
    let spin=frame.extra2.z;
    let a=(floor((atan2(ideal.x,ideal.z)-spin)/turn)+.5)*turn+spin;
    let normal=vec3f(sin(a)*cos(latitude),sin(latitude),cos(a)*cos(latitude));
    let incidence=dot(source,normal);
    if(incidence<=.10){return 0.;}
    let direction=reflect(-source,normal);
    let segment=delta-r*normal;
    let t=dot(segment,direction);
    let rim=clamp(-dot(direction,n),0.,1.);
    if(t<=0. || rim<=0.){return 0.;}
    let e=segment-t*direction;
    let radius=.034+t*.014;
    let d2=dot(e,e)/sq(radius);
    if(d2>=2.25){return 0.;}
    if(intersect(point+n*EPS,-segment,.9996,true).index>=0){return 0.;}
    let profile=exp2(-2.6*d2*d2-.44*d2);
    return profile*rim*incidence*sq(.076/radius)*(1.-metal);
}

fn pinLights(p:vec3f,n:vec3f,base:vec3f,metal:f32)->vec3f{
    if(!kinetic(RIGID_SCENE) || frame.extra2.w<=0.){return vec3f(0.);}
    let delta=p-vec3f(frame.extra.w,frame.extra2.xy);
    let amber=beam(delta,n,metal,normalize(vec3f(-1.14,.391,.49)));
    let cyan=beam(delta,n,metal,normalize(vec3f(.664,.29,1.221)));
    let color=vec3f(1.,.582,.255)*amber+vec3f(.154,.685,1.)*cyan;
    return frame.extra2.w*color*(.032+base)*2.43;
}
