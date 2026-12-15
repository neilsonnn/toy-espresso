@group(0) @binding(1) var ids:texture_2d<f32>;
@group(0) @binding(2) var geo:texture_2d<f32>;
@group(0) @binding(3) var estimate:texture_2d<f32>;
@group(0) @binding(4) var<storage,read> past:array<History>;
@group(0) @binding(5) var film:texture_storage_2d<rgba16float,write>;

fn validPixel(p:vec2i)->bool{
    return all(p>=vec2i(0)) && all(p<vec2i(frame.crop.zw));
}

fn sameSignal(id:f32,g:vec4f,mid:f32,y:vec4f)->bool{
    if(id!=mid || ((g.w>0.)!=(y.w>0.))){return false;}
    if(g.w<=0.){return true;}
    return abs(g.w-y.w)<.045*g.w && dot(g.xyz,y.xyz)>.64;
}

// Follow a staircase on both sides. Each turn constrains the continuous edge.
fn directionEnd(p:vec2i,d:vec2i,t:vec2i,id:vec2f,g:vec4f,h:vec4f)->vec2f{
    for(var k=1;k<=12;k++){
        let a=p+t*k;
        let b=a+d;
        if(!validPixel(a) || !validPixel(b)){return vec2f(f32(k)-.5,0.);}
        let s=textureLoad(ids,a,0).z;
        let r=textureLoad(ids,b,0).z;
        let u=textureLoad(geo,a,0);
        let v=textureLoad(geo,b,0);
        let sameA=sameSignal(s,u,id.x,g);
        let sameB=sameSignal(r,v,id.y,h);
        if(sameA && sameB){continue;}
        var level=0.;
        if(sameA && sameSignal(r,v,id.x,g)){level=.5;}
        if(sameB && sameSignal(s,u,id.y,h)){level=-.5;}
        return vec2f(f32(k)-.5,level);
    }
    return vec2f(12.5,0.);
}

fn edgeFraction(p:vec2i,d:vec2i,m:vec4f,n:vec4f,g:vec4f,h:vec4f)->f32{
    let t=vec2i(-d.y,d.x);
    let low=directionEnd(p,d,-t,vec2f(m.z,n.z),g,h);
    let high=directionEnd(p,d,t,vec2f(m.z,n.z),g,h);
    let length=low.x+high.x;
    let slope=(high.y-low.y)/length;
    var edge=(low.x*high.y+high.x*low.y)/length;
    if(low.y*high.y>=0.){
        let end=select(low.y,high.y,high.y!=0.);
        let radius=min(low.x,high.x);
        edge=select(0.,end*max(0.,.63-.14*radius),low.y*high.y==0.);
    }
    if(frame.timing.y==0. && m.z!=n.z){
        let near=g.w>0. && (h.w<=0. || g.w<h.w);
        let v=select(n,m,near);
        let c=vec2f(p)+v.xy;
        let first=vec2i(round(c));
        let test=vec2f(first)-c;
        let probe=first+select(vec2i(0),d,dot(test,vec2f(d))<0.);
        if(validPixel(probe)){
            let dxy=vec2f(probe)-c;
            let progress=dot(dxy,vec2f(d))-slope*dot(dxy,vec2f(t));
            let other=past[cellIndex(vec2u(probe))];
            let seen=unpack(other.attrs).x;
            let z=unpack(other.guides).w;
            let consistent=seen==v.z && abs(v.w-z)<.05*v.w+.0005;
            if(progress>0. && progress<1. && (seen==m.z || seen==n.z)){
                let positive=consistent==near;
                let shift=select(-.5*(1.-progress),.5*progress,positive);
                edge=mix(edge,shift,.55);
            }
        }
    }
    let height=.5*abs(slope);
    var blend=max(0.,-edge);
    if(abs(edge)<height){blend=sq(height-edge)/(4.*height);}
    return blend;
}

fn farSide(z:f32,other:f32)->bool{
    return z>0. && (other<=0. || other>1.028*z+.0003);
}

