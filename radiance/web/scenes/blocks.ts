import {clamp, type V2, type V3} from '../../shared/math';
import {matte, Mesh, relativePose} from './mesh';
import {buildBVH, type Hierarchy} from '../renderer/bvh';
import {opticalAreas} from '../renderer/pack';
import type {GeometryBake} from './scene';

export const finishes = {
  Chalk: matte(.73),
  Porcelain: matte([.85,.82,.73],.16),
  Cobalt: matte([.025,.097,.48],.23),
  Jade: matte([.025,.36,.20],.24),
  Terracotta: matte([.68,.16,.053],.58),
  Copper: matte([.96,.53,.36],.15,1),
  Gold: matte([.98,.74,.29],.12,1),
  Chrome: matte(.94,.055,1),
  Glass: {...matte([.97,.994,.985],.065),ior:1.5},
  Aquamarine: {...matte([.19,.86,.94],.065),ior:1.5},
};

export type Block = {
  x:number; z:number; angle:number; scale:number; dimensions:V3;
  shape:'Box'|'Sphere'|'Cylinder';
  finish:keyof typeof finishes;
};

export function originalBlocks():Block[] {
  return [
    {x:.33,z:-.32,angle:.28,dimensions:[.59,1.14,.60],scale:1,shape:'Box',finish:'Chalk'},
    {x:-.36,z:.33,angle:-.31,dimensions:[.57,.57,.57],scale:1,shape:'Box',finish:'Chalk'},
  ];
}

export function glassStudy():Block[]{
  const [tall,short]=originalBlocks();
  return [
    {...tall,x:.38,z:-.3,scale:1.04,finish:'Gold',shape:'Cylinder'},
    {...short,x:-.34,z:.32,scale:1.48,finish:'Aquamarine',shape:'Sphere'},
  ];
}

function pose(b:Block){
  return {translation:[b.x,0,b.z] as V3,angle:b.shape==='Box'?b.angle:0};
}

export function addBlocks(mesh:Mesh, blocks:Block[], previous=blocks){
  blocks.forEach((b,i)=>{
    const material=finishes[b.finish];
    const surface=mesh.material(material,relativePose(pose(previous[i]),pose(b)));
    // Keep a resolvable air gap between the exit interface and the floor.
    const foot=material.ior ? .0004 : 0;
    const [w,h,d]=b.dimensions.map(v=>v*b.scale);
    const r=w/2;
    if(b.shape==='Sphere')mesh.ball([b.x,foot+r,b.z],r,surface,64);
    else if(b.shape==='Cylinder')mesh.lathe([b.x,foot,b.z],[[0,0],[r,0],[r,0],[r,h],[r,h],[0,h]],surface,64);
    else mesh.box([b.x,foot+h/2,b.z],[w,h,d],surface,b.angle);
  });
}

// Keep the high-resolution geometry in object space. Translation changes
// only each node's bounds and the world-space origin of each packed face.
export function blockBatch(fixed:Mesh){
  let stamp='', parts:Hierarchy[]=[], glassAreas=new Float32Array(0);
  let lightNode=0,lightFace=0;
  return (mesh:Mesh,blocks:Block[],previous=blocks):GeometryBake=>{
    for(const [i,b] of blocks.entries()){
      mesh.material(finishes[b.finish],relativePose(pose(previous[i]),pose(b)));
    }
    return (nodeOffset,faceOffset)=>{
      const local=blocks.map(b=>({...b,x:0,z:0}));
      const key=JSON.stringify([nodeOffset,faceOffset,local]);
      if(key!==stamp){
        lightNode=nodeOffset;
        lightFace=faceOffset;
        parts=local.map((b,i)=>{
          const object=new Mesh();
          addBlocks(object,[b]);
          const tree=buildBVH(object,lightNode,lightFace,fixed.surfaces.length+i);
          lightNode+=tree.nodes.length/8;
          lightFace+=tree.order.length;
          for(const face of tree.order)face.surface=i;
          return tree;
        });
        glassAreas=opticalAreas(parts.flatMap(t=>t.order),mesh.surfaces,'glass',faceOffset);
        stamp=key;
      }
      const light=buildBVH(mesh,lightNode,lightFace,fixed.surfaces.length);
      const nodes=new Float32Array(8*(lightNode-nodeOffset)+light.nodes.length);
      const triangles=new Float32Array(24*(lightFace-faceOffset)+light.triangles.length);
      let n=0,t=0;
      for(const [i,part] of parts.entries()){
        const {x,z}=blocks[i];
        nodes.set(part.nodes,n);
        triangles.set(part.triangles,t);
        const end=n+part.nodes.length,last=t+part.triangles.length;
        for(;n<end;n+=4){nodes[n]+=x;nodes[n+2]+=z;}
        for(;t<last;t+=24){triangles[t]+=x;triangles[t+2]+=z;}
      }
      nodes.set(light.nodes,n);
      triangles.set(light.triangles,t);
      return {nodes,triangles,glassAreas};
    };
  };
}

function axes(b:Block):V2[]{
  if(b.shape!=='Box')return [];
  const c=Math.cos(b.angle),s=Math.sin(b.angle);
  return [[c,-s],[s,c]];
}

function extent(b:Block,[x,z]:V2){
  const [w,,d]=b.dimensions;
  if(b.shape!=='Box')return w*b.scale/2;
  const c=Math.cos(b.angle),s=Math.sin(b.angle);
  return (w*Math.abs(c*x-s*z)+d*Math.abs(s*x+c*z))*b.scale/2;
}

// Separate oriented footprints along their shortest valid escape direction.
// A round object can also touch the corner of a box between its face normals.
export function place(blocks:Block[],index:number,change:Partial<Block>):Block[]{
  const b={...blocks[index],...change}, other=blocks[1-index];
  const limitX=.999-extent(b,[1,0]), limitZ=.999-extent(b,[0,1]);
  b.x=clamp(b.x,-limitX,limitX);
  b.z=clamp(b.z,-limitZ,limitZ);
  const candidates=[...axes(b),...axes(other)];
  if(!candidates.length)candidates.push([1,0]);
  for(const [round,box] of [[b,other],[other,b]]){
    if(round.shape==='Box')continue;
    let dx=round.x-box.x,dz=round.z-box.z;
    for(const axis of axes(box)){
      const [x,z]=axis,r=extent(box,axis);
      const along=clamp(x*dx+z*dz,-r,r);
      dx-=x*along;dz-=z*along;
    }
    const len=Math.hypot(dx,dz);
    if(len>1e-8)candidates.push([dx/len,dz/len]);
  }
  let length=Infinity,move:V2=[0,0];
  for(const axis of candidates){
    const [x,z]=axis;
    const gap=(b.x-other.x)*x+(b.z-other.z)*z;
    const overlap=extent(b,axis)+extent(other,axis)+.002-Math.abs(gap);
    if(overlap<=0){length=0;move=[0,0];break;}
    const shift=gap<0?-overlap:overlap;
    if(overlap<length && Math.abs(b.x+x*shift)<=limitX && Math.abs(b.z+z*shift)<=limitZ){
      length=overlap;move=[x*shift,z*shift];
    }
  }
  if(!Number.isFinite(length))return blocks;
  b.x+=move[0];b.z+=move[1];
  return blocks.map((v,i)=>i===index?b:v);
}
