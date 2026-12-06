import * as THREE from 'three/webgpu'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

/** Detail maps tile every TILE metres over box-projected uvs. */
export const TILE = 0.4
let uvSeed = 0

/**
 * Prepare a geometry for the path tracer: non-indexed, optional per-triangle
 * box-projected uvs (in TILE units, so scratches keep a metric scale), and
 * per-triangle tangents from the uv derivatives.
 */
export function finalize(geo: THREE.BufferGeometry, uv: 'box' | 'keep' = 'box', tile = TILE, offset?: [number, number]): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo
  if (!g.attributes.normal) g.computeVertexNormals()
  const P = g.attributes.position
  const N = g.attributes.normal
  const n = P.count
  let UV = g.attributes.uv as THREE.BufferAttribute | undefined
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3()
  if (uv === 'box' || !UV) {
    const uvs = new Float32Array(n * 2)
    // a stable per-geometry offset so parts don't share the same patch of the tile
    const off = offset ? offset[0] : ((++uvSeed * 0.6180339887) % 1) * 7
    const offV = offset ? offset[1] : 0
    for (let i = 0; i < n; i += 3) {
      a.fromBufferAttribute(P, i)
      b.fromBufferAttribute(P, i + 1)
      c.fromBufferAttribute(P, i + 2)
      fn.subVectors(b, a).cross(e1.subVectors(c, a))
      const ax = Math.abs(fn.x), ay = Math.abs(fn.y), az = Math.abs(fn.z)
      for (let k = 0; k < 3; k++) {
        const v = k === 0 ? a : k === 1 ? b : c
        let u0: number, v0: number
        if (ax >= ay && ax >= az) [u0, v0] = [v.z * Math.sign(fn.x || 1), v.y]
        else if (ay >= az) [u0, v0] = [v.x, v.z * Math.sign(fn.y || 1)]
        else [u0, v0] = [v.x * Math.sign(fn.z || 1), v.y]
        uvs[(i + k) * 2] = u0 / tile + off
        uvs[(i + k) * 2 + 1] = v0 / tile + offV
      }
    }
    UV = new THREE.BufferAttribute(uvs, 2)
    g.setAttribute('uv', UV)
  }
  // tangents
  const tan = new Float32Array(n * 4)
  const t = new THREE.Vector3(), bt = new THREE.Vector3(), nv = new THREE.Vector3()
  for (let i = 0; i < n; i += 3) {
    a.fromBufferAttribute(P, i)
    e1.fromBufferAttribute(P, i + 1).sub(a)
    e2.fromBufferAttribute(P, i + 2).sub(a)
    const du1 = UV.getX(i + 1) - UV.getX(i), dv1 = UV.getY(i + 1) - UV.getY(i)
    const du2 = UV.getX(i + 2) - UV.getX(i), dv2 = UV.getY(i + 2) - UV.getY(i)
    const det = du1 * dv2 - du2 * dv1
    if (Math.abs(det) > 1e-12) {
      const r = 1 / det
      t.copy(e1).multiplyScalar(dv2).addScaledVector(e2, -dv1).multiplyScalar(r)
      bt.copy(e2).multiplyScalar(du1).addScaledVector(e1, -du2).multiplyScalar(r)
    } else {
      t.copy(e1)
      bt.copy(e2)
    }
    for (let k = 0; k < 3; k++) {
      nv.fromBufferAttribute(N, i + k)
      const tt = t.clone().addScaledVector(nv, -nv.dot(t))
      if (tt.lengthSq() < 1e-20) tt.set(1, 0, 0).addScaledVector(nv, -nv.x)
      tt.normalize()
      const w = new THREE.Vector3().crossVectors(nv, tt).dot(bt) < 0 ? -1 : 1
      tan.set([tt.x, tt.y, tt.z, w], (i + k) * 4)
    }
  }
  g.setAttribute('tangent', new THREE.BufferAttribute(tan, 4))
  return g
}

export function rbox(w: number, h: number, d: number, r: number, seg = 4) {
  return new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2 - 1e-5, h / 2 - 1e-5, d / 2 - 1e-5))
}

/** Smooth a (radius, y) profile through its control points with a centripetal Catmull-Rom. */
export function smoothProfile(pts: [number, number][], samples = 64): THREE.Vector2[] {
  const curve = new THREE.CatmullRomCurve3(pts.map(([r, y]) => new THREE.Vector3(r, y, 0)), false, 'centripetal')
  return curve.getSpacedPoints(samples).map((p) => new THREE.Vector2(Math.max(0, p.x), p.y))
}

/** Lathe around +y. Author profiles bottom→top on outer surfaces so normals face out. */
export function lathe(pts: [number, number][] | THREE.Vector2[], segs = 96, smooth = 0): THREE.BufferGeometry {
  const v = smooth
    ? smoothProfile(pts as [number, number][], smooth)
    : (pts as Array<[number, number] | THREE.Vector2>).map((p) => (p instanceof THREE.Vector2 ? p : new THREE.Vector2(p[0], p[1])))
  return new THREE.LatheGeometry(v, segs)
}

