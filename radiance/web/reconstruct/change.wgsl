// A tile compares current light to the same visible surfaces in the last
// frame. Sum squared differences so a single firefly cannot veto history.
struct Change {
    now:vec4f, then:vec4f, squared:vec4f, observations:vec4f,
    color:vec3f, previousColor:vec3f, noise:vec3f,
    tail:vec4f, plane:vec4f,
}
fn combine(a:Change,b:Change)->Change{
    return Change(a.now+b.now,a.then+b.then,a.squared+b.squared,a.observations+b.observations,
                  a.color+b.color,a.previousColor+b.previousColor,a.noise+b.noise,a.tail+b.tail,a.plane);
}

@group(0) @binding(1) var depths:texture_2d<f32>;
@group(0) @binding(2) var surfaces:texture_2d<f32>;
@group(0) @binding(3) var motion:texture_2d<f32>;
@group(0) @binding(4) var directLight:texture_2d<f32>;
@group(0) @binding(5) var indirectLight:texture_2d<f32>;
@group(0) @binding(6) var specularLight:texture_2d<f32>;
@group(0) @binding(7) var<storage,read> previous:array<History>;
@group(0) @binding(8) var<storage,read_write> tiles:array<Change>;
@group(0) @binding(9) var<storage,read_write> lit:array<atomic<u32>,4>;

fn measure(c:vec2u)->Change{
    var result:Change;
    if(any(c>=cellSize())){return result;}
    let p=min(sampledPixel(c),vec2u(frame.crop.zw)-1u);
    let g=textureLoad(depths,p,0);
    let m=textureLoad(motion,p,0);
    let surface=textureLoad(surfaces,p,0);
    let signal=inputSignals(COMBINED_INPUT,textureLoad(directLight,c,0).rgb,textureLoad(indirectLight,c,0).rgb,
                           textureLoad(specularLight,c,0).rgb,surface);
    if(RECOVER){
        let center=min(sampledPixel((c/8u)*8u+4u),vec2u(frame.crop.zw)-1u);
        let id=textureLoad(motion,center,0).z;
        let n=textureLoad(depths,center,0).xyz;
        result.plane=vec4f(n,id);
        if(m.z==id && dot(g.xyz,n)>.8 && g.w>0.){
            let tail=signal.fill-limitReturn(indirectLight,c,signal.fill,.55);
            let scale=min(1.,200./(.0001+luminance(tail)*frame.camera.z.w));
            result.tail=vec4f(tail*scale,1.);
        }
    }
    let now=luminances(signal)*frame.camera.z.w;
    // Cap each path before the reduction. A single large return must not
    // change the gain applied to every pixel in the room.
    result.observations.z=select(0.,min(1.6,now.y),g.w>0.);
    result.observations.y=select(0.,1.,any(now>vec3f(0.)));
    let pos=vec2f(p)+.5+frame.jitter.xy+m.xy-frame.jitter.zw;
    let q=vec2i(floor(pos/frame.flags.x));
    if(frame.timing.y>0. || g.w<=0. || m.w<=0. || any(q<vec2i(0)) || any(q>=vec2i(cellSize()))){return result;}
    let prior=previous[cellIndex(vec2u(q))];
    let guide=unpack(prior.guides);
    if(m.z!=unpack(prior.attrs).x || dot(g.xyz,guide.xyz)<.82 || abs(guide.w-m.w)>.03*m.w+.0002){
        return result;
    }
    let then=luminances(colors(prior.value))*frame.camera.z.w;
    let luma=vec3f(vec2f(max(luminance(surface.rgb),.085)),1.);
    result.observations.x=1.;
    result.now=min(vec4f(now,dot(luma,now)),vec4f(8.));
    result.then=min(vec4f(then,dot(luma,then)),vec4f(8.));
    let d=result.now-result.then;
    result.squared=d*d;
    if(COLOR_TEST!=0u){
        // A hue change can leave luminance unchanged. Compare the same
        // visible surfaces after restoring the reflectance on both frames.
        let base=select(surface.rgb,max(surface.rgb,vec3f(.085)),COMBINED_INPUT);
        let old=colors(prior.value);
        result.color=min(((signal.key+signal.fill)*base+signal.spec)*frame.camera.z.w,vec3f(12.));
        result.previousColor=min(((old.key+old.fill)*base+old.spec)*frame.camera.z.w,vec3f(12.));
        let change=result.color-result.previousColor;
        result.noise=change*change;
    }
    return result;
}

var<workgroup> memory:array<Change,64>;
@compute @workgroup_size(8,8)
fn tileStatistics(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_index) lane:u32,
                  @builtin(workgroup_id) tile:vec3u,@builtin(num_workgroups) extent:vec3u){
    memory[lane]=measure(id.xy);
    for(var stride=32u;stride>0u;stride>>=1u){
        workgroupBarrier();
        if(lane<stride){memory[lane]=combine(memory[lane],memory[lane+stride]);}
    }
    if(lane==0u){
        tiles[tile.x+extent.x*tile.y]=memory[0];
        if(RECONNECT && frame.extra.y>0.){
            let cells=cellSize();
            let units=min(512.,2.5e9/f32(cells.x*cells.y));
            let energy=u32(round(memory[0].observations.z*units));
            atomicAdd(&lit[1u+(frame.sampling.y&1u)],energy);
        }
        if(memory[0].observations.y>0.){atomicStore(&lit[0],1u);}
    }
}

