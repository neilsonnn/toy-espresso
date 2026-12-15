import { type Camera, type V2 } from '../../shared/math';
import { Mesh } from '../scenes/mesh';
import { type Controls, type Scene } from '../scenes/scene';
import { buildBVH } from './bvh';
import {dynamics} from './dynamics';
import { buffer, group, shader, texture } from './device';
import { packLights, packSurfaces, packView } from './pack';
import frame from './frame.wgsl';
import geometry from './geometry.wgsl';
import visibility from './visibility.wgsl';
import rigid from './rigid.wgsl';
import trace from './trace.wgsl';
import sky from './sky.wgsl';
import {buildSky} from '../scenes/environment';

import lighting from './lighting.wgsl';
import irradiance from './irradiance.wgsl';
import grid from './grid.wgsl';
import relay from './relay.wgsl';
import reference from './reference.wgsl';
import display from './display.wgsl';
import mirror from './mirror.wgsl';
import {causticPass,causticPipeline} from './caustics';
import {movingAperture} from './aperture';
import {makeStill,nextTick,settleFrames,stillPipelines,unchanged} from './still';

export type RenderState = {
  camera: Camera;
  controls: Controls;
  index: number;
  seed: number;
  jitter: V2;
  bounces: number;
  spp: number;
  exposure: number;
  mode: number;
  method: 'raw'|'reference'|'filter';
  learned: boolean;
  stratified: boolean;
  coherent: boolean;
  glossyGuide: boolean;
  coverage: boolean;
  textures: boolean;
  uniformLights: boolean;
  guided: boolean;
  reset: boolean;
  divider: number;
  compare: 'raw'|'reference'|'error';
  referencePass: number;
  referenceSpp: number;
  refine: boolean;
  tick: number;
  kinetic?: number;
  beam?: [number,number,number,number,number];
};

export function initial(scene: Scene): RenderState {
  return {
    camera:scene.camera,controls:scene.controls,index:0,seed:271828,jitter:[0,0],bounces:1,
    spp:1,exposure:scene.exposure,mode:0,method:'raw',learned:true,coherent:false,stratified:false,glossyGuide:false,coverage:false,textures:true,uniformLights:false,guided:true,reset:true,
    divider:0,compare:'raw',referencePass:0,referenceSpp:2,refine:false,tick:-settleFrames,
  };
}

