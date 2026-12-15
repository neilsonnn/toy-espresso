import {buffer,group,shader,texture} from '../renderer/device';
import type {PassTimes,Renderer} from '../renderer/renderer';
import frame from '../renderer/frame.wgsl';
import geometry from '../renderer/geometry.wgsl';
import sky from '../renderer/sky.wgsl';
import visibility from '../renderer/visibility.wgsl';
import signals from './signals.wgsl';
import coverage from './coverage.wgsl';
import integrate from './integrate.wgsl';
import trace from '../renderer/trace.wgsl';
import missing from './missing.wgsl';
import repairSource from './repair.wgsl';

// Fixed point offsets in 1/256 pixels from training/sample_positions.py.
const offsets:Record<number,number[][]>={
  32: [[-113,57],[-121,113],[-105,-71],[-103,-30],[-91,7],[-87,-105],[-73,111],[-69,55],[-59,-50],[-50,-95],[-47,15],[-31,68],[-33,-15],[-15,-73],[-17,95],[-3,35],[1,-113],[11,-33],[22,121],[31,-82],[35,23],[47,-17],[49,81],[63,-61],[71,-121],[74,41],[81,103],[92,-7],[105,-47],[103,79],[113,-100],[121,31]],
  8: [[-112,-48],[-80,48],[-48,-112],[-16,80],[16,16],[48,-80],[80,-16],[112,112]],
  16: [[-120,72],[-104,-120],[-88,-24],[-72,104],[-56,24],[-40,-40],[-24,-72],[-8,40],[8,88],[24,-104],[40,-8],[56,56],[72,-88],[88,8],[104,-56],[120,120]]
};

export function gridCode(sx:number,sy:number,custom:boolean) {
  const positions=custom?offsets[sx*sy]:[[0,0]];
  const literal=positions.map(([x,y])=>'vec2f('+x+','+y+')').join(',');
  return `const GRID=vec2i(${sx},${sy});
    const TILED=${custom};
    fn layerOffset(i:u32)->vec2f {
        return array<vec2f,${positions.length}>(${literal})[i]/256.;
    }
    fn tileAddress(p:vec2i,tile:vec2i,extent:vec2u)->vec2i {
        return select(p*GRID+tile,p+vec2i(extent)*tile,TILED);
    }\n`;
}

export async function coveragePipeline(device:GPUDevice,samples:number,limit:number,terminal:number,custom=false,reconnect=false){
  if(![4,8,16].includes(samples))throw Error('Expected 4, 8 or 16 coverage samples');
  if(!Number.isInteger(limit)||limit<0||limit>32)throw Error('Invalid edge path limit');
  if(custom && !offsets[samples])throw Error('Custom locations require 8 or 16 samples');
  const sx=custom?4:samples>=8?2:1,sy=custom?samples/4:samples>=16?2:1;
  const grid=gridCode(sx,sy,custom);
  const count=custom?1:4;
  const common='const RECONNECT='+reconnect+';\n'+grid+'const SUBSAMPLES='+count+';\nconst RESCUE='+!!limit+';\n'+frame+geometry+sky;
  const module=await shader(device,'subpixel coverage',common+visibility+signals+coverage);
  const targets:GPUColorTargetState[]=[{format:'rgba16float'}];
  if(limit)targets.push({format:'rgba8unorm'});
  const raster=await device.createRenderPipelineAsync({
    label:'subpixel coverage',layout:'auto',multisample:{count},
    vertex:{module,entryPoint:'edgeVertex'},
    fragment:{module,entryPoint:limit?'edgeRecord':'edgeColor',targets},
    depthStencil:{format:'depth24plus',depthWriteEnabled:true,depthCompare:'greater-equal'},
  });
  const reduce=samples===4 && !limit?undefined:await device.createComputePipelineAsync({
    label:'integrate subsamples',layout:'auto',compute:{
      module:await shader(device,'integrate',grid+integrate),entryPoint:limit?'compact':'integrate',
    },
  });
  const readMissing=custom
    ? repairSource.replace('texture_multisampled_2d<f32>', 'texture_2d<f32>')
    : repairSource;
  const repair=limit?await device.createComputePipelineAsync({
    label:'supplementary edge lighting',layout:'auto',compute:{
      constants:{TERMINAL:terminal},
      module:await shader(device,'supplementary edge lighting',common+'const MAX_PATHS='+limit+'u;\n'+trace+missing+readMissing),
    },
  }):undefined;
  return {raster,reduce,repair,sx,sy,count,custom};
}

type Coverage=Awaited<ReturnType<typeof coveragePipeline>>;