// A grazing polygon can face the camera while its shading normal has flipped.
fn restoreEdge(p:vec2i,d:vec2i,m:vec4f,g:vec4f,rgb:vec3f)->vec3f{
    let q=p-d;
    if(!validPixel(q)){return rgb;}
    let h=textureLoad(geo,q,0);
    let v=textureLoad(ids,q,0);
    if(m.z!=v.z || abs(g.w-h.w)>.065*g.w || dot(g.xyz,h.xyz)>-.42){return rgb;}
    var color=textureLoad(estimate,q,0).rgb;
    var w=1.;
    let t=vec2i(-d.y,d.x);
    for(var j=-2;j<=2;j++){
        if(j==0){continue;}
        let u=p+t*j;
        if(!validPixel(u)){continue;}
        let a=textureLoad(geo,u,0);
        let id=textureLoad(ids,u,0).z;
        if(!sameSignal(id,a,v.z,h)){continue;}
        let weight=select(.55,1.1,abs(j)==1);
        color+=weight*textureLoad(estimate,u,0).rgb;
        w+=weight;
    }
    return color/w;
}

fn strand(p:vec2i,d:vec2i,g:vec4f,id:f32,color:vec3f)->vec3f{
    let t=vec2i(-d.y,d.x);
    var sum=color;
    var w=1.;
    for(var i=-2;i<=2;i++){
        if(i==0){continue;}
        var best=0.;
        var value=vec3f(0.);
        for(var j=-1;j<=1;j++){
            let a=p+i*t+j*d;
            if(!validPixel(a) || textureLoad(ids,a,0).z!=id){continue;}
            let h=textureLoad(geo,a,0);
            if(abs(h.w-g.w)>.04*g.w){continue;}
            let s=(.58+.42*max(0.,dot(g.xyz,h.xyz)))/f32(abs(i)+2*abs(j));
            if(s>best){
                best=s;
                value=textureLoad(estimate,a,0).rgb;
            }
        }
        sum+=best*value;
        w+=best;
    }
    return sum/w;
}

fn onePixel(p:vec2i,z:f32)->bool{
    for(var axis=0;axis<2;axis++){
        let d=select(vec2i(1,0),vec2i(0,1),axis==1);
        if(!validPixel(p+d) || !validPixel(p-d)){continue;}
        if(farSide(z,textureLoad(geo,p+d,0).w) && farSide(z,textureLoad(geo,p-d,0).w)){
            return true;
        }
    }
    return false;
}

// Integral of a unit step across one pixel on a slanted line.
fn rampArea(x:f32,a:f32)->f32{
    let r=clamp(x+.5*a,0.,a);
    return .5*r*r/a+max(0.,x-.5*a);
}
fn boxOverlap(offset:f32,slope:f32,width:f32)->f32{
    let a=max(.0001,abs(slope));
    let lo=offset-.5*width;
    let hi=offset+.5*width;
    let low=rampArea(lo+.5,a)-rampArea(lo-.5,a);
    let high=rampArea(hi+.5,a)-rampArea(hi-.5,a);
    return clamp(high-low,0.,1.);
}