export async function pipelines(device: GPUDevice, format: GPUTextureFormat, spacing=0, terminal=0, allowStill=false, pattern=0, candidates=1, photons=0, reflectFocus=false, metalPaths=0, lifetime=0, moving=false, glassPaths=0) {
  if(!Number.isFinite(spacing) || spacing<0 || spacing>4)throw Error('Invalid cache spacing');
  if(![1,2,4,8,16].includes(candidates))throw Error('Invalid number of direct proposals');
  if(![0,1,2,4,8,16].includes(metalPaths))throw Error('Invalid glossy path count');
  if(!Number.isInteger(lifetime) || lifetime<0 || lifetime>128)throw Error('Invalid irradiance lifetime');
  const constants={TERMINAL:terminal,PATTERN:pattern,CANDIDATES:candidates,GLASS:Number(!moving)};
  const truth={...constants,CANDIDATES:1};
  const common = frame + geometry + sky;
  const lightTrace=trace.replace('const LIGHT_PATHS = false;','const LIGHT_PATHS = true;');
  const traced=photons?lightTrace:trace;
  const shading=photons?'@group(1) @binding(13) var<storage,read> lightDensity:array<vec4u>;\n'+
    lighting.replace('// FIXED_CONDUCTORS','if(frame.scene.y>0.){fixedSurfaceCount=lightDensity[0].x;}')
      .replace('// LIGHT_DENSITY','signal.bounce+=vec3f(lightDensity[1u+gid.x+size.x*gid.y].rgb)/(inv*16384.);')
    :lighting;
  const integrator=photons && reflectFocus
    ? relay+traced.replace('// SECONDARY_FOCUS',`
        if(bounce==1u && frame.sampling.w>=2u && fixedSurfaceCount>0u && h.metal<1.){
            let estimate=secondaryFocus(h,wo);
            relayed=estimate.w>0.;
            focusLight=estimate.rgb;
        }`)
    : traced;
  const pathCode = spacing
    ? integrator.replace('const TRACK_DIFFUSE = false;', 'const TRACK_DIFFUSE = true;')+
      shading.replace('// CACHE_SAMPLE','saveSecondary(gid.x + size.x*(gid.y + size.y*i),value,primary,paths);')+
      'const SPACING:f32 = '+spacing.toExponential()+';\n'+grid+irradiance
    : integrator+shading;
  const spots=moving?mirror:'fn pinLights(p:vec3f,n:vec3f,b:vec3f,m:f32)->vec3f{return vec3f(0.);}';
  const [vis, light, ref, out] = await Promise.all([
    shader(device,'primary visibility',common+visibility+(moving?rigid:'')),
    shader(device,'lighting',common+pathCode),
    shader(device,'reference',common+trace+spots+reference),
    shader(device,'display',common+trace+spots+display),
  ]);
  const [raster, illuminate, accumulate, present, share, still, caustics, glass, decay] = await Promise.all([
    device.createRenderPipelineAsync({
      label:'visibility',layout:'auto',vertex:{module:vis,entryPoint:moving?'rigidVertex':'visibilityVertex'},
      fragment:{module:vis,entryPoint:moving?'rigidFragment':'visibilityFragment',targets:Array.from({length:4},()=>({format:'rgba16float' as const}))},
      depthStencil:{format:'depth32float',depthWriteEnabled:true,depthCompare:'greater'},
    }),
    device.createComputePipelineAsync({label:'lighting',layout:'auto',compute:{module:light,entryPoint:'lighting',constants:{...constants,METAL_PATHS:metalPaths}}}),
    device.createComputePipelineAsync({label:'reference',layout:'auto',compute:{module:ref,entryPoint:'reference',constants:truth}}),
    device.createRenderPipelineAsync({
      label:'display',layout:'auto',vertex:{module:out},fragment:{module:out,targets:[{format}]}
    }),
    spacing?device.createComputePipelineAsync({
      label:'irradiance',layout:'auto',compute:{module:light,entryPoint:'share'},
    }):undefined,
    allowStill?stillPipelines(device,ref,truth):undefined,
    photons?causticPipeline(device,common+traced,photons):undefined,
    glassPaths && spacing?causticPipeline(device,common+lightTrace,glassPaths,spacing):undefined,
    spacing && lifetime?device.createComputePipelineAsync({
      label:'irradiance history',layout:'auto',compute:{module:light,entryPoint:'decay',constants:{LIFETIME:lifetime}},
    }):undefined,
  ]);
  return {raster,illuminate,accumulate,present,share,constants,still,caustics,glass,decay,moving};
}

export type Pipelines = Awaited<ReturnType<typeof pipelines>>;
export type PassTimes = Record<string,GPUComputePassTimestampWrites | undefined>;
export type Layout = {size: V2; stride: number; origin?: V2; fullSize?: V2};

export class Renderer {
  readonly size: V2;
  readonly cells: V2;
  readonly images;
  readonly cache;
  readonly caustics;
  readonly glass;
  private still?: ReturnType<typeof makeStill>;
  readonly env;
  readonly buffers;
  readonly visibilityGroup;
  readonly lightGroups;
  readonly referenceGroups;
  readonly displayGroups;
  readonly fixed;
  readonly colorAttachments;
  live!: {nodes: Float32Array<ArrayBuffer>; faces: Float32Array<ArrayBuffer>; faceRange?: [number,number];
          surfaces: Float32Array<ArrayBuffer>; lights: Float32Array<ArrayBuffer>};
  readonly depthAttachment;
  private last?: RenderState;
  private geometryKey = '';
  private triangleCount = 0;
  private nodeCount = 0;
  private lightCount = 0;
  private retention = 0;
  readonly uniforms = new Float32Array(72);

