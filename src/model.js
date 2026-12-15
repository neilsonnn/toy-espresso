import * as T from 'three/webgpu'
import { MeshoptDecoder } from 'meshoptimizer/decoder'

// Surface classes in finish.wgsl. The coefficients in the file are linear.
function parameters(name, [r, g, b, metal, rough]) {
  let kind = 0
  if (/oak|walnut|ash • service|grain • wood/i.test(name)) kind = 1
  if (/AISI/.test(name)) kind = 2
  if (/splashback/.test(name)) kind = 3
  if (/plinth/.test(name)) kind = 4
  if (/Porcelain|ivory paper|Earthenware/.test(name)) kind = 5
  if (/PET|Blue rinse/.test(name)) [r, g, b, metal, rough] = [0.045, 0.062, 0.072, 0.65, 0.12]
  if (/Firenze|L28/.test(name)) {
    kind = 6
    r = 0.68
    g = 0.007
    b = 0.003
  }
  if (/Horse/.test(name)) [r, g, b] = [0.47, 0.38, 0.31]
  if (/Scale • amber/.test(name)) {
    kind = 6
    r = 0.29
    g = 0.055
    b = 0.002
  }
  if (/Pressed phenolic/.test(name)) {
    kind = 7
    rough = 0.28
  }
  if (/espresso residue|Caffè/.test(name)) kind = 8
  if (/Fired glaze/.test(name)) [r, g, b] = [0.012, 0.011, 0.017]
  return [
    [r, g, b, metal],
    [rough, kind],
  ]
}

export async function loadModel() {
  const response = await fetch('./linea.mesh')
  if (!response.ok) throw Error('Unable to load machine geometry')
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'))
  const [raw] = await Promise.all([new Response(stream).arrayBuffer(), MeshoptDecoder.ready])
  const length = new DataView(raw).getUint32(0, true)
  const parts = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 4, length)))
  const tiles = parts.find((p) => p.instances)
  const nv = parts.reduce((sum, p) => sum + p.n, 0)
  const pos = new Float32Array(nv * 3),
    norm = new Float32Array(nv * 3)
  const albedo = new Float32Array(nv * 4),
    finish = new Float32Array(nv * 2)
  const index = new Uint32Array(parts.reduce((sum, p) => sum + p.count, 0))
  let start = 4 + length,
    base = 0,
    offset = 0
  const tileIndex = []
  for (const { name, n, v, i, count, lo, scale, mat, instances } of parts) {
    const packed = new Uint8Array(12 * n)
    MeshoptDecoder.decodeVertexBuffer(packed, n, 12, new Uint8Array(raw, start, v))
    start += v
    MeshoptDecoder.decodeIndexBuffer(
      new Uint8Array(index.buffer, offset * 4, count * 4),
      count,
      4,
      new Uint8Array(raw, start, i),
    )
    start += i
    const xyz = new Uint16Array(packed.buffer),
      dir = new Int16Array(packed.buffer)
    const [color, params] = parameters(name, mat)
    for (let j = 0; j < n; j++) {
      for (let k = 0; k < 3; k++) {
        pos[3 * (base + j) + k] = xyz[j * 6 + k] * scale[k] + lo[k]
        norm[3 * (base + j) + k] = dir[j * 6 + 3 + k] / 1023
      }
      albedo.set(color, (base + j) * 4)
      finish.set(params, (base + j) * 2)
    }
    for (let j = offset; j < offset + count; j++) index[j] += base
    if (instances) tileIndex.push(...index.subarray(offset, offset + count))
    else offset += count
    base += n
  }
  const geometry = new T.BufferGeometry()
  for (const [key, array, stride] of [
    ['position', pos, 3],
    ['normal', norm, 3],
    ['surface', albedo, 4],
    ['finish', finish, 2],
  ]) {
    geometry.setAttribute(key, new T.BufferAttribute(array, stride))
  }
  geometry.setIndex(new T.BufferAttribute(index.slice(0, offset), 1))
  // The ceramic wall uses one copy of the bevels and all original transforms.
  const tileGeometry = new T.BufferGeometry()
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    tileGeometry.setAttribute(name, attribute)
  }
  tileGeometry.setIndex(tileIndex)
  return (material) => {
    const wall = new T.InstancedMesh(tileGeometry, material, tiles.instances.length)
    tiles.instances.forEach((matrix, i) => wall.setMatrixAt(i, new T.Matrix4().fromArray(matrix)))
    return [new T.Mesh(geometry, material), wall]
  }
}

// Closed-form falling jets with a narrow neck and a rotating impact depression.
// Both use the same periodic phase as the exported camera.
export function extraction(material) {
  const root = new T.Group()
  const actions = []
  function mesh(geo, kind, color) {
    const n = geo.attributes.position.count
    const alb = new Float32Array(n * 4),
      params = new Float32Array(n * 2)
    for (let i = 0; i < n; i++) {
      alb.set([...color, 0], i * 4)
      params.set([0.19, kind], i * 2)
    }
    geo.setAttribute('surface', new T.BufferAttribute(alb, 4))
    geo.setAttribute('finish', new T.BufferAttribute(params, 2))
    root.add(new T.Mesh(geo, material))
    return geo.attributes.position
  }
  for (const [x, y, z, r, ox, hx, hy, s] of [
    [-46.8, -17.1, -82.35, 37.984, -27.007, -27.778, -14.366, -1],
    [24, -28, -94.35, 27.144, 16.993, 16.478, -14.225, 1],
  ]) {
    const jet = new T.CylinderGeometry(1, 1, 1, 14, 42, true).rotateX(Math.PI / 2)
    const p = mesh(jet, 9, [0.29, 0.079, 0.012])
    const pool = new T.RingGeometry(0.001, r, 100, 36).translate(x, y, z)
    const q = mesh(pool, 10, [0.58, 0.24, 0.061])
    actions.push((t) => {
      const a = t + s
      const dx = 0.32 * Math.sin(a * 6) + 0.12 * Math.cos(a * 11)
      const dy = 0.13 * Math.cos(a * 7)
      for (let j = 0; j <= 42; j++) {
        const u = j / 42,
          wave = a * 10 - u * 6
        const rad =
          (0.71 + 1.17 * Math.exp(-22 * u) + 0.4 * Math.exp(-17 * (1 - u))) *
          (1 + 0.058 * Math.sin(wave))
        const cx = ox + (hx - ox + dx) * u + 0.12 * u * Math.cos(wave)
        const cy = -14.14 + (hy + 14.14 + dy) * u
        for (let k = 0; k <= 14; k++) {
          const angle = (2 * Math.PI * k) / 14
          p.setXYZ(
            j * 15 + k,
            cx + Math.sin(angle) * rad,
            cy - Math.cos(angle) * rad,
            -64 + u * (z + 63),
          )
        }
      }
      for (let j = 0; j < q.count; j++) {
        const X = q.getX(j),
          Y = q.getY(j)
        const d = Math.hypot(X - hx - dx, Y - hy - dy)
        q.setZ(
          j,
          z +
            Math.exp(-d * 0.153) * (0.41 * Math.sin(d * 1.75 - a * 12) - 1.5 * Math.exp(-d * d * 0.7)) +
            0.48 * Math.exp((Math.hypot(X - x, Y - y) - r) * 1.8),
        )
      }
      p.needsUpdate = q.needsUpdate = true
      jet.computeVertexNormals()
      pool.computeVertexNormals()
    })
  }
  return {
    root,
    update(t) {
      for (const fn of actions) fn(t)
    },
  }
}
