import {buffer,group,shader} from '../renderer/device';
import {dynamics} from '../renderer/dynamics';
import type {PassTimes,Renderer} from '../renderer/renderer';
import frame from '../renderer/frame.wgsl';
import geometry from '../renderer/geometry.wgsl';
import sky from '../renderer/sky.wgsl';
import visibility from '../renderer/visibility.wgsl';
import trace from '../renderer/trace.wgsl';
import {gridCode} from './coverage';
import signals from './signals.wgsl';
import coverage from './coverage.wgsl';
import missing from './missing.wgsl';
import boundary from './boundary.wgsl';
import grid from '../renderer/grid.wgsl';
import reflection from './reflection.wgsl';

export async function boundaryPipeline(device:GPUDevice,samples:number,limit:number,terminal:number,spacing=0){
  if(![8,16,32].includes(samples) || !Number.isInteger(limit) || limit<1 || limit>32){
    throw Error('Ray coverage requires 16 or 32 samples and a nonzero repair limit');
  }
  // Ray hits have no fragment derivatives for the rasterized rim correction.
  const settings=`const SAMPLES=${samples}u;const MAX_PATHS=${limit}u;const RESCUE=true;const RECONNECT=false;\n`;
  const metal=spacing?'const SPACING:f32 = '+spacing.toExponential()+';\n'+grid+reflection:
    'fn reflectDetail(p:vec2i,fallback:vec3f)->vec3f{return fallback;}\n';
  const code=settings+gridCode(4,samples/4,true)+frame+geometry+sky+trace+visibility+signals+coverage+missing+metal+boundary;
  const module=await shader(device,'boundary visibility',code);
  const compile=(entryPoint:string)=>device.createComputePipelineAsync({
    label:entryPoint,layout:'auto',compute:{module,entryPoint,constants:{TERMINAL:terminal,PROGRESSIVE:1}},
  });
  const [mark,collect,resolve,supplement,reconcile]=await Promise.all(
    ['mark','collect','visibilitySamples','supplement','reconcile'].map(compile));
  return {mark,collect,resolve,supplement,reconcile,samples,spacing};
}

export function boundaryPass(r:Renderer,p:Awaited<ReturnType<typeof boundaryPipeline>>,
                             displays:GPUTexture[],fixed:GPUBuffer,scratch:GPUBuffer){
  const {device,images:t,buffers:b,size:[w,h]}=r;
  const args=(name:string)=>buffer(device,name,16,GPUBufferUsage.STORAGE|GPUBufferUsage.INDIRECT|
    GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC);
  const active=args('boundary count'), counts=args('unlit count');
  const tags=buffer(device,'boundary flags',(w*h+1)*4);
  const pixels=buffer(device,'boundary pixels',w*h*4);
  const queue=buffer(device,'unlit subpixels',w*h*16);
  const guides={1:t.normalDepth,2:t.motion};
  const scene={0:b.frame,2:b.faces,3:b.surfaces};
  const eye={...scene,1:b.nodes,5:b.sky};
  const mark=[group(device,p.mark,0,scene),group(device,p.mark,1,{...guides,4:tags})];
  const lookup:Record<number,GPUBuffer|GPUTexture>=p.spacing?{3:fixed,11:t.material,12:t.emission,13:r.cache!.grid,14:t.z}:{};
  const collect=displays.map(src=>[
    group(device,p.collect,0,p.spacing?{...eye,4:b.lights}:{0:b.frame,5:b.sky}),
    group(device,p.collect,1,{...guides,0:src,4:tags,5:pixels,7:active,9:t.resolved,...lookup}),
  ]);
  const resolve=displays.map(src=>[
    group(device,p.resolve,0,{...eye,4:b.lights}),
    group(device,p.resolve,1,{...guides,0:src,3:fixed,5:pixels,6:active,7:counts,8:queue,9:t.resolved}),
  ]);
  const supplement=[group(device,p.supplement,0,{...eye,4:b.lights}),
    group(device,p.supplement,1,{4:tags,6:counts,8:queue,9:t.resolved,10:scratch})];
  const reconcile=[group(device,p.reconcile,0,{0:b.frame}),
    group(device,p.reconcile,1,{4:tags,6:counts,8:queue,9:t.resolved,10:scratch})];
  const resources={active,counts,tags,pixels,queue};
  return {
    counts,active,resources,
    encode(encoder:GPUCommandEncoder,times:PassTimes,i:number){
      const triangles=r.vertexCount/3;
      device.queue.writeBuffer(tags,0,new Uint32Array([triangles]));
      device.queue.writeBuffer(active,0,new Uint32Array([0,p.samples,1,0]));
      device.queue.writeBuffer(counts,0,new Uint32Array([0,1,1,0]));
      encoder.clearBuffer(tags,4);
      function issue(label:string,pipe:GPUComputePipeline,bindings:GPUBindGroup[],
                     groups:GPUBuffer|[number,number,number]){
        const pass=encoder.beginComputePass({label,timestampWrites:times[label]});
        pass.setPipeline(pipe);
        bindings.forEach((bind,j)=>pass.setBindGroup(j,bind));
        if(Array.isArray(groups))pass.dispatchWorkgroups(...groups);
        else pass.dispatchWorkgroupsIndirect(groups,0);
        pass.end();
      }
      issue('coverage',p.mark,mark,[Math.min(triangles,65535),Math.ceil(triangles/65535),3]);
      issue('edge-test',p.collect,collect[i],[Math.ceil(w/8),Math.ceil(h/8),1]);
      issue('integrate',p.resolve,resolve[i],active);
      issue('edge-paths',p.supplement,supplement,counts);
      if((r.uniforms[58]&dynamics.FILTER_REPAIRS)!==0)issue('edge-light',p.reconcile,reconcile,counts);
    },
    destroy(){for(const buffer of Object.values(resources))buffer.destroy();},
  };
}
