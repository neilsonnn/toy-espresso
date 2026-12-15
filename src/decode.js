import { MeshoptDecoder } from 'meshoptimizer/decoder'

// Restore the offline spatial ordering straight into the two GPU storage
// layouts. Only the animated pour needs a runtime BVH builder.
export async function decodeScene(raw) {
  await MeshoptDecoder.ready
  const view = new DataView(raw)
  let at = 4 + view.getUint32(0, true)
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 4, at - 4)))
  if (meta.version !== 1) throw Error('Incompatible espresso scene')
  const take = (size) => {
    const bytes = new Uint8Array(raw, at, size)
    at += size
    return bytes
  }
  const topology = take(meta.nodes)
  const parts = new Uint16Array(take(meta.faces * 2).slice().buffer)
  const groups = meta.layout.map((part) => {
    if (!part) return null
    const { n, count, min, scale, v, i, surface } = part
    const bytes = new Uint8Array(n * 12)
    const indices = new Uint32Array(count)
    MeshoptDecoder.decodeVertexBuffer(bytes, n, 12, take(v))
    MeshoptDecoder.decodeIndexSequence(new Uint8Array(indices.buffer), count, 4, take(i))
    const coords = new Uint16Array(bytes.buffer)
    const normals = new Int16Array(bytes.buffer)
    const p = new Float32Array(n * 6)
    for (let j = 0; j < p.length; j += 6) {
      const inv =
        1 / Math.sqrt(normals[j + 3] ** 2 + normals[j + 4] ** 2 + normals[j + 5] ** 2 || 1)
      for (let k = 0; k < 3; k++) {
        p[j + k] = min[k] + scale[k] * coords[j + k]
        p[j + 3 + k] = normals[j + 3 + k] * inv
      }
    }
    return { p, indices, surface, next: 0 }
  })
  const triangles = new Float32Array(meta.faces * 24)
  const nodes = new Float32Array(meta.nodes * 8)
  let face = 0,
    node = 0
  function fill() {
    const size = topology[node]
    const base = node++ * 8
    if (size === 0) {
      const first = fill(),
        second = fill()
      for (let k = 0; k < 3; k++) {
        nodes[base + k] = Math.min(nodes[first + k], nodes[second + k])
        nodes[base + 4 + k] = Math.max(nodes[first + 4 + k], nodes[second + 4 + k])
      }
      nodes[base + 7] = node
    } else {
      nodes[base + 3] = face
      nodes[base + 7] = -size
      for (let j = 0; j < size; j++, face++) {
        const group = groups[parts[face]]
        const { p, indices } = group
        const a = 6 * indices[group.next++],
          b = 6 * indices[group.next++],
          c = 6 * indices[group.next++]
        const out = 24 * face
        triangles[out + 3] = group.surface
        triangles[out + 7] = -1
        for (let k = 0; k < 3; k++) {
          const x = p[a + k],
            y = p[b + k],
            z = p[c + k]
          triangles[out + k] = x
          triangles[out + 4 + k] = y - x
          triangles[out + 8 + k] = z - x
          triangles[out + 12 + k] = p[a + 3 + k]
          triangles[out + 16 + k] = p[b + 3 + k]
          triangles[out + 20 + k] = p[c + 3 + k]
          nodes[base + k] = Math.min(j ? nodes[base + k] : Infinity, Math.min(x, y, z) - 0.00001)
          nodes[base + 4 + k] = Math.max(
            j ? nodes[base + 4 + k] : -Infinity,
            Math.max(x, y, z) + 0.00001,
          )
        }
      }
    }
    return base
  }
  fill()
  if (
    at !== raw.byteLength ||
    node !== meta.nodes ||
    face !== meta.faces ||
    groups.some((group) => group && group.next !== group.indices.length)
  )
    throw Error('Corrupt espresso scene')
  return { nodes, triangles, surfaces: meta.surfaces, lights: meta.lights }
}
