export type Layer={
  name:string;
  source:string;
  input:number;
  output:number;
  kernel:number;
  level:number;
  last?:boolean;
  merge?:number;
  normalize?:boolean;
  linear?:boolean;
};

export type Architecture=0|24|32|48;

export function graph(width:Architecture,context=false,gain=false,separate=false) {
  if(![0,24,32,48].includes(width))throw Error('Unknown coarse channel count');
  if(separate && !(gain && context))throw Error('Independent diffuse filters require context and gain');
  const layers:Layer[]=[];
  const conv=(name:string,input:number,output:number,kernel:number,level:number)=>{
    const source=layers.at(-1)?.name??'features';
    const layer:Layer={name,input,output,kernel,level,source};
    layers.push(layer);
    return layer;
  };
  const channels=context?16:8;
  conv('lift',2*channels,channels,1,0);
  if(context)conv('local',channels,channels,3,0);
  conv('detail',channels,channels,3,0).normalize=context;
  conv('down',channels,16,2,1);
  const middle=width?2:4;
  for(let i=0;i<middle;i++)conv('middle'+i,16,16,3,1);
  if(width){
    conv('reduce',16,width,2,2);
    for(let i=0;i<4;i++)conv('coarse'+i,width,width,3,2);
    conv('project',width,16,1,2).linear=true;
  }
  const outputs=separate?28:gain?20:12;
  const join=conv(context?'join':'head',channels+16,context?24:outputs,1,0);
  join.merge=channels;
  join.source='middle'+(middle-1);
  const head=context?conv('head',24,outputs,1,0):join;
  head.last=true;
  return layers;
}

export const weightCount=(l:Layer)=>l.input*l.output*l.kernel*l.kernel;

export function complexity(width:Architecture,w=960,h=540,context=false,gain=false,separate=false){
  let weights=0,biases=0,flops=0;
  for(const l of graph(width,context,gain,separate)){
    const n=weightCount(l);
    weights+=n;biases+=l.output;
    flops+=2*n*Math.ceil(w/(1<<l.level))*Math.ceil(h/(1<<l.level));
  }
  return {weights,biases,flops};
}
