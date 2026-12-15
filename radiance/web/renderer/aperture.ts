import type {RenderState} from './renderer';

type Frame=Pick<RenderState,'method'|'reset'|'tick'|'guided'|'index'|'controls'>;

// Energy and geometry from the previous live pass are only meaningful for
// an uninterrupted angle change. Playback can skip frames or hold a still.
export function movingAperture(s:Frame,prior:Frame,lightDelta:number){
  return !s.reset && prior.tick<0 && prior.index+1===s.index &&
    s.method==='filter' && prior.method==='filter' && s.guided && prior.guided &&
    lightDelta>0 && lightDelta===Math.abs(s.controls.angle-prior.controls.angle);
}
