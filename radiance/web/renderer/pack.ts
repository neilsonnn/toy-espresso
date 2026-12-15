import { basis, cross, length, sub, type Camera, type V2 } from '../../shared/math';
import { type Surface, type Emitter, type Triangle } from '../scenes/mesh';

export function packSurfaces(surfaces: Surface[], idOffset = 0) {
  const data = new Float32Array(16*surfaces.length);
  for (const [i,{material: m, toPrevious: p, id}] of surfaces.entries()) {
    data.set([...m.color,m.rough,...m.emission,m.ior??m.metal,m.pattern,m.frequency,id+idOffset,Number(m.source??false),
              ...p.translation,p.angle],16*i);
  }
  return data;
}

export function packLights(lights: Emitter[], uniform = false) {
  let cumulative = 0;
  const total = lights.reduce((sum,l) => sum+l.power,0);
  const data = new Float32Array(16*lights.length);
  for (const [i,l] of lights.entries()) {
    const prob = total && !uniform ? l.power / total : 1/lights.length;
    cumulative += prob;
    const shape=l.kind?{window:-1,sun:-2,shade:-3}[l.kind]:l.radius??0;
    data.set([...l.center,prob,...l.u,l.area,...l.v,cumulative,...l.color,shape],i*16);
  }
  return data;
}

export function conductorAreas(faces:Triangle[],surfaces:Surface[]){
  return opticalAreas(faces,surfaces,'metal',0);
}

export function opticalAreas(faces:Triangle[],surfaces:Surface[],kind:'glass'|'metal',offset:number){
  const entries:number[]=[];
  let area=0;
  faces.forEach(({p:[a,b,c],surface,lamp},i)=>{
    const material=surfaces[surface].material;
    if(lamp>=0 || (kind==='glass'?!material.ior:material.metal!==1))return;
    const d=.5*length(cross(sub(b,a),sub(c,a)));
    if(!d)return;
    area+=d;
    entries.push(area,i+offset);
  });
  return new Float32Array(entries);
}

export function packView(camera: Camera, [width,height]: V2, exposure: number) {
  const b = basis(camera,height);
  return [...b.eye,b.focal,...b.right,width,...b.vertical,height,...b.forward,exposure];
}
