import {buffer,group,shader,texture} from '../renderer/device';
import {dynamics} from '../renderer/dynamics';
import {restrictedInput,signalPipeline} from '../renderer/signals';
import {coveragePass,coveragePipeline} from './coverage';
import {boundaryPass,boundaryPipeline} from './boundary';
import type {PassTimes,Renderer,RenderState} from '../renderer/renderer';
import {execution,type Network,type Stage} from '../model/network';
import frame from '../renderer/frame.wgsl';
import geometry from '../renderer/geometry.wgsl';
import sky from '../renderer/sky.wgsl';
import signals from './signals.wgsl';
import change from './change.wgsl';
import reaction from './reaction.wgsl';
import spline from './spline.wgsl';
import paths from './paths.wgsl';
import temporal from './temporal.wgsl';
import spatial from './spatial.wgsl';
import resolve from './resolve.wgsl';
import hold from './hold.wgsl';
import contours from './contours.wgsl';
import features from '../model/features.wgsl';
import mix from '../model/mix.wgsl';

export async function filterPipelines(device:GPUDevice,model?:Network|'capture',aa=0,restricted=false,kernel='default',rescue=0,terminal=0,detector=0,locations?:'tile'|'ray',recordDisplay=false,adaptation?:{shader:string;spacing:number}){
  const correction=adaptation?.shader;
  if(aa && restricted)throw Error('Restricted input excludes geometry coverage');
  if(rescue && !aa)throw Error('Edge paths need a coverage pass');
  const [stencil,glossMode]=kernel.split('/');
  const steady=stencil==='steady' || stencil.endsWith('-steady');
  const limited=stencil.endsWith('-limited');
  const fastDisplay=stencil.endsWith('-fast');
  kernel=stencil.replace(/-(steady|limited|fast)$/,'');
  const contour=kernel==='contour';
  if(contour && !restricted)throw Error('Contour reconstruction requires dense public guides');
  if(contour)kernel='tangent';
  const reconnect=kernel==='reconnect';
  const gliding=reconnect || kernel==='transport';
  if(reconnect && recordDisplay)throw Error('Replay records bilinear display taps. Use the transport kernel.');
  const selective=gliding || kernel==='glints';
  const curved=selective || kernel==='curve';
  const recover=(curved || kernel==='energy') && !restricted;
  const stabilise=recover || kernel==='stable' || kernel==='quiet';
  const trim=recover || kernel==='trim' || kernel==='quiet';
  const tangent=kernel==='tangent' || stabilise || trim;
  if(curved && restricted)throw Error('Reflection transport needs renderer guides');
  const fast=steady || ['responsive','swift','brisk','instant'].includes(kernel);
  const pooled=['pool','cone','far','far-cone'].includes(kernel);
  const far=kernel==='far' || kernel==='far-cone';
  const reflection=tangent || ['phase','hold','shape','polish','virtual','wing'].includes(kernel);
  const angular=tangent || ['shape','polish','virtual','wing'].includes(kernel);
  if(!Number.isInteger(detector)||detector<0||detector>9)throw Error('Unknown change detector');
  const reactive=detector>0 || reflection || pooled || kernel==='reactive' || kernel==='responsive';
  const wide=reactive || kernel==='wide'||kernel==='balanced'||kernel==='soft'||kernel==='swift';
  const sharp=tangent || kernel==='specular'||kernel==='balanced'||kernel==='soft'||kernel==='swift';
  const context=!!model && model!=='capture' && model.context;
  const common=`const RECORD_DISPLAY=${recordDisplay};
    const COMBINED_INPUT=${restricted};
    const RECOVER=${recover};
    const WINGS=9;
    const CURVE=${curved};
    const SHORT_LIMIT=${selective?14:0}.;
    const FOCUSED=${selective};
    const GLIDE=${gliding};
    const RECONNECT=${reconnect};
    const STABLE_WORLD=${stabilise && !restricted};
    const TRIM_PATHS=${trim};
    const LIGHT_RATIO=${detector>=5};
    const PHASE_HISTORY=${reflection};
    const SURFACE_HISTORY=${reflection && !tangent && kernel!=='phase' && kernel!=='shape'};
    const FIXED_GLOSS=${glossMode==='fixed'};
    const VARIANCE_GLOSS=${glossMode==='variance'};
    const TANGENT=${tangent};
    const ANGULAR_FILTER=${angular};
    const VIRTUAL=${kernel==='virtual'};
    const POOL=${pooled};
    const REFLECTION_HISTORY=${kernel==='cone' || kernel==='far-cone'};
    const REACTIVE=${reactive};
    const BOUNDED_GAIN=${!!model && model!=='capture' && model.gain};
    const SEPARATE=${!!model && model!=='capture' && model.separate};
    const EXTENDED=${context};
    const RESCUE=${!!rescue};
    const BROAD=${wide};
    const LOBE_GUIDE=${sharp};
    const SOFT=${kernel==='soft'};
    const RESPONSIVE=${fast || fastDisplay};
    const LIMIT_HISTORY=${fast || limited};
    const AGE_LIMIT=${kernel==='instant'?0:steady || limited?4:kernel==='brisk'?.65:1.8}f;
  `+frame+signals;
  const compute=async (label:string,source:string)=>{
    const module=await shader(device,label,common+source);
    return device.createComputePipelineAsync({label,layout:'auto',compute:{module}});
  };
  const portal='fn portalMotion()->bool{return RECONNECT && frame.extra.y>0. && frame.timing.x>=0.;}\n';
  const detect=portal+(reactive?reaction:'fn stabilityAt(c:vec2u)->vec4f{return vec4f(1.);}\n');
  const restore=reactive?'':'fn recoverAt(c:vec2u,id:f32)->vec3f{return vec3f(0.);}\n';
  const steps=far || kernel==='wing'?[1,2,4,8,16]:[1,2,4,8];
  const [history,output,extract,combine,spatialModule,edge,merged,adapt,settle,outline,refine]=await Promise.all([
    compute('history',detect+restore+spline+paths+temporal),
    compute('display reconstruction',geometry+sky.replace('@binding(5)','@binding(10)')+detect+spline+resolve),
    model?compute('features',features):undefined,
    model && model!=='capture'?compute('predict',detect+mix):undefined,
    shader(device,'edge-aware spatial',common+spatial),
    !aa?undefined:locations==='ray'?boundaryPipeline(device,aa,rescue,terminal,adaptation?.spacing)
      :coveragePipeline(device,aa,rescue,terminal,locations==='tile',reconnect),
    restricted?signalPipeline(device):undefined,
    reactive?shader(device,'radiance change',common+portal+'const COLOR_TEST='+detector+'u;\n'+change):undefined,
    aa?compute('stationary coverage',hold):undefined,
    contour?compute('contours',contours):undefined,
    correction?compute('motion calibration',correction):undefined,
  ]);
  const filters=await Promise.all(steps.map(step=>device.createComputePipelineAsync({
    label:'spatial '+step,layout:'auto',compute:{module:spatialModule,constants:{DILATION:step}},
  })));
  const detection=adapt?await Promise.all(['tileStatistics','stability'].map(entryPoint=>
    device.createComputePipelineAsync({layout:'auto',compute:{module:adapt,entryPoint}}))):undefined;
  return {refine,outline,gliding,reconnect,recordDisplay,history,settle,filters,output,detection,extract,combine,edge,merged,network:model==='capture'?undefined:model};
}
export type FilterPipelines=Awaited<ReturnType<typeof filterPipelines>>;