function repairPass(r:Renderer,pipeline:GPUComputePipeline,size:[number,number],partial:GPUTexture,sampleCount:number){
  const {device,images:t,buffers:b}=r;
  const primitive=device.createTexture({
    format:'rgba8unorm',size,sampleCount,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING,
  });
  const counts=buffer(device,'missing pixel count',16,GPUBufferUsage.STORAGE|GPUBufferUsage.INDIRECT|
    GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC);
  const pixels=buffer(device,'missing pixel indices',r.size[0]*r.size[1]*4);
  const scene=group(device,pipeline,0,{0:b.frame,1:b.nodes,2:b.faces,3:b.surfaces,4:b.lights,5:b.sky});
  const sources=group(device,pipeline,1,{0:partial,1:t.resolved,2:counts,3:pixels,4:primitive});
  const initial=new Uint32Array([0,1,1,0]);
  return {
    counts,primitive,resources:{2:counts,3:pixels},
    encode(encoder:GPUCommandEncoder,times:PassTimes){
      device.queue.writeBuffer(counts,0,initial);
      const pass=encoder.beginComputePass({label:'edge paths',timestampWrites:times['edge-paths']});
      pass.setPipeline(pipeline);
      pass.setBindGroup(0,scene);
      pass.setBindGroup(1,sources);
      pass.dispatchWorkgroupsIndirect(counts,0);
      pass.end();
    },
    destroy(){counts.destroy();pixels.destroy();primitive.destroy();},
  };
}

export function coveragePass(r:Renderer,edge:Coverage,displays:GPUTexture[],
                             fixed:GPUBuffer,learned:GPUBuffer[]){
  const {device,images:t,buffers:b}=r;
  const {raster:pipeline,reduce,sx,sy,count:sampleCount,custom}=edge;
  const size:[number,number]=[r.size[0]*sx,r.size[1]*sy];
  const extra=reduce?texture(device,'subsamples',size,'rgba16float',true):undefined;
  const repair=edge.repair && extra?repairPass(r,edge.repair,size,extra,sampleCount):undefined;
  const queue:Record<number,GPUBuffer>=repair?.resources??{};
  const integration=reduce && extra?group(device,reduce,0,{0:extra,1:t.resolved,...queue}):undefined;
  const make=(format:GPUTextureFormat)=>device.createTexture({
    format,size,sampleCount,usage:GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const color=custom?extra!:make('rgba16float'),depth=make('depth24plus');
  const scene=group(device,pipeline,0,{0:b.frame,2:b.faces,3:b.surfaces,5:b.sky});
  const sources=displays.map((src,i)=>{
    const layout=(field:GPUBuffer)=>group(device,pipeline,1,{
      0:src,1:t.normalDepth,2:t.motion,3:field,
    });
    const first=layout(fixed);
    return [first,learned[i]?layout(learned[i]):first];
  });
  const colorAttachments:GPURenderPassColorAttachment[]=[{
    view:color.createView(),resolveTarget:custom?undefined:(extra??t.resolved).createView(),loadOp:'clear',storeOp:custom?'store':'discard',
  }];
  if(repair)colorAttachments.push({view:repair.primitive.createView(),loadOp:'clear',storeOp:'store'});
  const depthStencilAttachment:GPURenderPassDepthStencilAttachment={
    view:depth.createView(),depthClearValue:0,depthLoadOp:'clear',depthStoreOp:'discard',
  };
  return {
    counts:repair?.counts,resources:{extra,color,depth,repair},
    encode(encoder:GPUCommandEncoder,times:PassTimes,i:number,trained:boolean){
      const pass=encoder.beginRenderPass({label:'coverage',timestampWrites:times.coverage,colorAttachments,depthStencilAttachment});
      pass.setPipeline(pipeline);
      pass.setBindGroup(0,scene);
      pass.setBindGroup(1,sources[i][+trained]);
      for(let k=0;k<(custom?sx*sy:1);k++){
        if(custom){
          const [w,h]=r.size;
          const x=(k%sx)*w,y=Math.floor(k/sx)*h;
          pass.setViewport(x,y,w,h,0,1);
          pass.setScissorRect(x,y,w,h);
        }
        pass.draw(r.vertexCount,1,0,k);
        if(r.env)pass.draw(3,1,0,16);
      }
      pass.end();
      if(reduce && integration){
        const compute=encoder.beginComputePass({label:'integrate',timestampWrites:times.integrate});
        compute.setPipeline(reduce);
        compute.setBindGroup(0,integration);
        compute.dispatchWorkgroups(Math.ceil(r.size[0]/8),Math.ceil(r.size[1]/8));
        compute.end();
        repair?.encode(encoder,times);
      }
    },
    destroy(){if(!custom)color.destroy();depth.destroy();extra?.destroy();repair?.destroy();},
  };
}