// The excess beyond the local bound is a sparse radiance estimate.
// Pool only that excess, with a larger footprint on the same surface.
fn spread(c:vec2u,extent:vec2u)->vec4f{
    if(!RECOVER){return vec4f(0.);}
    let centerPlane=tiles[c.x+extent.x*c.y].plane;
    var total=vec4f(0.);
    for(var y=1-WINGS;y<WINGS;y++){
        for(var x=1-WINGS;x<WINGS;x++){
            let p=vec2u(vec2i(c)+vec2i(x,y));
            if(any(p>=extent)){continue;}
            let i=p.x+p.y*extent.x;
            let other=tiles[i].plane;
            if(other.w!=centerPlane.w){continue;}
            let axis=smoothstep(.65,.97,dot(centerPlane.xyz,other.xyz));
            let d=vec2f(f32(x),f32(y))/f32(WINGS);
            let weight=sq(max(0.,1.-dot(d,d)));
            total+=tiles[i].tail*(weight*axis);
        }
    }
    return vec4f(total.xyz/max(1024.,total.w),centerPlane.w);
}

@group(0) @binding(12) var recovered:texture_storage_2d<rgba16float,write>;
@group(0) @binding(10) var confidence:texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,8)
fn stability(@builtin(global_invocation_id) id:vec3u){
    let extent=textureDimensions(confidence);
    if(any(id.xy>=extent)){return;}
    textureStore(recovered,id.xy,spread(id.xy,extent));
    // A single bright secondary sample can illuminate a whole cell in the
    // irradiance grid. Its neighbors are correlated evidence, not independent
    // observations of a light switch. Only the renderer knows a pose is fixed.
    if(!COMBINED_INPUT && (frame.stability.x>0. || (STABLE_WORLD && frame.stability.x<0.))){
        textureStore(confidence,id.xy,vec4f(1.));
        return;
    }
    if(portalMotion()){
        let i=frame.sampling.y&1u;
        let a=f32(atomicLoad(&lit[1u+i]));
        let b=f32(atomicLoad(&lit[2u-i]));
        let ratio=clamp((a+24.)/(b+24.),.001,2.8);
        let gain=pow(ratio,mix(1.,1.05,smoothstep(.04,.22,abs(ratio-1.))));
        let speed=max(abs(1.-ratio),abs(1.-1./ratio));
        let trust=smoothstep(280.,4400.,b)*(1.-smoothstep(.06,.16,frame.flags.z))*
                  mix(0.84,select(0.68,0.45,ratio>1.),smoothstep(0.1,1.3,speed));
        textureStore(confidence,id.xy,vec4f(vec3f(gain),trust));
        return;
    }
    var sum:Change;
    let basic=select(select(1,3,COLOR_TEST>=2u),5,COLOR_TEST==8u);
    let radius=select(basic,7,COLOR_TEST==9u);
    for(var y=-radius;y<=radius;y++){
        for(var x=-radius;x<=radius;x++){
            let q=vec2u(vec2i(id.xy)+vec2i(x,y));
            if(any(q>=extent)){continue;}
            var tile=tiles[q.x+extent.x*q.y];
            if(COLOR_TEST==9u){
                // A box has negative frequency lobes. In a feedback path they
                // amplify bands. Use a separable autocorrelation instead.
                let w=f32((8-abs(x))*(8-abs(y)))/64.;
                tile.now*=w;
                tile.then*=w;
                tile.squared*=w*w;
                tile.observations*=w;
                tile.color*=w;
                tile.previousColor*=w;
                tile.noise*=w*w;
            }
            sum=combine(sum,tile);
        }
    }
    let delta=abs(sum.now-sum.then);
    let z=delta*inverseSqrt(sum.squared+vec4f(.000001));
    let ratio=delta/(sum.now+sum.then+.0015*sum.observations.x+.000001);
    var reject=smoothstep(vec4f(2.8),vec4f(5.5),z)*smoothstep(vec4f(.025),vec4f(.32),ratio);
    if(COLOR_TEST!=0u){
        let change=abs(sum.color-sum.previousColor);
        let significance=change*inverseSqrt(sum.noise+vec3f(.000001));
        let relative=change/(sum.color+sum.previousColor+.003*sum.observations.x+.000001);
        let threshold=select(vec2f(2.6,4.9),vec2f(1.9,3.4),COLOR_TEST==3u);
        let deadzone=select(vec2f(.018,.105),vec2f(.04,.23),COLOR_TEST==4u);
        let test=smoothstep(vec3f(threshold.x),vec3f(threshold.y),significance)*
                 smoothstep(vec3f(deadzone.x),vec3f(deadzone.y),relative);
        reject=max(reject,vec4f(max(test.r,max(test.g,test.b))));
        if(LIGHT_RATIO){
            // Estimate a coherent illumination change only on surfaces that
            // passed reprojection. Low-confidence changes keep the old scale.
            let support=smoothstep(64.,320.,sum.observations.x);
            let bounds=select(vec2f(1.5,3.8),vec2f(.85,2.75),COLOR_TEST==7u);
            let evident=smoothstep(vec3f(bounds.x),vec3f(bounds.y),significance);
            let drift=(sum.color-sum.previousColor)/(sum.previousColor+.003*sum.observations.x+.0001);
            let gain=select(.8,.4,COLOR_TEST==6u);
            let scale=1.+support*gain*evident*clamp(drift,vec3f(-.42),vec3f(.72));
            textureStore(confidence,id.xy,vec4f(scale,select(0.,1.-reject.w,atomicLoad(&lit[0])>0u)));
            return;
        }
    }
    textureStore(confidence,id.xy,select(vec4f(0.),1.-reject,atomicLoad(&lit[0])>0u));
}
