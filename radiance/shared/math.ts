export type V3 = [number, number, number];
export type V2 = [number, number];
export const zero: V3 = [0, 0, 0];
export const up: V3 = [0, 1, 0];

export const add = (a: V3, b: V3): V3 => [a[0]+b[0], a[1]+b[1], a[2]+b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
export const scale = (v: V3, s: number): V3 => [v[0]*s, v[1]*s, v[2]*s];
export const mul = (a: V3, b: V3): V3 => [a[0]*b[0], a[1]*b[1], a[2]*b[2]];
export const dot = (a: V3, b: V3) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
export const cross = (a: V3, b: V3): V3 => [
  a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0],
];
export const length = (v: V3) => Math.sqrt(dot(v, v));
export const unit = (v: V3) => scale(v, 1 / Math.max(1e-12, length(v)));
export const mix = (a: V3, b: V3, t: number) => add(scale(a, 1-t), scale(b, t));
export const luma = (c: V3) => dot(c, [0.2126, 0.7152, 0.0722]);
export const gray = (n: number): V3 => [n, n, n];
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export const yaw = (v: V3, a: number): V3 => {
  const s = Math.sin(a), c = Math.cos(a);
  return [c*v[0] + s*v[2], v[1], c*v[2] - s*v[0]];
};

export type Camera = { eye: V3; target: V3; fov: number; up?: V3 };

export function basis(camera: Camera, height: number) {
  const forward = unit(sub(camera.target, camera.eye));
  const right = unit(cross(forward, camera.up ?? up));
  const vertical = cross(right, forward);
  return { eye: camera.eye, right, vertical, forward, focal: height * 0.5 / Math.tan(camera.fov*Math.PI/360) };
}

export function project(camera: Camera, [width, height]: V2, p: V3): V3 {
  const b = basis(camera, height);
  const offset = sub(p, b.eye);
  const z = dot(offset, b.forward);
  return [width/2 + dot(offset, b.right)*b.focal/z, height/2 - dot(offset, b.vertical)*b.focal/z, z];
}

export function viewRay(camera: Camera, [w,h]: V2, [x,y]: V2): V3 {
  const b = basis(camera, h);
  return add(b.forward, add(scale(b.right, (x-w/2)/b.focal), scale(b.vertical, (h/2-y)/b.focal)));
}

export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ seed >>> 15, seed | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