  constructor(readonly device: GPUDevice, readonly pipeline: Pipelines,
              readonly scene: Scene, readonly layout: Layout) {
    const {size,stride} = layout;
    this.size = size;
    this.cells = [Math.ceil(size[0]/stride), Math.ceil(size[1]/stride)];
    const upload = pipeline.share && layout.origin ? GPUTextureUsage.COPY_DST : 0;
    const guide = (name: string) => texture(device,name,size,'rgba16float',true,upload);
    const lighting = (name: string) => texture(device,name,this.cells,'rgba16float',false,upload);
    const image = this.images = {
      normalDepth:guide('normal depth'), material:guide('base roughness'), motion:texture(device,'motion',size,'rgba16float',true,GPUTextureUsage.COPY_DST),
      emission:guide('emission metallic'), z:texture(device,'depth',size,'depth32float',true),
      direct:lighting('direct diffuse'), bounce:lighting('indirect diffuse'), glossy:lighting('glossy'),
      lightDelta:texture(device,'paired light change',pipeline.moving?this.cells:[1,1]),
      resolved:texture(device,'resolved',size,'rgba16float',false,GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_DST),
    };

    const fixed = this.fixed = scene.hierarchy ?? buildBVH(scene.fixed);
    const dynamicLimit = scene.dynamicCapacity??8192;
    this.env = scene.environment ? buildSky(scene.sky!) : null;
    const copies=pipeline.moving?2:1;
    const b = this.buffers = {
      sky:buffer(device,'environment',(this.env?.data.byteLength??32)+(scene.detail?.byteLength??0)),
      frame:buffer(device,'frame',288,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST),
      nodes:buffer(device,'BVH',copies*(fixed.nodes.byteLength+dynamicLimit*64)),
      faces:buffer(device,'faces',copies*(fixed.triangles.byteLength+dynamicLimit*96)),
      surfaces:buffer(device,'surfaces',(scene.fixed.surfaces.length+1024)*64),
      lights:buffer(device,'emitters',copies*(scene.fixed.lights.length+512)*64),
      sum:buffer(device,'progressive reference',size[0]*size[1]*16,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC),
    };
    if(this.env) device.queue.writeBuffer(b.sky,0,this.env.data);
    if(scene.detail)device.queue.writeBuffer(b.sky,this.env?.data.byteLength??0,scene.detail);
    device.queue.writeBuffer(b.nodes,0,fixed.nodes);
    device.queue.writeBuffer(b.faces,0,fixed.triangles);
    device.queue.writeBuffer(b.surfaces,0,packSurfaces(scene.fixed.surfaces));
    if(pipeline.moving){
      device.queue.writeBuffer(b.nodes,b.nodes.size/2,fixed.nodes);
      device.queue.writeBuffer(b.faces,b.faces.size/2,fixed.triangles);
    }
    this.colorAttachments = [image.normalDepth,image.material,image.motion,image.emission].map((t,i)=>({
      view:t.createView(),loadOp:'clear' as const, clearValue:i===0?[0,0,0,-1]:i===1?[1,1,1,1]:[0,0,0,0],storeOp:'store' as const,
    }));
    this.depthAttachment = {
      view:image.z.createView(),depthLoadOp:'clear' as const,depthClearValue:0,depthStoreOp:'store' as const,
    };
    const model = {0:b.frame,1:b.nodes,2:b.faces,3:b.surfaces,4:b.lights,5:b.sky};
    this.visibilityGroup = group(device,pipeline.raster,0,{0:b.frame,2:b.faces,3:b.surfaces,5:b.sky});
    const extra:Record<number,GPUBuffer>={};
    if(pipeline.share){
      const area=this.cells[0]*this.cells[1];
      const capacity=Math.min(2,Math.floor(device.limits.maxStorageBufferBindingSize/(48*area)));
      if(capacity<1)throw Error('Secondary samples exceed storage limit');
      const records=extra[7]=buffer(device,'secondary samples',area*capacity*48);
      const grid=extra[8]=buffer(device,'irradiance grid',20*(1<<19));
      const bounce=lighting('shared indirect'), glossy=lighting('shared glossy');
      const decay=pipeline.decay?[
        group(device,pipeline.decay,0,{0:b.frame}),
        group(device,pipeline.decay,1,{8:grid}),
      ]:undefined;
      this.cache={records,grid,bounce,glossy,decay,groups:[
        group(device,pipeline.share,0,{0:b.frame}),
        group(device,pipeline.share,1,{...extra,9:image.bounce,10:image.glossy,11:bounce,12:glossy}),
      ]};
    }
    if(pipeline.glass && (scene.controls.blocks || scene.fixed.surfaces.some(s=>s.material.ior))){
      this.glass=causticPass(this,pipeline.glass);
    }
    if(pipeline.caustics){
      this.caustics=causticPass(this,pipeline.caustics);
      extra[13]=this.caustics.flux;
    }
    this.lightGroups = [
      group(device,pipeline.illuminate,0,model),
      group(device,pipeline.illuminate,1,{0:image.normalDepth,1:image.material,2:image.emission,
        3:image.z,4:image.direct,5:image.bounce,6:image.glossy,14:image.lightDelta,...extra}),
    ];
    this.referenceGroups = [
      group(device,pipeline.accumulate,0,model),group(device,pipeline.accumulate,1,{0:b.sum}),
    ];
    this.displayGroups = [
      group(device,pipeline.present,0,pipeline.moving?{0:b.frame,1:b.nodes,2:b.faces,5:b.sky}:{0:b.frame,5:b.sky}),
      group(device,pipeline.present,1,{0:image.normalDepth,1:image.material,2:image.emission,3:image.direct,
        4:image.bounce,5:image.glossy,6:b.sum,7:image.resolved,8:image.motion}),
    ];
  }

