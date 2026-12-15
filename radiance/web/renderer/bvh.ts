import { add, dot, scale, sub, cross, type V3 } from '../../shared/math';
import type { Mesh, Triangle } from '../scenes/mesh';

type Bounds = { min: V3; max: V3 };
type Primitive = Bounds & { center: V3; triangle: Triangle };
type Bin = Bounds & { count: number };
export type Hierarchy = {
  nodes: Float32Array<ArrayBuffer>;
  triangles: Float32Array<ArrayBuffer>;
  order: Triangle[];
};

function empty(): Bin {
  return {min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity],count:0};
}

function extend(to: Bounds, p: V3) {
  for (let i = 0; i < 3; i++) {
    to.min[i] = Math.min(to.min[i],p[i]);
    to.max[i] = Math.max(to.max[i],p[i]);
  }
}

function merge(to: Bounds, from: Bounds) {
  extend(to, from.min);
  extend(to, from.max);
}

function area(bounds: Bounds) {
  const [x,y,z] = sub(bounds.max, bounds.min);
  return x*y+y*z+z*x;
}

// A preorder escape link lets a shadow query skip a subtree without a per-ray stack.
export function buildBVH(mesh: Mesh, nodeOffset = 0, triangleOffset = 0,
                         surfaceOffset = 0, lightOffset = 0): Hierarchy {
  const primitives: Primitive[] = mesh.triangles.map(triangle => {
    if(!mesh.surfaces[triangle.surface])throw Error('Unknown material '+triangle.surface);
    if(triangle.lamp!==-1 && !mesh.lights[triangle.lamp])throw Error('Unknown emitter '+triangle.lamp);
    const b = empty();
    for (const p of triangle.p) extend(b,p);
    return {...b, triangle, center: scale(add(b.min,b.max),.5)};
  });
  const order: Triangle[] = [];
  const nodes = new Float32Array(16*primitives.length);
  const triangles = new Float32Array(24*primitives.length);
  let numNodes = 0;

  function emit(start: number, end: number) {
    const node = numNodes++ * 8;
    const bounds = empty(), centers = empty();
    for (let i = start; i < end; i++) {
      merge(bounds, primitives[i]);
      extend(centers, primitives[i].center);
    }
    for (let axis = 0; axis < 3; axis++) {
      nodes[node+axis] = bounds.min[axis]-0.00001;
      nodes[node+4+axis] = bounds.max[axis]+0.00001;
    }

    let best = (end-start-.5)*area(bounds), splitAxis = -1, cut = 0;
    const binCount = 8;
    for (let axis = 0; axis < 3 && end-start > 2; axis++) {
      const extent = centers.max[axis]-centers.min[axis];
      if (extent < 1e-6) continue;
      const bins = Array.from({length:binCount}, empty);
      const base = centers.min[axis];
      for (let i = start; i < end; i++) {
        const item = primitives[i];
        const bin = bins[Math.min(binCount-1, Math.floor((item.center[axis]-base)*binCount/extent))];
        merge(bin,item);
        bin.count++;
      }
      const left = empty(), right = empty(), costs = new Float64Array(binCount);
      for (let i = binCount-1; i > 0; i--) {
        if (bins[i].count) merge(right,bins[i]);
        right.count += bins[i].count;
        costs[i] = right.count*area(right);
      }
      for (let i = 0; i < binCount-1; i++) {
        if (bins[i].count) merge(left,bins[i]);
        left.count += bins[i].count;
        const cost = left.count*area(left) + costs[i+1];
        if (cost < best) {
          best = cost;
          splitAxis = axis;
          cut = base + extent * (i+1)/binCount;
        }
      }
    }

    let mid = start;
    if (splitAxis !== -1) {
      for (let i = start; i < end; i++) {
        if (primitives[i].center[splitAxis] < cut) {
          [primitives[mid], primitives[i]] = [primitives[i], primitives[mid]];
          mid++;
        }
      }
    }
    if (mid !== start && mid !== end) {
      emit(start,mid);
      emit(mid,end);
      nodes[node+7] = nodeOffset + numNodes;
      return;
    }

    nodes[node+3] = triangleOffset + order.length;
    nodes[node+7] = -(end-start);
    for (let i = start; i < end; i++) {
      const t = primitives[i].triangle;
      const [a,b,c] = t.p;
      const offset = order.length * 24;
      triangles.set([...a, t.surface+surfaceOffset, ...sub(b,a), t.lamp < 0 ? -1 : lightOffset+t.lamp,
        ...sub(c,a), 0, ...t.n[0], 0, ...t.n[1], 0, ...t.n[2], 0], offset);
      order.push(t);
    }
  }
  if (primitives.length) emit(0,primitives.length);
  return {nodes: nodes.slice(0,numNodes*8), triangles, order};
}

export function hitTriangle(o: V3, d: V3, triangle: Triangle) {
  const [a,b,c] = triangle.p, e1 = sub(b,a), e2 = sub(c,a);
  const h = cross(d,e2);
  const det = dot(e1,h);
  if (Math.abs(det) < 1e-10) return Infinity;
  const s = sub(o,a), q = cross(s,e1);
  const u = dot(s,h)/det, v = dot(d,q)/det;
  const t = dot(e2,q)/det;
  return u >= 0 && v >= 0 && u+v <= 1 && t > 1e-5 ? t : Infinity;
}

export function hitBVH(o: V3, d: V3, {nodes,order}: Hierarchy) {
  let t = Infinity, index = 0;
  while (index < nodes.length) {
    const exit = nodes[index+7];
    if (exit < 0) {
      const first = nodes[index+3];
      for (let i = first; i < first-exit; i++) t = Math.min(t,hitTriangle(o,d,order[i]));
      index += 8;
      continue;
    }
    let lo = 0, hi = t;
    for (let i = 0; i < 3; i++) {
      const a = (nodes[index+i]-o[i])/(d[i] || 1e-20);
      const b = (nodes[index+4+i]-o[i])/(d[i] || 1e-20);
      lo = Math.max(lo, Math.min(a,b));
      hi = Math.min(hi, Math.max(a,b));
    }
    index = hi < lo ? exit*8 : index+8;
  }
  return t;
}
