// Bake the static draw order once. The web app expands these indexed faces
// directly into Radiance storage buffers, without constructing a triangle tree.
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { gzipSync, gunzipSync } from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { buildSync } from 'esbuild'
import { MeshoptDecoder as dec } from 'meshoptimizer/decoder'
import { MeshoptEncoder as enc } from 'meshoptimizer/encoder'
import { Matrix3, Matrix4, Vector3, RingGeometry } from 'three'
import { cups } from '../src/cups.js'

const { materials, settings } = JSON.parse(readFileSync('src/master.json'))
const code = buildSync({
  stdin: {
    contents:
      "export {buildBVH} from './radiance/web/renderer/bvh';export {Mesh,matte} from './radiance/web/scenes/mesh'",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
}).outputFiles[0].contents
const { buildBVH, Mesh, matte } = await import(
  'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
)
await Promise.all([dec.ready, enc.ready])
const mesh = new Mesh()
const chunks = []
const axis = new Matrix4().makeRotationX(-Math.PI / 2).scale(new Vector3(0.001, 0.001, 0.001))
const raw = gunzipSync(readFileSync('work/linea.mesh'))
const head = 4 + raw.readUInt32LE()
const parts = JSON.parse(raw.toString('utf8', 4, head))
let at = head

function pixels(key) {
  const bytes = execFileSync(
    'dwebp',
    ['-quiet', 'work/bakes/' + key + '.webp', '-ppm', '-o', '-'],
    { maxBuffer: 40 * 1024 * 1024 },
  )
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(bytes.toString('ascii', 0, 64))
  if (!header) throw Error('Unexpected PPM header')
  return { width: +header[1], height: +header[2], rgb: bytes.subarray(header[0].length) }
}

// Reproduce the original subpixel scratch test in object space.
function coverage(key, pos, normals) {
  if (!key) return
  const { width, height, rgb } = pixels(key)
  const uv = new Float32Array(pos.length * 2)
  for (let i = 0; i < pos.length; i++) {
    const [x, y, z] = pos[i]
    const top = Math.abs(normals[i][2]) > 0.7
    uv[i * 2] = (top ? x : x + 0.8 * y) / 70.5
    uv[i * 2 + 1] = (top ? y : z) / 70.5
  }
  return (a, b, c, i) => {
    const u = (uv[a * 2] + uv[b * 2] + uv[c * 2]) / 3
    const v = 1 - (uv[a * 2 + 1] + uv[b * 2 + 1] + uv[c * 2 + 1]) / 3
    const x = Math.floor((u - Math.floor(u)) * width),
      y = Math.floor((v - Math.floor(v)) * height)
    return Math.imul(i + 1, 0x9e3779b9) >>> 24 < rgb[3 * (y * width + x) + 1]
  }
}

function add(pos, normals, ix, transform, surface, keep) {
  const normalMatrix = new Matrix3().getNormalMatrix(transform)
  const v = new Vector3()
  const p = pos.map((a) => v.fromArray(a).applyMatrix4(transform).toArray())
  const n = normals.map((a) => v.fromArray(a).applyNormalMatrix(normalMatrix).toArray())
  const group = chunks.push({ p, n, surface, indices: [] }) - 1
  for (let j = 0; j < ix.length; j += 3) {
    const a = ix[j],
      b = ix[j + 1],
      c = ix[j + 2]
    if (keep && !keep(a, b, c, j)) continue
    const before = mesh.triangles.length
    mesh.tri(p[a], p[b], p[c], surface, [n[a], n[b], n[c]])
    if (mesh.triangles.length !== before) {
      const face = mesh.triangles[before]
      face.group = group
      face.indices = [a, b, c]
    }
  }
}

for (const part of parts) {
  const { name, n, v, i, count, lo, scale, instances } = part
  const packed = new Uint8Array(12 * n),
    ix = new Uint32Array(count)
  dec.decodeVertexBuffer(packed, n, 12, raw.subarray(at, at + v))
  at += v
  dec.decodeIndexBuffer(new Uint8Array(ix.buffer), count, 4, raw.subarray(at, at + i))
  at += i
  if (name.startsWith('Dial cover')) continue
  const {
    color,
    roughness,
    metalness,
    emissiveIntensity,
    emission,
    ior,
    transmission,
    coverage: key,
  } = materials[name]
  const mat = matte(color, roughness, metalness)
  if (/AISI|splashback|plinth/.test(name)) {
    mat.pattern = 2
    mat.frequency = 14
  }
  if (/oak|walnut|ash • service/i.test(name)) mat.pattern = /oak/i.test(name) ? 100 : 101
  if (emissiveIntensity) mat.emission = emission.map((x) => x * emissiveIntensity)
  if (transmission > 0.95) mat.ior = ior
  const slot = mesh.material(mat)
  const xyz = new Uint16Array(packed.buffer),
    normal = new Int16Array(packed.buffer)
  const pos = Array.from({ length: n }, (_, i) =>
    [0, 1, 2].map((k) => Math.fround(lo[k] + xyz[6 * i + k] * scale[k])),
  )
  const norms = Array.from({ length: n }, (_, i) =>
    [0, 1, 2].map((k) => Math.fround(normal[6 * i + 3 + k] / 1023)),
  )
  const keep = coverage(key, pos, norms)
  if (instances)
    for (const matrix of instances)
      add(
        pos,
        norms,
        ix,
        new Matrix4().fromArray(Float32Array.from(matrix)).premultiply(axis),
        slot,
      )
  else add(pos, norms, ix, axis, slot, keep)
}
for (const [i, [x, y, z, r]] of cups.entries()) {
  const pool = new RingGeometry(0.001, r, 96, 32)
  const q = pool.attributes.position
  for (let j = 0; j < q.count; j++)
    q.setZ(j, 0.49 * Math.exp((Math.hypot(q.getX(j), q.getY(j)) - r) * 1.8))
  pool.computeVertexNormals()
  const read = (a) => Array.from({ length: a.count }, (_, j) => [a.getX(j), a.getY(j), a.getZ(j)])
  add(
    read(q),
    read(pool.attributes.normal),
    pool.index.array,
    new Matrix4().makeTranslation(x, y, z).premultiply(axis),
    mesh.material(matte([1, 1, 1], 0.32, 0, 102 + i)),
  )
}

console.time('Static BVH')
const { order, nodes } = buildBVH(mesh)
console.timeEnd('Static BVH')
// One byte per node. Zero denotes a branch, positive values count leaf faces.
const tree = Uint8Array.from({ length: nodes.length / 8 }, (_, i) => {
  const size = Math.max(0, -nodes[8 * i + 7])
  if (size > 255) throw Error('Oversized BVH leaf')
  return size
})
const groups = Uint16Array.from(order, (face) => {
  chunks[face.group].indices.push(...face.indices)
  return face.group
})
const buffers = [tree, new Uint8Array(groups.buffer)]
const layout = chunks.map(({ p, n, surface, indices }) => {
  if (!indices.length) return null
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity]
  const unique = new Set(indices)
  for (const j of unique)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], p[j][k])
      max[k] = Math.max(max[k], p[j][k])
    }
  const scale = max.map((v, k) => (v - min[k] || 1) / 65535)
  const vertices = new Uint16Array(unique.size * 6)
  const ids = new Uint32Array(p.length)
  let next = 0
  // Retain meshoptimizer vertex locality while discarding hidden faces.
  for (let j = 0; j < p.length; j++)
    if (unique.has(j)) {
      for (let k = 0; k < 3; k++) {
        vertices[next * 6 + k] = Math.round((p[j][k] - min[k]) / scale[k])
        vertices[next * 6 + 3 + k] = Math.round(n[j][k] * 1023)
      }
      ids[j] = next++
    }
  const idsOrdered = Uint32Array.from(indices, (j) => ids[j])
  const vb = enc.encodeVertexBufferLevel(new Uint8Array(vertices.buffer), next, 12, 3, 0)
  const ib = enc.encodeIndexSequence(new Uint8Array(idsOrdered.buffer), indices.length, 4)
  buffers.push(vb, ib)
  return { surface, min, scale, n: next, count: idsOrdered.length, v: vb.length, i: ib.length }
})
const meta = Buffer.from(
  JSON.stringify({
    version: 1,
    layout,
    nodes: tree.length,
    faces: order.length,
    surfaces: mesh.surfaces,
    lights: settings.lights.filter((l) => !l.mask),
  }),
)
const header = Buffer.alloc(4)
header.writeUInt32LE(meta.length)
const bytes = gzipSync(Buffer.concat([header, meta, ...buffers]), { level: 9 })
writeFileSync('public/linea.mesh', bytes)
console.log({ faces: order.length, nodes: tree.length, bytes: bytes.length })

const studio = pixels('studio')
const width = studio.width / 4,
  height = studio.height / 4
const lut = Float32Array.from({ length: 256 }, (_, i) => (2 ** (i / 15) - 1) / 1024)
const sky = Buffer.alloc(width * height * 3)
for (let y = 0; y < height; y++)
  for (let x = 0; x < width; x++)
    for (let c = 0; c < 3; c++) {
      let sum = 0
      for (let j = 0; j < 4; j++)
        for (let k = 0; k < 4; k++)
          sum += lut[studio.rgb[3 * ((4 * y + j) * studio.width + 4 * x + k) + c]]
      sky[3 * (y * width + x) + c] = Math.round(Math.log2(1 + sum * 64) * 15)
    }
writeFileSync(
  'work/bakes/sky.ppm',
  Buffer.concat([Buffer.from('P6\n' + width + ' ' + height + '\n255\n'), sky]),
)
execFileSync('cwebp', [
  '-quiet',
  '-lossless',
  '-m',
  '6',
  'work/bakes/sky.ppm',
  '-o',
  'public/pbr/studio.webp',
])
for (const name of ['oak', 'walnut'])
  copyFileSync('work/bakes/' + name + '.webp', 'public/pbr/' + name + '.webp')