  get vertexCount(){return 3*this.triangleCount;}

  private updateGeometry(s: RenderState, previous: Controls) {
    const current = s.controls;
    const paired=this.pipeline.moving && ((s.kinetic??0)&dynamics.PAIRED_SHADOWS)!==0;
    const key = JSON.stringify([current,previous,s.uniformLights,paired]);
    if (key===this.geometryKey) return;
    const b = this.buffers, q = this.device.queue;
    const copies=this.pipeline.moving?2:1;
    const upload=(faces:Float32Array<ArrayBuffer>,range?:[number,number],offset=0)=>{
      const [start,end]=range??[0,faces.length];
      if(end>start)q.writeBuffer(b.faces,offset+this.fixed.triangles.byteLength+4*start,faces.subarray(start,end));
    };
    const priorNodes=this.nodeCount;
    // Batch.bake reuses the same typed arrays. Upload the prior pose first.
    if(this.live && paired){
      q.writeBuffer(b.nodes,b.nodes.size/2+this.fixed.nodes.byteLength,this.live.nodes);
      upload(this.live.faces,this.live.faceRange,b.faces.size/2);
      q.writeBuffer(b.lights,b.lights.size/2,this.live.lights);
    }
    const mesh = new Mesh(), fixed = this.scene.fixed;
    const bake = this.scene.dynamic(mesh,current,previous);
    const base = this.fixed;
    const hierarchy = bake ? bake(base.nodes.length/8,base.triangles.length/24)
      : buildBVH(mesh,base.nodes.length/8,base.triangles.length/24,fixed.surfaces.length,fixed.lights.length);
    if(this.glass && 'glassAreas' in hierarchy && hierarchy.glassAreas)this.glass.update(hierarchy.glassAreas);
    this.triangleCount = base.triangles.length/24 + hierarchy.triangles.length/24;
    this.nodeCount = (base.nodes.length+hierarchy.nodes.length)/8;
    this.lightCount = fixed.lights.length + mesh.lights.length;
    const changes='changes' in hierarchy ? hierarchy.changes : undefined;
    if(changes)changes[3]=paired?priorNodes:0;
    this.retention=changes?.[4]??0;
    if (this.triangleCount*96>b.faces.size/copies || this.nodeCount*32>b.nodes.size/copies ||
        (fixed.surfaces.length+mesh.surfaces.length)*64>b.surfaces.size || this.lightCount*64+(changes?.byteLength??0)>b.lights.size/copies) {
      throw new Error('Scene exceeds dynamic geometry capacity');
    }
    const range=this.live && 'faceRange' in hierarchy?hierarchy.faceRange:undefined;
    const live=this.live={
      faceRange:paired?range:undefined,
      nodes:hierarchy.nodes,faces:hierarchy.triangles,
      surfaces:packSurfaces(mesh.surfaces,fixed.surfaces.length),
      lights:packLights([...fixed.lights,...mesh.lights],s.uniformLights),
    };
    q.writeBuffer(b.nodes,base.nodes.byteLength,live.nodes);
    upload(live.faces,range);
    q.writeBuffer(b.surfaces,fixed.surfaces.length*64,live.surfaces);
    q.writeBuffer(b.lights,0,live.lights);
    if(changes)q.writeBuffer(b.lights,live.lights.byteLength,changes);
    this.geometryKey = key;
  }

