import {random,type V2} from '../../shared/math';
import {buffer,group,shader} from '../renderer/device';
import {type Architecture,complexity,graph,weightCount} from './graph';
import {convolution,extent} from './convolution';

export type Stage={
  label:string;pipeline:GPUComputePipeline;bindings:GPUBindGroup;size:V2;
};
export type NetworkOptions={width:Architecture;half:boolean;weights:Float32Array;context?:boolean;gain?:boolean;separate?:boolean};

export function probeWeights(width:Architecture,context=false,gain=false,separate=false){
  const {weights,biases}=complexity(width,960,540,context,gain,separate);
  const data=new Float32Array(weights+biases);
  const rng=random(521);
  let i=0;
  for(const l of graph(width,context,gain,separate)){
    i+=l.output;
    const scale=Math.sqrt(6/(l.kernel*l.kernel*l.input));
    for(let j=0;j<weightCount(l);j++)data[i++]=(2*rng()-1)*scale;
  }
  return data;
}

function packed(x:Float32Array,half:boolean){
  if(!half)return Float32Array.from(x);
  const Float16=(globalThis as unknown as {Float16Array?:Float32ArrayConstructor}).Float16Array;
  if(!Float16)throw Error('Half conversion requires Float16Array');
  return Float16.from(x);
}

export async function compileNetwork(device:GPUDevice,size:V2,options:NetworkOptions){
  const {width,weights,context=false,gain=false,separate=false}=options;
  const half=options.half && device.features.has('shader-f16') && 'Float16Array' in globalThis;
  const shape=complexity(width,960,540,context,gain,separate);
  if(shape.weights+shape.biases!==weights.length)throw Error('Wrong weight count for architecture');
  let offset=0;
  const layers=await Promise.all(graph(width,context,gain,separate).map(async l=>{
    const count=weightCount(l)+l.output;
    const data=packed(weights.subarray(offset,offset+count),half);
    offset+=count;
    const params=buffer(device,l.name+' weights',data.byteLength);
    device.queue.writeBuffer(params,0,data);
    const source=convolution(l,size,half,width>0);
    const module=await shader(device,l.name,source);
    const pipeline=await device.createComputePipelineAsync({label:l.name,layout:'auto',compute:{module}});
    return {l,pipeline,params};
  }));
  function setWeights(updated:Float32Array){
    if(updated.length!==weights.length)throw Error('Weight count mismatch');
    let pos=0;
    for(const {l,params} of layers){
      const end=pos+weightCount(l)+l.output;
      device.queue.writeBuffer(params,0,packed(updated.subarray(pos,end),half));
      pos=end;
    }
  }
  return {layers,half,size,width,context,gain,separate,setWeights,destroy(){for(const x of layers)x.params.destroy();}};
}
export type Network=Awaited<ReturnType<typeof compileNetwork>>;

export function execution(device:GPUDevice,net:Network,features:GPUBuffer){
  const tensors:Record<string,GPUBuffer>={features};
  const stages:Stage[]=[];
  for(const {l,pipeline,params} of net.layers){
    const size=extent(net.size,l.level);
    const bytes=size[0]*size[1]*l.output*(net.half&&!l.last?2:4);
    const result=buffer(device,l.name,bytes,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC);
    const inputs:Record<number,GPUBuffer>={0:tensors[l.source],1:params,2:result};
    if(l.merge){
      inputs[3]=tensors.detail;
      if(net.width)inputs[4]=tensors.project;
    }
    const bindings=group(device,pipeline,0,inputs);
    stages.push({label:'net-'+l.name,pipeline,bindings,size});
    tensors[l.name]=result;
  }
  return {tensors,stages,destroy(){for(const t of Object.values(tensors))if(t!==features)t.destroy();}};
}
