import type {Surface} from '../scenes/mesh';

// A pre-baked hierarchy has no JS triangle objects. Compute the same
// area-weighted distribution from the stored edge vectors.
function packedAreas(faces: Float32Array, surfaces: Surface[], glass: boolean) {
  const entries: number[] = [];
  let area = 0;
  for (let i=0; i<faces.length; i+=24) {
    const material = surfaces[faces[i+3]].material;
    if (faces[i+7]>=0 || (glass ? !material.ior : material.metal!==1)) continue;
    const ax=faces[i+4], ay=faces[i+5], az=faces[i+6];
    const bx=faces[i+8], by=faces[i+9], bz=faces[i+10];
    const size=.5*Math.hypot(ay*bz-az*by,az*bx-ax*bz,ax*by-ay*bx);
    if (size) entries.push(area+=size,i/24);
  }
  return new Float32Array(entries);
}
import grid from './grid.wgsl';
import focus from './focus.wgsl';
import {buffer,group,shader} from './device';
import type {Renderer,PassTimes} from './renderer';
import caustics from './caustics.wgsl';

export async function causticPipeline(device:GPUDevice,source:string,count:number,spacing=0){
  const glass=spacing>0;
  if(!Number.isInteger(count) || count<64 || count>2**21)throw Error('Invalid light-path count');
  const label=glass?'glass caustics':'metal caustics';
  const module=await shader(device,label,source+caustics);
  const pipeline=await device.createComputePipelineAsync({
    label,layout:'auto',compute:{module,entryPoint:'scatter',constants:{COUNT:count,TRANSMIT:Number(glass)}},
  });
  if(!glass)return {count,pipeline};
  const shaderModule=await shader(device,'resolve focused light',source+'const SPACING:f32 = '+spacing.toExponential()+';\n'+grid+focus);
  const composite=await device.createRenderPipelineAsync({
    label:'resolve focused light',layout:'auto',vertex:{module:shaderModule,entryPoint:'screenTriangle'},
    fragment:{module:shaderModule,entryPoint:'composite',targets:[{
      format:'rgba16float',blend:{color:{srcFactor:'one',dstFactor:'one-minus-src-alpha'},alpha:{srcFactor:'zero',dstFactor:'one'}},
    }]},
  });
  return {count,pipeline,composite};
}

export function causticPass(r:Renderer,settings:Awaited<ReturnType<typeof causticPipeline>>){
  const {device,images:t,buffers:b,fixed,cells:[w,h]}=r;
  const {pipeline,count,composite}=settings;
  const surfaces=r.scene.fixed.surfaces;
  const areas=packedAreas(fixed.triangles,surfaces,!!composite);
  const cdf=buffer(device,'optical areas',composite?Math.max(areas.byteLength,(r.scene.dynamicCapacity??8192)*8):areas.byteLength);
  if(areas.length)device.queue.writeBuffer(cdf,0,areas);
  const flux=buffer(device,'light path density',(1+w*h)*16,
    GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC);
  const header=new Uint32Array([areas.length?surfaces.length:0,areas.length/2,0,0]);
  device.queue.writeBuffer(flux,0,header);
  const geometry=group(device,pipeline,0,{0:b.frame,1:b.nodes,2:b.faces,3:b.surfaces,4:b.lights,5:b.sky});
  const targets=group(device,pipeline,1,{0:cdf,1:t.normalDepth,2:t.motion,3:flux});
  const apply=composite?[
    group(device,composite,0,{0:b.frame,1:b.nodes,2:b.faces,3:b.surfaces,5:b.sky}),
    group(device,composite,1,{1:flux,2:t.normalDepth,3:t.motion,4:t.material,5:t.emission,7:r.cache!.grid}),
  ]:undefined;
  const view=composite?t.resolved.createView():undefined;
  let previous:Float32Array|undefined;
  return {
    cdf,flux,
    get active(){return header[1]>0;},
    update(entries:Float32Array<ArrayBuffer>){
      if(previous===entries)return;
      previous=entries;
      if(entries.length)device.queue.writeBuffer(cdf,0,entries);
      header[1]=entries.length/2;
      device.queue.writeBuffer(flux,0,header);
    },
    encode(encoder:GPUCommandEncoder,times:PassTimes){
      encoder.clearBuffer(flux,16);
      const pass=encoder.beginComputePass({label:'light paths',timestampWrites:times.caustics});
      pass.setPipeline(pipeline);
      pass.setBindGroup(0,geometry);
      pass.setBindGroup(1,targets);
      if(header[1])pass.dispatchWorkgroups(Math.ceil(count/64));
      pass.end();
      if(composite && apply && view){
        const draw=encoder.beginRenderPass({label:'focused light',colorAttachments:[{view,loadOp:'load',storeOp:'store'}]});
        draw.setPipeline(composite);
        apply.forEach((g,i)=>draw.setBindGroup(i,g));
        draw.draw(3);
        draw.end();
      }
    },
    destroy(){flux.destroy();cdf.destroy();},
  };
}