  prepare(s: RenderState) {
    const still=unchanged(s,this.last);
    s.tick = nextTick(s,this.last,still);
    const prior = s.reset ? s : this.last ?? s;
    this.updateGeometry(s,prior.controls);
    const f = this.uniforms;
    const full = this.layout.fullSize ?? this.size;
    f.set(packView(s.camera,full,s.exposure));
    f.set(packView(prior.camera,full,prior.exposure),16);
    f.set([...s.jitter,...prior.jitter],32);
    f.set([this.nodeCount,this.lightCount,(this.scene.environment??0)*s.controls.intensity/(this.env?.average??1),s.controls.angle],36);
    new Uint32Array(f.buffer).set([s.seed,s.index,s.spp,s.bounces],40);
    const a = prior.controls, b = s.controls;
    const moved=b.blocks?.reduce((d,v,i)=>{
      const old=a.blocks?.[i]??v;
      return Math.max(d,Math.hypot(v.x-old.x,v.z-old.z)+.3*Math.abs(v.angle-old.angle));
    },0)??0;
    const delta = moved+Number(a.count!==b.count)+Math.abs(a.intensity-b.intensity)+Math.abs(a.size-b.size)+
      Math.hypot(a.x-b.x,a.z-b.z)+Math.abs(a.angle-b.angle)+
      Math.max(...a.tint.map((t,i)=>Math.abs(t-b.tint[i])));
    f.set([this.layout.stride,s.mode,delta,+s.textures],44);
    f.set([...(this.layout.origin??[0,0]),...this.size],48);
    f.set([b.time,+s.reset,this.env?.width??0,this.env?.height??0,s.method==='reference'?1:s.method==='filter'?2:0,0,0,0],52);
    if(s.kinetic) f[58]=s.kinetic;
    if(this.glass?.active && s.bounces>0 && s.method==='filter' && (s.mode===0 || s.mode===2))f[47]+=2;
    if((f[58]&dynamics.RETAIN_IRRADIANCE)!==0){
      f[52]=s.reset?0:this.retention*Math.max(0,1-6*delta);
    }
    if(s.beam)f.set(s.beam,59);
    if(s.kinetic && this.env)f.set([Number(!!this.scene.detail),...b.tint,-1],59);
    const aperture=s.guided && this.scene.aperture?.(b);
    if(aperture){
      f.set([.31,...aperture],57);
      f[52]=movingAperture(s,prior,delta) ? a.angle : -1;
    }
    f.set([s.divider,s.compare==='reference'?1:s.compare==='error'?2:0,s.refine && !s.divider && s.method==='filter'?s.tick:s.referencePass,s.referenceSpp],64);
    // The progressive integrator owns the hold buffer after the quiet interval.
    // A negative age encodes a moving view of a fixed world. Positive ages
    // allow same-pixel accumulation only while the camera also stays put.
    const fixedScene=!still && unchanged({...s,camera:prior.camera},this.last);
    const age=still && prior.tick<0?Math.min(Math.max(0,f[68])+1,65535):fixedScene?-1:0;
    f.set([age,+s.stratified+2*Number(s.coherent),+s.glossyGuide,s.tick>=6?2:+(s.coverage && s.mode!==7)],68);
    this.device.queue.writeBuffer(this.buffers.frame,0,f);
    this.last = structuredClone(s);
  }

