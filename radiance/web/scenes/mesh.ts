import { add, cross, dot, gray, length, luma, mul, scale, sub, unit, yaw, zero, type V3 } from '../../shared/math';

export type Material = {
  color: V3;
  rough: number;
  metal: number;
  ior?: number;
  emission: V3;
  source?: boolean;
  pattern: number;
  frequency: number;
};
export type Triangle = {
  p: [V3, V3, V3];
  n: [V3, V3, V3];
  surface: number;
  lamp: number;
};
export type Emitter = { center: V3; u: V3; v: V3; color: V3; area: number; power: number; radius?: number; kind?: 'window'|'sun'|'shade' };
export type Surface = { material: Material; toPrevious: Transform; id: number };
export type Transform = { translation: V3; angle: number };
export const identity: Transform = { translation: zero, angle: 0 };

export const matte = (color: V3 | number, rough = 0.8, metal = 0, pattern = 0, frequency = 1): Material => ({
  color: typeof color === 'number' ? gray(color) : color, rough, metal, emission: zero, pattern, frequency,
});

export function relativePose(previous: Transform, current: Transform): Transform {
  const angle = previous.angle - current.angle;
  return { angle, translation: sub(previous.translation, yaw(current.translation, angle)) };
}

export function transform(pose: Transform, p: V3): V3 {
  return add(yaw(p, pose.angle), pose.translation);
}

export class Mesh {
  triangles: Triangle[] = [];
  lights: Emitter[] = [];
  surfaces: Surface[] = [];

  material(material: Material, toPrevious = identity, id = this.surfaces.length + 1) {
    return this.surfaces.push({material, toPrevious, id}) - 1;
  }

  tri(a: V3, b: V3, c: V3, surface: number, normals?: [V3, V3, V3], lamp = -1) {
    const normal = cross(sub(b, a), sub(c, a));
    if (dot(normal, normal) < 1e-18) return;
    const n = unit(normal);
    this.triangles.push({p: [a,b,c], n: normals ?? [n,n,n], surface, lamp});
  }

  quad(a: V3, b: V3, c: V3, d: V3, surface: number, lamp = -1) {
    this.tri(a,b,c,surface,undefined,lamp);
    this.tri(a,c,d,surface,undefined,lamp);
  }

  rect(center: V3, u: V3, v: V3, surface: number, lamp = -1) {
    const a = sub(center, scale(add(u,v), 0.5));
    this.quad(a, add(a,u), add(add(a,u),v), add(a,v), surface, lamp);
  }

  // u and v span the entire emitting area. The emitting side faces u cross v.
  light(center: V3, u: V3, v: V3, color: V3, previous = center) {
    const area = length(cross(u,v));
    if (area < 1e-8) throw new Error('Emitter has zero area');
    const material = this.material({...matte(0), emission: color, source:true}, {translation: sub(previous, center), angle: 0});
    const index = this.lights.push({center,u,v,color,area,power: luma(color)*area}) - 1;
    this.rect(center,u,v,material,index);
  }

  box(center: V3, size: V3, surface: number, angle = 0) {
    const axes: V3[] = [yaw([size[0],0,0],angle), [0,size[1],0], yaw([0,0,size[2]],angle)];
    for (let i = 0; i < 3; i++) {
      const a = axes[i], u = axes[(i+1)%3], v = axes[(i+2)%3];
      this.rect(add(center,scale(a,0.5)), u, v, surface);
      this.rect(sub(center,scale(a,0.5)), v, u, surface);
    }
  }

  patch(surface: number, nu: number, nv: number, evaluate: (u: number,v: number) => [V3,V3]) {
    let prev: [V3,V3][] = [];
    for (let j = 0; j <= nv; j++) {
      const row: [V3,V3][] = [];
      for (let i = 0; i <= nu; i++) {
        const d = row[i] = evaluate(i/nu, j/nv);
        if (i && j) {
          const a = prev[i-1], b = prev[i], c = row[i-1];
          this.tri(a[0], b[0], c[0], surface, [a[1],b[1],c[1]]);
          this.tri(b[0], d[0], c[0], surface, [b[1],d[1],c[1]]);
        }
      }
      prev = row;
    }
  }

  ball(center: V3, radius: number | V3, surface: number, slices = 32) {
    const radii = typeof radius === 'number' ? gray(radius) : radius;
    this.patch(surface, slices, Math.ceil(slices/2), (u,v) => {
      const a = 2*Math.PI*u, b = Math.PI*v;
      const s: V3 = [Math.cos(a)*Math.sin(b), Math.cos(b), Math.sin(a)*Math.sin(b)];
      return [add(center,mul(radii,s)), unit([s[0]/radii[0],s[1]/radii[1],s[2]/radii[2]])];
    });
  }

  lathe(center: V3, profile: [number,number][], surface: number, slices = 32) {
    this.patch(surface, slices, profile.length-1, (u,v) => {
      const i = Math.round(v*(profile.length-1));
      const [r,h] = profile[i], a = Math.PI*2*u;
      const before = profile[Math.max(0,i-1)], after = profile[Math.min(i+1,profile.length-1)];
      const dh = after[1]-before[1], dr = after[0]-before[0];
      return [add(center, [r*Math.cos(a),h,r*Math.sin(a)]), unit([dh*Math.cos(a),-dr,dh*Math.sin(a)])];
    });
  }
}
