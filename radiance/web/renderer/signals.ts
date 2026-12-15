import type {Renderer,RenderState,PassTimes} from './renderer';
import {buffer,group,shader,texture} from './device';
import frame from './frame.wgsl';
import geometry from './geometry.wgsl';
import sky from './sky.wgsl';

const merge = `
@group(1) @binding(0) var normalDepth: texture_2d<f32>;
@group(1) @binding(1) var direct: texture_2d<f32>;
@group(1) @binding(2) var bounce: texture_2d<f32>;
@group(1) @binding(3) var glossy: texture_2d<f32>;
@group(1) @binding(4) var material: texture_2d<f32>;
@group(1) @binding(5) var lamp: texture_2d<f32>;
@group(1) @binding(6) var radiance: texture_storage_2d<rgba16float,write>;
@group(1) @binding(7) var emission: texture_storage_2d<rgba16float,write>;

@compute @workgroup_size(8,8)
fn merge(@builtin(global_invocation_id) id: vec3u) {
    let p = id.xy;
    if (any(p>=textureDimensions(radiance))) { return; }
    let base = textureLoad(material,p,0);
    let q = p/u32(frame.flags.x);
    let a = textureLoad(direct,q,0).rgb*base.rgb;
    let b = textureLoad(bounce,q,0).rgb*base.rgb;
    let s = textureLoad(glossy,q,0).rgb;
    let diffuse = textureLoad(direct,q,0).rgb+textureLoad(bounce,q,0).rgb;
    var color = base.rgb*diffuse+s;
    var e = textureLoad(lamp,p,0).rgb;
    if (textureLoad(normalDepth,p,0).w<0.) {
        e = environment(normalize(cameraRay(frame.camera,vec2f(p)+.5+frame.jitter.xy)));
    }
    if(RAW){
        let mode=i32(frame.flags.y);
        color=a+b+s+e;
        if(mode==1){color=a+e;}
        if(mode==2){color=b;}
        if(mode==3){color=s;}
        if(textureLoad(normalDepth,p,0).w<0.){color=select(vec3f(0.),e,mode==0);}
    }
    textureStore(radiance,p,vec4f(min(color,vec3f(65000.)),1.));
    textureStore(emission,p,vec4f(e,1.));
}`;

// An interchange path for single-signal denoisers, also used in restricted-input tests.
export async function signalPipeline(device:GPUDevice,raw=false){
  const module=await shader(device,'combined radiance','const RAW='+raw+';\n'+frame+geometry+sky+merge);
  return device.createComputePipelineAsync({layout:'auto',compute:{module}});
}

export async function singleSignal(r:Renderer) {
  return combinedSignal(r,await signalPipeline(r.device));
}

export async function rawCapture(r:Renderer){
  return combinedSignal(r,await signalPipeline(r.device,true),true);
}

export function combinedSignal(r:Renderer,pipeline:GPUComputePipeline,raw=false){
  if (!raw && r.layout.stride!==1) throw new Error('Single-signal export requires dense lighting');
  const {device,images:t,buffers:b,size}=r;
  const radiance=texture(device,'combined radiance',size);
  const emission=texture(device,'combined emission',size);
  const groups=[
    group(device,pipeline,0,{0:b.frame,5:b.sky}),
    group(device,pipeline,1,{0:t.normalDepth,1:t.direct,2:t.bounce,3:t.glossy,4:t.material,
      5:t.emission,6:radiance,7:emission}),
  ];
  return {
    textures:{radiance,emission,motion:t.motion,material:t.material,normalDepth:t.normalDepth},
    encode(encoder:GPUCommandEncoder,times?:PassTimes) {
      const pass=encoder.beginComputePass({label:'merge',timestampWrites:times?.merge});
      pass.setPipeline(pipeline);
      groups.forEach((g,i)=>pass.setBindGroup(i,g));
      pass.dispatchWorkgroups(Math.ceil(size[0]/8),Math.ceil(size[1]/8));
      pass.end();
    },
    destroy(){radiance.destroy();emission.destroy();},
  };
}

// Only the merged radiance, first-hit emission, three public guides, exposure
// and reset are visible to the filter. Use a fixed synthetic lens for scale.
export function restrictedInput(r:Renderer,pipeline:GPUComputePipeline){
  const source=combinedSignal(r,pipeline);
  const {device,size:[w,h]}=r;
  const params=buffer(device,'public input constants',288,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
  const dummy=buffer(device,'no environment map',32);
  const values=new Float32Array(72);
  for(const i of [0,16])values.set([0,0,0,w, 1,0,0,w, 0,1,0,h, 0,0,-1,1],i);
  values[44]=1;
  values.set([w,h],50);
  return {
    textures:source.textures,
    frame:params,sky:dummy,
    encode(encoder:GPUCommandEncoder,times:PassTimes,state:RenderState){
      values[15]=values[31]=state.exposure;
      values[53]=+state.reset;
      device.queue.writeBuffer(params,0,values);
      source.encode(encoder,times);
    },
    destroy(){source.destroy();params.destroy();dummy.destroy();},
  };
}