// Combine the current hits with the motion-aligned previous mask. Estimate the
// center line and thickness by moments, then integrate it over this pixel.
fn filament(p:vec2i,seed:vec2i,centerZ:f32,source:vec3f,base:vec3f)->vec3f{
    let z=textureLoad(geo,seed,0).w;
    let id=textureLoad(ids,seed,0).z;
    var mean=vec2f(0.);
    var second=vec3f(0.);
    var rgb=vec3f(0.);
    var count=0.;
    var countColor=0.;
    var front=vec2i(0);
    var back=vec2i(0);
    let rad=4;
    for(var j=-rad;j<=rad;j++){
        for(var i=-rad;i<=rad;i++){
            let t=vec2i(i,j);
            let q=p+t;
            if(!validPixel(q) || textureLoad(ids,q,0).z!=id){continue;}
            let g=textureLoad(geo,q,0);
            if(abs(g.w-z)>.046*z){continue;}
            front=max(front,t);
            back=min(back,t);
            let delta=vec2f(t);
            mean+=delta;
            second+=vec3f(delta*delta,delta.x*delta.y);
            let weight=1./(1.+.26*dot(delta,delta));
            rgb+=weight*textureLoad(estimate,q,0).rgb;
            count+=1.;
            countColor+=weight;
        }
    }
    let delta=textureLoad(ids,seed,0);
    let layer=vec2i(round(vec2f(p)+delta.xy));
    let pair=frame.timing.y==0. && delta.w>0. && all(abs(delta.xy)<vec2f(16.));
    if(pair){
        for(var j=-rad;j<=rad;j++){
            for(var i=-rad;i<=rad;i++){
                let q=layer+vec2i(i,j);
                if(!validPixel(q)){continue;}
                let last=past[cellIndex(vec2u(q))];
                if(unpack(last.attrs).x!=id || abs(unpack(last.guides).w-delta.w)>.046*delta.w){continue;}
                let coord=vec2f(q-p)-delta.xy;
                mean+=coord;
                second+=vec3f(coord*coord,coord.x*coord.y);
                count+=1.;
            }
        }
    }
    if(count<select(3.,4.,pair) || count>f32(rad)*select(4.,8.,pair)){return base;}
    mean/=count;
    second=second/count-vec3f(mean*mean,mean.x*mean.y);
    let vertical=second.y>second.x;
    let axis=select(0,1,vertical);
    let d=select(vec2i(0,1),vec2i(1,0),vertical);
    if(front[axis]<1 || back[axis]>-1 || second[axis]<1.05){return base;}
    let b=second.z/second[axis];
    let offset=mean[1-axis]-b*mean[axis];
    let scatter=second[1-axis]-b*second.z;
    if(scatter>.235 || abs(offset)>1.32){return base;}
    var bg=source;
    let onLine=abs(centerZ-z)<.046*z;
    if(onLine){
        if(!validPixel(p-d) || !validPixel(p+d)){return base;}
        let near=textureLoad(geo,p-d,0).w;
        let far=textureLoad(geo,p+d,0).w;
        if(!farSide(z,near) || !farSide(z,far)){return base;}
        bg=.5*(textureLoad(estimate,p-d,0).rgb+textureLoad(estimate,p+d,0).rgb);
    }
    let thickness=select(count,.5*count,pair)/f32(1+front[axis]-back[axis]);
    let width=clamp(thickness*.97,.37,1.3);
    let coverage=boxOverlap(offset,b,width);
    return mix(base,mix(bg,rgb/countColor,coverage),.89);
}

@compute @workgroup_size(8,8)
fn smoothEdges(@builtin(global_invocation_id) gid:vec3u){
    let p=vec2i(gid.xy);
    if(!validPixel(p)){return;}
    let src=textureLoad(estimate,p,0);
    let g=textureLoad(geo,p,0);
    let m=textureLoad(ids,p,0);
    var candidate=p;
    var fine=false;
    var centerRadiance=src.rgb;
    var light=vec3f(0.);
    var count=0.;
    let dirs=array<vec2i,4>(vec2i(1,0),vec2i(-1,0),vec2i(0,1),vec2i(0,-1));
    for(var j=0;j<4;j++){
        let d=dirs[j];
        let q=p+d;
        if(!validPixel(q)){continue;}
        let n=textureLoad(ids,q,0);
        let h=textureLoad(geo,q,0);
        if(sameSignal(m.z,g,n.z,h)){continue;}
        if(farSide(h.w,g.w) && onePixel(q,h.w)){candidate=q;}
        var weight=edgeFraction(p,d,m,n,g,h);
        if(farSide(g.w,h.w)){
            let inside=select(g.w,textureLoad(geo,p-d,0).w,validPixel(p-d));
            if(farSide(g.w,inside)){
                if(!fine){centerRadiance=strand(p,d,g,m.z,centerRadiance);}
                fine=true;
            }else{
                centerRadiance=restoreEdge(p,d,m,g,centerRadiance);
            }
        }
        if(weight>0.){
            var neighbor=textureLoad(estimate,q,0).rgb;
            if(farSide(h.w,g.w)){
                neighbor=restoreEdge(q,-d,n,h,neighbor);
                if(validPixel(q+d) && farSide(h.w,textureLoad(geo,q+d,0).w)){
                    weight=max(weight,.095);
                }
            }
            light+=weight*neighbor;
            count+=weight;
        }
    }
    let cap=select(.46,.23,fine);
    let rate=min(count,cap);
    let rgb=centerRadiance*(1.-rate)+light*(rate/max(.00001,count));
    var output=rgb;
    if(fine || any(candidate!=p)){
        output=filament(p,select(candidate,p,fine),g.w,src.rgb,rgb);
    }
    textureStore(film,p,vec4f(output,0.));
}