  encodeLighting(encoder: GPUCommandEncoder,times: PassTimes={}) {
    const raster = encoder.beginRenderPass({
      label:'visibility',colorAttachments:this.colorAttachments,
      depthStencilAttachment:this.depthAttachment,timestampWrites:times.visibility,
    });
    raster.setPipeline(this.pipeline.raster);
    raster.setBindGroup(0,this.visibilityGroup);
    raster.draw(this.vertexCount);
    raster.end();
    if(this.cache){
      const moving=(this.uniforms[58]&dynamics.RETAIN_IRRADIANCE)!==0 && this.uniforms[52]>0;
      // Only consecutive small changes of the opening may rescale the cache.
      const swing=this.uniforms[57]>0 && this.uniforms[46]<.085 &&
        Math.min(this.uniforms[39],this.uniforms[52])>.02;
      if(this.cache.decay && this.pipeline.decay && (this.uniforms[68]!==0 || swing || moving)){
        const pass=encoder.beginComputePass({label:'irradiance history'});
        pass.setPipeline(this.pipeline.decay);
        this.cache.decay.forEach((bindings,i)=>pass.setBindGroup(i,bindings));
        pass.dispatchWorkgroups(this.cache.grid.size/(20*128));
        pass.end();
      }else encoder.clearBuffer(this.cache.grid);
      encoder.clearBuffer(this.cache.records);
    }
    this.caustics?.encode(encoder,times);
    const light = encoder.beginComputePass({label:'paths',timestampWrites:times.paths});
    light.setPipeline(this.pipeline.illuminate);
    this.lightGroups.forEach((bg,i)=>light.setBindGroup(i,bg));
    light.dispatchWorkgroups(Math.ceil(this.cells[0]/8),Math.ceil(this.cells[1]/8));
    light.end();
    if(this.cache && this.pipeline.share){
      const pass=encoder.beginComputePass({label:'irradiance',timestampWrites:times.irradiance});
      pass.setPipeline(this.pipeline.share);
      this.cache.groups.forEach((bindings,i)=>pass.setBindGroup(i,bindings));
      pass.dispatchWorkgroups(Math.ceil(this.cells[0]/8),Math.ceil(this.cells[1]/8));
      pass.end();
    }
  }

  encodeStill(encoder:GPUCommandEncoder,tick:number){
    if(!this.pipeline.still)throw Error('Refinement unavailable');
    this.still??=makeStill(this,this.pipeline.still);
    this.still.encode(encoder,tick);
  }

  encodeReference(encoder: GPUCommandEncoder,times: PassTimes={}) {
    const pass = encoder.beginComputePass({label:'reference',timestampWrites:times.reference});
    pass.setPipeline(this.pipeline.accumulate);
    this.referenceGroups.forEach((bg,i)=>pass.setBindGroup(i,bg));
    pass.dispatchWorkgroups(Math.ceil(this.size[0]/8),Math.ceil(this.size[1]/8));
    pass.end();
  }

  encodeDisplay(encoder: GPUCommandEncoder,view: GPUTextureView,times: PassTimes={}) {
    const display = encoder.beginRenderPass({
      label:'display',colorAttachments:[{view,loadOp:'clear',storeOp:'store'}],timestampWrites:times.display,
    });
    display.setPipeline(this.pipeline.present);
    this.displayGroups.forEach((bg,i)=>display.setBindGroup(i,bg));
    display.draw(3);
    display.end();
  }

  destroy() {
    this.still?.destroy();
    this.caustics?.destroy();
    this.glass?.destroy();
    if(this.cache){
      const {records,grid,bounce,glossy}=this.cache;
      for(const resource of [records,grid,bounce,glossy])resource.destroy();
    }
    for (const x of Object.values(this.images)) x.destroy();
    for (const b of Object.values(this.buffers)) b.destroy();
  }
}
