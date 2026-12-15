// Offline packer. One indexed mesh per surface and light receiver group.
import { MeshoptEncoder as enc } from 'meshoptimizer/encoder'
import { MeshoptSimplifier as opt } from 'meshoptimizer/simplifier'
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

await Promise.all([enc.ready, opt.ready])
const input = readFileSync('work/mesh.bin')
const data = JSON.parse(readFileSync('work/mesh.json'))
const buffers = []
let offset = input.byteOffset
let vertices = 0,
  triangles = 0
for (const [name, count, size, , instances, mask] of data) {
  const mesh = new Float32Array(input.buffer, offset, count * 6)
  offset += mesh.byteLength
  const source = new Uint32Array(input.buffer, offset, size)
  offset += source.byteLength
  const normals = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) normals.set(mesh.subarray(6 * i + 3, 6 * i + 6), 3 * i)
  const small = /ink|graduation|print|vermilion|Horse|spout|Portafilter|silkscreen|Porcelain/.test(name)
  const back = /bottle|cherry|valve|wall|warm edge|spun satin|Pump|PET|cobalt|glaze • bottle/.test(name)
  const error = small ? 0.058 : back ? 0.34 : 0.14
  const wear = /Hairline|Fine scoring|Broken polish|Shallow scuff|Chromium • rolled bead/.test(name)
  const [ix] = wear
    ? [source]
    : opt.simplifyWithAttributes(
        source,
        mesh,
        6,
        normals,
        3,
        [0.113, 0.113, 0.113],
        null,
        3 * Math.floor(size * 0.033),
        error,
        ['ErrorAbsolute', 'Permissive', 'PreserveFolds'],
      )
  if (!ix.length) continue
  const [remap, n] = enc.reorderMesh(ix, true, true)
  const lo = [Infinity, Infinity, Infinity],
    hi = lo.map((v) => -v)
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], mesh[i * 6 + k])
      hi[k] = Math.max(hi[k], mesh[i * 6 + k])
    }
  }
  const scale = hi.map((h, k) => (h - lo[k] || 1) / 65535)
  const out = new Uint16Array(n * 6)
  for (let i = 0; i < count; i++) {
    const j = remap[i]
    if (j >= n) continue
    for (let k = 0; k < 3; k++) {
      out[j * 6 + k] = Math.round((mesh[6 * i + k] - lo[k]) / scale[k])
      out[j * 6 + k + 3] = Math.round(mesh[6 * i + 3 + k] * 1023)
    }
  }
  const vbuf = enc.encodeVertexBufferLevel(new Uint8Array(out.buffer), n, 12, 3, 0)
  const ibuf = enc.encodeIndexBuffer(
    new Uint8Array(ix.buffer, ix.byteOffset, ix.byteLength),
    ix.length,
    4,
  )
  vertices += n
  triangles += ix.length / 3
  buffers.push({
    info: {
      name,
      mask,
      instances: instances || undefined,
      lo,
      scale,
      n,
      count: ix.length,
      v: vbuf.length,
      i: ibuf.length,
    },
    vbuf,
    ibuf,
  })
}
const meta = Buffer.from(JSON.stringify(buffers.map((b) => b.info)))
const header = Buffer.alloc(4)
header.writeUInt32LE(meta.length)
const raw = Buffer.concat([header, meta, ...buffers.flatMap((b) => [b.vbuf, b.ibuf])])
const compressed = gzipSync(raw, { level: 9 })
writeFileSync('public/linea.mesh', compressed)
console.log({ vertices, triangles, parts: buffers.length, totalBytes: compressed.length })
