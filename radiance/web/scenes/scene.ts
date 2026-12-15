import { type Camera, type V3, scale, sub, clamp, gray, zero } from '../../shared/math';
import { Mesh, matte } from './mesh';
import { addBlocks, blockBatch, originalBlocks, type Block } from './blocks';

export type Controls = {
  blocks?: Block[];
  x: number;
  z: number;
  size: number;
  intensity: number;
  tint: V3;
  angle: number;
  count: number;
  time: number;
};
export type GeometryBake = (nodeOffset: number, faceOffset: number) => {
  nodes: Float32Array<ArrayBuffer>;
  triangles: Float32Array<ArrayBuffer>;
  changes?: Float32Array<ArrayBuffer>;
  glassAreas?: Float32Array<ArrayBuffer>;
  // Half-open float offsets relative to the preceding bake.
  faceRange?: [number,number];
};

export type Scene = {
  id: string;
  title: string;
  camera: Camera;
  exposure: number;
  controls: Controls;
  fixed: Mesh;
  hierarchy?: { nodes: Float32Array<ArrayBuffer>; triangles: Float32Array<ArrayBuffer> };
  dynamicCapacity?: number;
  dynamic: (mesh: Mesh, state: Controls, previous: Controls) => void | GeometryBake;
  lightPosition?: (s: Controls) => V3;
  environment?: number;
  detail?: Uint8Array<ArrayBuffer>;
  sky?: {width:number; height:number; pixels:Float32Array<ArrayBuffer>};
  aperture?: (s: Controls) => [number, number, number, number, number, number];
};

export function defaults(): Controls {
  return {x:0, z:0, size:1, intensity:1, tint:gray(1), angle:0, count:64, time:0};
}

export function cornell(editable = false): Scene {
  const fixed = new Mesh();
  const white = fixed.material(matte([.735,.725,.69],.92));
  const red = fixed.material(matte([.69,.037,.022],.87));
  const green = fixed.material(matte([.073,.45,.088],.87));
  fixed.rect([0,0,0],[2,0,0],[0,0,-2],white);
  fixed.rect([0,2,0],[2,0,0],[0,0,2],white);
  fixed.rect([0,1,-1],[2,0,0],[0,2,0],white);
  fixed.rect([-1,1,0],[0,0,-2],[0,2,0],red);
  fixed.rect([1,1,0],[0,0,2],[0,2,0],green);
  const controls = defaults();
  if (editable) controls.blocks = originalBlocks();
  else addBlocks(fixed, originalBlocks());

  const objects=blockBatch(fixed);
  function lightPosition(s: Controls): V3 {
    const b = 1-.26*s.size;
    return [clamp(s.x,-b,b),1.986,clamp(s.z,-b,b)];
  }
  return {
    id:'cornell',title:'Cornell box',camera:{eye:[0,1,3.94],target:[0,1,-.12],fov:39},
    exposure:1.45, controls, fixed, lightPosition,
    dynamic(mesh, state, previous) {
      const bake=controls.blocks && objects(mesh,state.blocks ?? controls.blocks,previous.blocks);
      const w = .5*state.size, p = lightPosition(state);
      mesh.light(p, [w,0,0], [0,0,w], scale(state.tint,19*state.intensity), lightPosition(previous));
      const fixture = mesh.material(matte(.13,.45,.6), {angle:0,translation:sub(lightPosition(previous),p)});
      mesh.box([p[0],p[1]+.008,p[2]],[w+.018,.012,w+.018],fixture);
      return bake;
    }
  };
}

export function planeTest(): Scene {
  const fixed = new Mesh();
  fixed.rect([0,0,0],[8,0,0],[0,0,-8],fixed.material(matte(.5)));
  return {
    id:'plane',title:'Radiometry',camera:{eye:[0,2.1,1.9],target:zero,fov:40},exposure:1,
    controls:defaults(),fixed,
    dynamic(mesh, s) {
      mesh.light([s.x,1,s.z],[1,0,0],[0,0,1],scale(s.tint,s.intensity));
    }
  };
}

export function ceilingDrag(t: number): Controls {
  const phase = ((t % 12)+12)%12;
  const s = defaults();
  s.x = .69 * Math.sin(Math.PI*clamp((phase-1)/3,0,2));
  s.z = -.43 * Math.sin(Math.PI*clamp((phase-1)/3,0,2)*2);
  if (phase >= 7 && phase < 8) s.intensity = 0;
  if (phase >= 9 && phase < 10.5) s.tint = [1.7,.85,.31];
  s.time = t;
  return s;
}
