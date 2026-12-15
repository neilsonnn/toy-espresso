import type {V2} from '../shared/math';
import {Filter,type FilterPipelines} from './reconstruct/filter';
import {initial,type Pipelines,Renderer,type Layout,type PassTimes} from './renderer/renderer';
import {priorFrames} from './renderer/still';
import type {Scene} from './scenes/scene';

export function subpixel(index:number):V2 {
  // A prime period visits every jitter on each of the four sparse phases.
  return [((index*7+3)%17-8)/17,((index*5+9)%17-8)/17];
}

export function frameLoop(device:GPUDevice,context:GPUCanvasContext,p:Pipelines,
                          scene:Scene,layout:Layout,fp?:FilterPipelines) {
  const renderer=new Renderer(device,p,scene,layout);
  const state=initial(scene);
  state.coverage=!!fp?.edge;
  const filter=fp?new Filter(renderer,fp):null;
  function draw(times:PassTimes={},output?:GPUTextureView|null) {
    renderer.prepare(state);
    const encoder = device.createCommandEncoder();
    const reference=state.method==='reference';
    const comparison=!reference && state.divider>0 && state.compare!=='raw';
    if(state.tick<0 && !reference){
      renderer.encodeLighting(encoder,times);
      if(state.method==='filter')filter!.encode(encoder,times,state);
    }
    if(state.tick>=-priorFrames)renderer.encodeStill(encoder,state.tick);
    if(reference || comparison)renderer.encodeReference(encoder,times);
    if(output!==null)renderer.encodeDisplay(encoder,output??context.getCurrentTexture().createView(),times);
    device.queue.submit([encoder.finish()]);
    state.index++;
    if(comparison)state.referencePass++;
    state.reset=false;
  }
  return {renderer,state,filter,draw,destroy(){filter?.destroy();renderer.destroy();}};
}
export type FrameLoop=ReturnType<typeof frameLoop>;