export class Filter {
  readonly stages:Stage[][];
  readonly conventional:Stage[][]=[];
  private readonly uncorrected:Stage[][]=[];
  readonly histories;
  readonly fields;
  readonly levels;
  readonly displays;
  readonly spots;
  readonly emptyPaths;
  readonly passNames;
  readonly warp;
  readonly glide;
  readonly displayWarp;
  readonly features;
  readonly net;
  readonly coverage;
  readonly input;
  readonly predicted;
  readonly held;
  readonly detector;
  private parity=0;

  constructor(readonly r:Renderer,readonly p:FilterPipelines){
    const {device,images:t,buffers:b,cells:[w,h]}=r;
    const input=this.input=p.merged?restrictedInput(r,p.merged):undefined;
    const params=input?.frame??b.frame;
    const signal=input?.textures.radiance;
    const flags=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC;
    const histories=this.histories=[0,1].map(i=>buffer(device,'history '+i,w*h*48,flags));
    const spots=this.spots=[0,1].map(i=>texture(device,'short reflections '+i,p.reconnect?r.cells:[1,1]));
    const paths=r.cache?.records??(this.emptyPaths=buffer(device,'empty paths',48));
    const displays=this.displays=[0,1].map(i=>texture(device,'display '+i,r.size));
    const levels=this.levels=Array.from({length:p.filters.length+1},(_,i)=>buffer(device,'fields '+i,w*h*24,flags));
    // Keep five stencils in the prediction head and in the recorder.
    const fields=this.fields=levels.length===5?levels:[levels[0],levels[1],levels[2],levels[4],levels[5]];
    this.warp=texture(device,'reprojection weights',r.cells,'rgba32uint');
    this.displayWarp=texture(device,'display feedback weights',p.recordDisplay?r.size:[1,1],'rgba32uint');
    const glide=this.glide=texture(device,'reflection motion',p.gliding?r.cells:[1,1]);
    this.features=p.extract?buffer(device,'features',w*h*(p.network?.context?128:64),flags):undefined;
    this.net=p.network?execution(device,p.network,this.features!):undefined;
    const predicted=this.predicted=p.network?[0,1].map(i=>buffer(device,'prediction '+i,w*h*24,flags)):[];
    const extent:[number,number]=[Math.ceil(w/8),Math.ceil(h/8)];
    const detector=this.detector=p.detection?{
      statistics:buffer(device,'light statistics',extent[0]*extent[1]*144),
      valid:buffer(device,'radiance present',16),
      confidence:texture(device,'light stability',extent),
      tail:texture(device,'indirect tail',extent),
    }:undefined;
    this.stages=[0,1].map(i=>{
      const stages:Stage[]=[];
      const add=(label:string,pipeline:GPUComputePipeline,resources:Record<number,GPUBuffer|GPUTexture>,size=r.cells)=>{
        stages.push({label,pipeline,bindings:group(device,pipeline,0,resources),size});
      };
      const inputs={
        0:params,1:t.normalDepth,2:t.material,3:t.motion,4:signal??t.direct,5:signal??r.cache?.bounce??t.bounce,
        6:signal??r.cache?.glossy??t.glossy,
        7:histories[1-i],
      };
      const confidence:Record<number,GPUTexture>={};
      if(detector && p.detection){
        const data={8:detector.statistics,9:detector.valid};
        add('tile-statistics',p.detection[0],{...inputs,...data});
        add('light-stability',p.detection[1],{0:params,...data,10:detector.confidence,12:detector.tail},extent);
        confidence[11]=detector.confidence;
      }
      const recover:Record<number,GPUTexture>={};
      if(detector)recover[12]=detector.tail;
      add('reprojection',p.history,{...inputs,8:histories[i],9:fields[0],10:this.warp,13:glide,
        14:input?.textures.emission??t.emission,15:paths,16:spots[1-i],17:spots[i],18:t.lightDelta,...confidence,...recover});
      p.filters.forEach((pipeline,j)=>add('spatial'+(1<<j),pipeline,{
        0:params,1:histories[i],2:levels[j],3:levels[j+1],
      }));
      const resolveStage=(source:GPUBuffer)=>add('resolve',p.output,{
        0:params,1:histories[i],2:source,3:t.normalDepth,4:t.material,5:input?.textures.emission??t.emission,
        6:t.motion,7:displays[1-i],8:displays[i],9:t.resolved,10:input?.sky??b.sky,13:glide,14:this.displayWarp,15:spots[i],...confidence,
      },r.size);
      resolveStage(fields[4]);
      this.conventional.push(stages.slice());
      stages.pop();
      if(p.extract && this.features)add('features',p.extract,{
        0:params,1:histories[i],2:fields[0],3:fields[4],4:t.motion,5:this.features,6:fields[1],7:fields[2],8:fields[3],
      });
      if(this.net && p.combine){
        stages.push(...this.net.stages);
        add('kernel-mix',p.combine,{
          0:params,1:fields[0],2:fields[1],3:fields[2],4:fields[3],5:fields[4],
          6:this.net.tensors.head,7:predicted[1-i],8:predicted[i],9:this.warp,...confidence,
        });
      }
      if(p.refine){
        resolveStage(predicted[i]);
        this.uncorrected.push(stages.slice());
        stages.pop();
        // The second spatial level is dead after the mixer. Use it for
        // display only, leaving the recurrent prediction unchanged.
        add('motion-calibration',p.refine,{
          0:params,1:predicted[i],2:fields[0],3:fields[1],4:fields[4],5:histories[i],
          6:t.emission,7:t.material,8:glide,9:t.lightDelta,10:t.motion,11:fields[2],
        });
      }
      resolveStage(p.refine?fields[2]:predicted[i]??fields[4]);
      if(p.outline)add('contours',p.outline,{
        0:params,1:t.motion,2:t.normalDepth,3:displays[i],4:histories[1-i],5:t.resolved,
      },r.size);
      return stages;
    });
    this.passNames=this.stages[0].map(x=>x.label);
    const settle=p.settle;
    if(settle){
      // The opposite display has already been read during reprojection.
      this.held=displays.map(target=>group(device,settle,0,{0:b.frame,1:t.resolved,2:b.sum,3:target,4:glide,5:b.lights,6:t.emission,7:t.normalDepth}));
    }
    if(input)this.passNames.unshift('merge');
    if(r.cache)this.passNames.unshift('irradiance');
    if(r.caustics)this.passNames.unshift('caustics');
    if(p.edge && 'mark' in p.edge){
      // The intermediate spatial level can hold the compact edge queue.
      this.coverage=boundaryPass(r,p.edge,displays,fields[4],fields[3]);
      this.passNames.push('coverage','edge-test','integrate','edge-paths');
      if(r.pipeline.moving)this.passNames.push('edge-light');
    }else if(p.edge){
      this.coverage=coveragePass(r,p.edge,displays,fields[4],predicted);
      this.passNames.push('coverage');
      if(p.edge.reduce)this.passNames.push('integrate');
      if(p.edge.repair)this.passNames.push('edge-paths');
    }
    if(settle)this.passNames.push('stationary');
  }

