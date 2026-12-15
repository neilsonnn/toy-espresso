import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { MeshoptDecoder } from 'meshoptimizer/decoder'

import { extraction, ggxAxes } from '../src/model.js'

test('packed mesh contains valid indices, original surfaces and instanced tiles', async () => {
  await MeshoptDecoder.ready
  const data = gunzipSync(readFileSync('public/linea.mesh'))
  let offset = 4 + data.readUInt32LE(0)
  const meta = JSON.parse(data.toString('utf8', 4, offset))
  for (const name of ['Portafilter', 'Firenze', 'Horse', 'Inox • splashback', 'Pressure graduation']) {
    assert.ok(meta.some((m) => m.name.startsWith(name)))
  }
  assert.equal(meta.find((m) => m.instances).instances.length, 220)
  for (const { n, count, v, i } of meta) {
    const vertices = new Uint8Array(n * 12)
    MeshoptDecoder.decodeVertexBuffer(vertices, n, 12, data.subarray(offset, offset + v))
    offset += v
    const tris = new Uint32Array(count)
    MeshoptDecoder.decodeIndexBuffer(
      new Uint8Array(tris.buffer),
      count,
      4,
      data.subarray(offset, offset + i),
    )
    offset += i
    assert.ok(tris.every((idx) => idx < n))
    assert.equal(tris.length % 3, 0)
  }
  assert.equal(offset, data.length)
})

test('the opening requires one small poster and a compressed machine', () => {
  for (const name of [
    'wide',
    'portrait',
    'phone',
    'radiance-wide',
    'radiance-portrait',
    'radiance-phone',
  ]) {
    const bytes = readFileSync('public/' + name + '.webp')
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP')
    assert.ok(bytes.length < 60000)
  }
  assert.ok(statSync('public/linea.mesh').size < 3200000)
})

test('the handheld camera stays continuous through the loop seam', () => {
  const path = JSON.parse(readFileSync('src/orbit.json'))
  assert.equal(path.length, 80)
  for (let i = 0; i < path.length; i++) {
    const a = path[i],
      b = path[(i + 1) % path.length]
    assert.ok(Math.hypot(...a.slice(0, 3).map((x, j) => x - b[j])) < 15)
    assert.ok(Math.abs(Math.hypot(...a.slice(3, 7)) - 1) < 1e-5)
    assert.ok(Math.abs(a.slice(3, 7).reduce((dot, x, j) => dot + x * b[3 + j], 0)) > 0.999)
  }
})

test('both jets and both crema surfaces move and meet at the loop seam', () => {
  const pour = extraction()
  const coords = (t) => {
    pour.update(t)
    pour.root.updateMatrixWorld(true)
    return pour.root.children.map((m) => m.matrixWorld.toArray())
  }
  const start = coords(0),
    mid = coords(1.1),
    end = coords(Math.PI * 2)
  assert.equal(start.length, 4)
  for (const [i, mesh] of start.entries()) {
    assert.ok(mesh.some((v, k) => Math.abs(v - mid[i][k]) > 0.0001))
    assert.ok(mesh.every((v, k) => Math.abs(v - end[i][k]) < 1e-5))
  }
})

test('the calibrated light rig and finish maps match the shipped model', () => {
  const { settings: s, materials } = JSON.parse(readFileSync('src/master.json'))
  assert.deepEqual([s.samples, s.max_bounces, s.exposure, s.lights.length], [64, 8, -1.328, 116])
  assert.equal(new Set(s.lights.filter((l) => l.linked).map((l) => l.mask)).size, 30)
  const data = gunzipSync(readFileSync('public/linea.mesh'))
  const meta = JSON.parse(data.toString('utf8', 4, 4 + data.readUInt32LE(0)))
  assert.ok(meta.every((p) => materials[p.name] && Number.isInteger(p.mask)))
  assert.ok(meta.some((p) => p.name.startsWith('Hairline') && materials[p.name].coverage))
  for (const m of Object.values(materials)) {
    for (const name of [m.orm, m.albedo, m.coverage, m.normal].filter(Boolean))
      assert.ok(statSync('public/pbr/' + name + '.webp').size > 0)
    if (m.anisotropy > 0) {
      const { roughnessScale, anisotropy } = ggxAxes(m.roughness, m.anisotropy)
      const b = (m.roughness * roughnessScale) ** 2,
        t = b + (1 - b) * anisotropy ** 2
      assert.ok(Math.abs(b * t - m.roughness ** 4) < 1e-6)
    }
  }
})