/** Tube swept along a curve with a variable radius and optional rounded caps. */
export function sweep(
  curve: THREE.Curve<THREE.Vector3>,
  radius: (t: number) => number,
  tubular = 64,
  radial = 16,
  caps = true,
  /** cross-section scale along the curve's normal and binormal (an elliptical tube) */
  ellipse: [number, number] = [1, 1],
): THREE.BufferGeometry {
  const [ea, eb] = ellipse
  const frames = curve.computeFrenetFrames(tubular, false)
  const pos: number[] = []
  const nrm: number[] = []
  const uv: number[] = []
  const idx: number[] = []
  const P = new THREE.Vector3()
  const ring = (center: THREE.Vector3, N: THREE.Vector3, B: THREE.Vector3, T: THREE.Vector3, r: number, slope: number, v: number) => {
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2
      const dir = N.clone().multiplyScalar(Math.cos(a) * ea).addScaledVector(B, Math.sin(a) * eb)
      P.copy(center).addScaledVector(dir, r)
      pos.push(P.x, P.y, P.z)
      const n = N.clone().multiplyScalar(Math.cos(a) / ea).addScaledVector(B, Math.sin(a) / eb).normalize().addScaledVector(T, -slope).normalize()
      nrm.push(n.x, n.y, n.z)
      uv.push(j / radial, v)
    }
  }
  const len = curve.getLength()
  let rows = 0
  const capRows = caps ? 6 : 0
  // start cap (hemisphere)
  const T0 = frames.tangents[0], N0 = frames.normals[0], B0 = frames.binormals[0]
  const c0 = curve.getPointAt(0)
  for (let k = 0; k < capRows; k++) {
    const phi = (Math.PI / 2) * (k / capRows)
    const r0 = radius(0)
    const c = c0.clone().addScaledVector(T0, -Math.cos(phi) * r0)
    const r = Math.sin(phi) * r0
    const n0 = [] as number[]
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2
      const dir = N0.clone().multiplyScalar(Math.cos(a) * ea).addScaledVector(B0, Math.sin(a) * eb)
      P.copy(c).addScaledVector(dir, Math.max(r, 1e-6))
      pos.push(P.x, P.y, P.z)
      const n = dir.clone().multiplyScalar(Math.sin(phi)).addScaledVector(T0, -Math.cos(phi)).normalize()
      nrm.push(n.x, n.y, n.z)
      uv.push(j / radial, 0)
      n0.push(0)
    }
    rows++
  }
  for (let i = 0; i <= tubular; i++) {
    const t = i / tubular
    const r = radius(t)
    const dr = (radius(Math.min(1, t + 1e-3)) - radius(Math.max(0, t - 1e-3))) / (2e-3 * len)
    ring(curve.getPointAt(t), frames.normals[i], frames.binormals[i], frames.tangents[i], r, dr, t)
    rows++
  }
  const T1 = frames.tangents[tubular], N1 = frames.normals[tubular], B1 = frames.binormals[tubular]
  const c1 = curve.getPointAt(1)
  for (let k = 1; k <= capRows; k++) {
    const phi = (Math.PI / 2) * (1 - k / capRows)
    const r1 = radius(1)
    const c = c1.clone().addScaledVector(T1, Math.cos(phi) * r1)
    const r = Math.sin(phi) * r1
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2
      const dir = N1.clone().multiplyScalar(Math.cos(a) * ea).addScaledVector(B1, Math.sin(a) * eb)
      P.copy(c).addScaledVector(dir, Math.max(r, 1e-6))
      pos.push(P.x, P.y, P.z)
      const n = dir.clone().multiplyScalar(Math.sin(phi)).addScaledVector(T1, Math.cos(phi)).normalize()
      nrm.push(n.x, n.y, n.z)
      uv.push(j / radial, 1)
    }
    rows++
  }
  for (let i = 0; i < rows - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j
      const b = (i + 1) * (radial + 1) + j
      // wound so faces point out of the tube
      idx.push(a, a + 1, b, b, a + 1, b + 1)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex(idx)
  return g
}

/**
 * A bent pipe: straight runs between the given points, joined by tight corner
 * bends (quadratic arcs) of `radius` — one value, or one per corner.
 */
export function bentPath(points: THREE.Vector3[], radius: number | number[]): THREE.CurvePath<THREE.Vector3> {
  const path = new THREE.CurvePath<THREE.Vector3>()
  let start = points[0].clone()
  for (let i = 1; i < points.length - 1; i++) {
    const c = points[i]
    const r = Array.isArray(radius) ? radius[i - 1] : radius
    const a = c.clone().addScaledVector(c.clone().sub(points[i - 1]).normalize(), -r)
    const b = c.clone().addScaledVector(points[i + 1].clone().sub(c).normalize(), r)
    path.add(new THREE.LineCurve3(start, a))
    path.add(new THREE.QuadraticBezierCurve3(a, c.clone(), b))
    start = b
  }
  path.add(new THREE.LineCurve3(start, points[points.length - 1].clone()))
  return path
}

export const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
export const curve = (...pts: THREE.Vector3[]) => new THREE.CatmullRomCurve3(pts, false, 'centripetal')