  get last(){return 1-this.parity;}

  encode(encoder:GPUCommandEncoder,times:PassTimes,state:RenderState){
    if(this.detector){
      // Keep the preceding frame's clipped light sum in the opposite slot.
      encoder.clearBuffer(this.detector.valid,0,4);
      encoder.clearBuffer(this.detector.valid,4+4*(state.index&1),4);
    }
    this.input?.encode(encoder,times,state);
    const learned=state.learned;
    const skipCorrection=this.p.refine && !((state.kinetic??0)&dynamics.LEARNED_CORRECTION);
    const chain=!learned?this.conventional:skipCorrection?this.uncorrected:this.stages;
    for(const {pipeline,bindings,size,label} of chain[this.parity]){
      const pass=encoder.beginComputePass({label,timestampWrites:times[label]});
      pass.setPipeline(pipeline);
      pass.setBindGroup(0,bindings);
      pass.dispatchWorkgroups(Math.ceil(size[0]/8),Math.ceil(size[1]/8));
      pass.end();
    }
    if(state.coverage && state.mode!==7)this.coverage?.encode(encoder,times,this.parity,learned);
    if((this.r.uniforms[47]&2)!==0)this.r.glass?.encode(encoder,times);
    const age=this.r.uniforms[68];
    const partial=age<=0 && ((state.kinetic??0)&dynamics.HOLD_COVERAGE)!==0;
    if(this.p.settle && this.held && state.coverage && state.mode<4 && !state.divider && (age>0 || partial)){
      const slot=1-this.parity;
      const [w,h]=this.r.size;
      const pass=encoder.beginComputePass({label:'stationary',timestampWrites:times.stationary});
      pass.setPipeline(this.p.settle);
      pass.setBindGroup(0,this.held[slot]);
      pass.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(h/8));
      pass.end();
      encoder.copyTextureToTexture({texture:this.displays[slot]},{texture:this.r.images.resolved},[w,h]);
    }
    this.parity=1-this.parity;
  }

  destroy(){
    for(const b of [...this.histories,...this.levels,...this.displays,...this.spots,...this.predicted,this.warp,this.glide,this.displayWarp])b.destroy();
    this.emptyPaths?.destroy();
    this.features?.destroy();
    this.net?.destroy();
    this.coverage?.destroy();
    this.input?.destroy();
    if(this.detector)for(const resource of Object.values(this.detector))resource.destroy();
  }
}
