import type {RenderState,Renderer} from './renderer';
import {buffer,group,shader,texture} from './device';
import frame from './frame.wgsl';
import still from './still.wgsl';

export const settleFrames=40;
export const priorFrames=18;

export function unchanged(s:RenderState,previous?:RenderState){
  if(!previous || s.reset)return false;
  const key=(v:RenderState)=>JSON.stringify([
    v.camera,v.controls,v.mode,v.method,v.divider,v.seed,v.spp,v.bounces,v.exposure,v.learned,
    v.textures,v.guided,v.coverage,v.uniformLights,v.coherent,v.glossyGuide,v.stratified,
  ]);
  return key(s)===key(previous);
}

export function nextTick(s:RenderState,previous?:RenderState,still=unchanged(s,previous)){
  if(!s.refine || !previous?.refine || s.method!=='filter' || s.divider || s.mode>3)return -settleFrames;
  return still?previous.tick+1:-settleFrames;
}

export function completedSamples(tick:number){
  return Math.max(0,Math.floor((tick-2)/4));
}

export async function stillPipelines(device:GPUDevice,ref:GPUShaderModule,constants:Record<string,number>){
  const module=await shader(device,'still refinement',frame+'const PRIOR_FRAMES='+priorFrames+'.;\n'+still);
  const [prefilter,sample,difference,...filter]=await Promise.all([
    device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'prefilter'}}),
    device.createComputePipelineAsync({layout:'auto',compute:{module:ref,entryPoint:'refine',constants:{...constants,PROGRESSIVE:1}}}),
    device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'difference'}}),
    ...[1,3,6,11].map(STEP=>device.createComputePipelineAsync({
      layout:'auto',compute:{module,entryPoint:'wavelet',constants:{STEP}},
    })),
  ]);
  return {prefilter,sample,difference,filter};
}

export function makeStill(r:Renderer,p:Awaited<ReturnType<typeof stillPipelines>>){
  const {device,size,images:t,buffers:b}=r;
  const prior=texture(device,'frozen live estimate',size);
  const second=buffer(device,'second moment',size[0]*size[1]*4,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC);
  const delta=[texture(device,'correction A',size),texture(device,'correction B',size)];
  const prefilter=[prior,delta[0]].map((old,index)=>group(device,p.prefilter,0,{
    0:b.frame,3:old,4:t.resolved,7:index===0?delta[0]:prior,
  }));
  const sample=[
    group(device,p.sample,0,{0:b.frame,1:b.nodes,2:b.faces,3:b.surfaces,4:b.lights,5:b.sky}),
    group(device,p.sample,1,{0:b.sum,1:second}),
  ];
  const difference=group(device,p.difference,0,{0:b.frame,1:b.sum,2:second,3:prior,7:delta[0]});
  const bindings=p.filter.map((pipe,i)=>group(device,pipe,0,{
    0:b.frame,3:prior,4:delta[i%2],5:t.normalDepth,6:t.material,7:i===3?t.resolved:delta[1-i%2],8:t.motion,
  }));
  function encode(encoder:GPUCommandEncoder,tick:number){
    function pass(pipe:GPUComputePipeline,groups:GPUBindGroup[],stride=8){
      const stage=encoder.beginComputePass();
      stage.setPipeline(pipe);
      groups.forEach((g,i)=>stage.setBindGroup(i,g));
      stage.dispatchWorkgroups(Math.ceil(size[0]/stride),Math.ceil(size[1]/stride));
      stage.end();
    }
    if(tick<0){
      pass(p.prefilter,[prefilter[tick&1]]);
      return;
    }
    pass(p.sample,sample,16);
    if(tick<3)return;
    // Spread the four scales over the next sweep so a drag never queues a long full-frame trace.
    const index=(tick-3)%4;
    if(index===0)pass(p.difference,[difference]);
    // Keep the preceding estimate for the next four display frames. A new
    // visibility pass overwrites motion before the live filter needs it.
    if(index===3)encoder.copyTextureToTexture({texture:t.resolved},{texture:t.motion},size);
    pass(p.filter[index],[bindings[index]]);
  }
  const resources=[prior,second,...delta];
  return {encode,prior,second,destroy(){for(const t of resources)t.destroy();}};
}
