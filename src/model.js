import master from './master.json' with { type: 'json' }
import * as T from 'three/webgpu'
import { MeshoptDecoder } from 'meshoptimizer/decoder'

// Retain each Blender material as its own surface, with UVs in the same
// object-space basis as the Cycles bakes. Coordinates in the file are mm.
export const woodProjections = {
  oak: { layer: 0, axis: 2, center: [-126, -321], span: [150, 57] },
  walnut: { layer: 1, axis: 1, center: [0, 0], span: [960, 144] },
}
const panels = {
  front: [121, 95.6, 663, 119],
  splash: [121, -65, 610, 199],
  kick: [121, -205.95, 659, 63.1],
}

export async function maps() {
  const loader = new T.TextureLoader()
  const keys = [
    'oak',
    'walnut',
    'front-normal',
    'front-orm',
    'splash-normal',
    'splash-orm',
    'kick-normal',
    'kick-orm',
  ]
  for (const p of Object.values(master.materials)) {
    for (const key of [p.orm, p.albedo, p.normal, p.coverage]) if (key) keys.push(key)
  }
  const tex = Object.fromEntries(
    await Promise.all(
      keys.map(async (key) => {
        const map = await loader.loadAsync('./pbr/' + key + '.webp')
        map.name = key
        map.wrapS = map.wrapT = T.RepeatWrapping
        if (['oak', 'walnut'].includes(key) || key.endsWith('c')) map.colorSpace = T.SRGBColorSpace
        return [key, map]
      }),
    ),
  )
  return tex
}

export async function environment() {
  const img = await createImageBitmap(await (await fetch('./pbr/studio.webp')).blob(), {
    colorSpaceConversion: 'none',
  })
  const w = img.width,
    h = img.height
  const ctx = new OffscreenCanvas(w, h).getContext('2d')
  ctx.drawImage(img, 0, 0)
  img.close()
  const pixels = ctx.getImageData(0, 0, w, h).data
  const data = new Uint16Array(w * h * 4)
  const lut = Uint16Array.from({ length: 256 }, (_, i) =>
    T.DataUtils.toHalfFloat((2 ** (i / 15) - 1) / 1024),
  )
  // Equirectangular radiance in linear half float, row zero at the south pole.
  for (let y = 0; y < h; y++) {
    let j = (h - 1 - y) * w * 4
    for (let i = y * w * 4; i < (y + 1) * w * 4; i += 4, j += 4) {
      data[j] = lut[pixels[i]]
      data[j + 1] = lut[pixels[i + 1]]
      data[j + 2] = lut[pixels[i + 2]]
      data[j + 3] = 0x3c00
    }
  }
  const map = new T.DataTexture(data, w, h, T.RGBAFormat, T.HalfFloatType)
  map.mapping = T.EquirectangularReflectionMapping
  map.colorSpace = T.LinearSRGBColorSpace
  map.magFilter = map.minFilter = T.LinearFilter
  map.needsUpdate = true
  return map
}

// Cycles changes both axes of the GGX lobe. KHR_materials_anisotropy
// widens just one. Match alphaT and alphaB at the measured mean roughness.
export function ggxAxes(r, anisotropy) {
  const aspect = Math.sqrt(1 - 0.9 * anisotropy)
  const alphaB = r * r * aspect
  const alphaT = (r * r) / aspect
  return {
    roughnessScale: Math.sqrt(aspect),
    anisotropy: Math.sqrt(T.MathUtils.clamp((alphaT - alphaB) / (1 - alphaB), 0, 1)),
  }
}
function physical(name, tex) {
  const profile = master.materials[name]
  if (!profile) throw Error('Missing Blender profile for ' + name)
  const { color, emission, albedo, orm, normal, scale, coverage, ...values } = profile
  const mat = new T.MeshPhysicalMaterial({
    ...values,
    name,
    color: new T.Color(...color),
    emissive: new T.Color(...emission),
    side: T.DoubleSide,
  })
  const sheet = /AISI/.test(name)
    ? 'front'
    : /splashback/.test(name)
      ? 'splash'
      : /plinth/.test(name)
        ? 'kick'
        : null
  if (sheet) {
    mat.normalMap = tex[sheet + '-normal']
    mat.normalScale.setScalar(0.5 / 3.8)
    mat.roughnessMap = mat.metalnessMap = tex[sheet + '-orm']
    mat.roughness = 1 / 2.65
    mat.metalness = 1
    mat.userData.panel = sheet
  } else {
    if (normal) {
      mat.normalMap = tex[normal]
      mat.normalScale.setScalar(scale)
    }
    if (orm) {
      mat.roughnessMap = mat.metalnessMap = tex[orm]
      mat.metalness = mat.roughness = 1
    }
    if (albedo) {
      mat.map = tex[albedo]
      mat.color.setScalar(1)
    }
  }
  if (/oak|walnut|ash • service/i.test(name)) {
    const oak = /oak/i.test(name)
    mat.map = tex[oak ? 'oak' : 'walnut']
    mat.color.setScalar(1)
    mat.userData.wood = oak ? 'oak' : 'walnut'
  }
  if (coverage) {
    mat.transparent = true
    mat.alphaMap = tex[coverage]
  }
  if (profile.anisotropy > 0) {
    const axes = ggxAxes(profile.roughness, profile.anisotropy)
    mat.roughness *= axes.roughnessScale
    mat.anisotropy = axes.anisotropy
  }
  // This surface uses a Fresnel mix with a transparent BSDF instead of the
  // otherwise unconnected Principled node in controls.py.
  if (/Dial cover/.test(name)) {
    mat.ior = 1.49
    mat.roughness = 0.058
    mat.transmission = 1
    mat.thickness = 0
  }
  mat.userData.scale = mat.normalScale.x
  return mat
}

function project(geo, mat) {
  const p = geo.attributes.position,
    n = geo.attributes.normal
  const uv = new T.BufferAttribute(new Float32Array(p.count * 2), 2)
  const panel = panels[mat.userData.panel]
  const wood = woodProjections[mat.userData.wood]
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      y = p.getY(i),
      z = p.getZ(i)
    if (panel) uv.setXY(i, 0.5 + (x - panel[0]) / panel[2], 0.5 + (z - panel[1]) / panel[3])
    else if (wood)
      uv.setXY(
        i,
        0.5 + (x - wood.center[0]) / wood.span[0],
        0.5 + ((wood.axis === 2 ? z : y) - wood.center[1]) / wood.span[1],
      )
    else if (Math.abs(n.getZ(i)) > 0.7) uv.setXY(i, x / 70.5, y / 70.5)
    else uv.setXY(i, (x + y * 0.8) / 70.5, z / 70.5)
  }
  geo.setAttribute('uv', uv)
}

export async function loadModel(textures) {
  const response = await fetch('./linea.mesh')
  if (!response.ok) throw Error('Cannot load the machine geometry')
  const [raw, , tex] = await Promise.all([
    new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(),
    MeshoptDecoder.ready,
    textures,
  ])
  const length = new DataView(raw).getUint32(0, true)
  const parts = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 4, length)))
  let at = 4 + length
  const root = new T.Group()
  for (const { name, n, v, i, count, lo, scale, instances, mask } of parts) {
    const packed = new Uint8Array(12 * n)
    MeshoptDecoder.decodeVertexBuffer(packed, n, 12, new Uint8Array(raw, at, v))
    at += v
    const index = new Uint32Array(count)
    MeshoptDecoder.decodeIndexBuffer(new Uint8Array(index.buffer), count, 4, new Uint8Array(raw, at, i))
    at += i
    const xyz = new Uint16Array(packed.buffer),
      dir = new Int16Array(packed.buffer)
    const pos = new Float32Array(n * 3),
      norm = new Float32Array(n * 3)
    for (let j = 0; j < n; j++)
      for (let k = 0; k < 3; k++) {
        pos[3 * j + k] = xyz[j * 6 + k] * scale[k] + lo[k]
        norm[3 * j + k] = dir[j * 6 + 3 + k] / 1023
      }
    const geo = new T.BufferGeometry()
    geo.setIndex(new T.BufferAttribute(index, 1))
    geo.setAttribute('position', new T.BufferAttribute(pos, 3))
    geo.setAttribute('normal', new T.BufferAttribute(norm, 3))
    const material = physical(name, tex)
    project(geo, material)
    const mesh = instances
      ? new T.InstancedMesh(geo, material, instances.length)
      : new T.Mesh(geo, material)
    if (instances) instances.forEach((m, i) => mesh.setMatrixAt(i, new T.Matrix4().fromArray(m)))
    mesh.name = name
    mesh.userData.receiver = mask
    if (/Dial cover|Blow moulded PET|Blue rinse/.test(name)) mesh.visibleToShadowRays = false
    root.add(mesh)
  }
  return root
}

function crema() {
  const n = 512,
    data = new Uint8Array(n * n * 4)
  let state = 37245
  const rand = () => ((state = (Math.imul(1664525, state) + 1013904223) | 0) >>> 0) / 4294967296
  const grid = Float32Array.from({ length: 65536 }, rand)
  function noise(x, y) {
    const u = Math.floor(x),
      v = Math.floor(y),
      a = x - u,
      b = y - v
    const g = (i, j) => grid[(i & 255) + ((j & 255) << 8)]
    return (
      (1 - a) * ((1 - b) * g(u, v) + b * g(u, v + 1)) + a * ((1 - b) * g(u + 1, v) + b * g(u + 1, v + 1))
    )
  }
  for (let i = 0; i < n * n; i++) {
    const x = (i % n) / n - 0.5,
      y = Math.floor(i / n) / n - 0.5,
      d = Math.hypot(x, y)
    const a = 2.8 * Math.exp(-3 * d) + 0.18 * noise(x * 12, y * 12)
    const u = x * Math.cos(a) + y * Math.sin(a),
      v = y * Math.cos(a) - x * Math.sin(a)
    let s = 0.52 * noise(u * 19, v * 13) + 0.3 * noise(u * 58, v * 53) + 0.18 * rand()
    if (d > 0.47 || rand() > 0.993) s *= rand() * 0.86
    data.set([26 + s * 129, 3 + s * s * 112, 1 + s * s * 25, 255], i * 4)
  }
  const tex = new T.DataTexture(data, n, n)
  tex.magFilter = T.LinearFilter
  tex.needsUpdate = true
  return tex
}

// A shallow, slightly uneven capillary wave. Its edges sit below the crema,
// so a crest can emerge and subside without a visible cut at the loop seam.
function waveGeometry() {
  const wave = new T.RingGeometry(0.82, 1.18, 32, 6)
  const p = wave.attributes.position
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      y = p.getY(i)
    const a = Math.atan2(y, x)
    const warp = 1 + 0.045 * Math.sin(3 * a) + 0.022 * Math.cos(5 * a)
    const height = Math.cos(((Math.hypot(x, y) - 1) * Math.PI) / 0.36) ** 2
    p.setXYZ(i, x * warp, y * warp, height * (0.83 + 0.17 * Math.sin(4 * a)))
  }
  wave.computeVertexNormals()
  return wave
}

// Animate transforms only. The two tracers can reuse all the static geometry.
// Distances are in the same millimetres as the spout and the two cup interiors.
export function extraction() {
  const root = new T.Group()
  const actions = []
  const dynamic = new Set()
  const liquid = (name, color, roughness) =>
    new T.MeshPhysicalMaterial({
      name,
      color: new T.Color(...color),
      roughness,
      ior: 1.34,
      side: T.DoubleSide,
    })
  const coffee = liquid('Espresso ribbons', [0.225, 0.049, 0.006], 0.13)
  const caramel = liquid('Caramel streaks', [0.33, 0.088, 0.012], 0.15)
  const eddy = liquid('Espresso impact', [0.105, 0.024, 0.004], 0.19)
  const froth = liquid('Crema waves', [0.43, 0.142, 0.026], 0.28)
  const foam = new T.MeshPhysicalMaterial({
    name: 'Crema',
    map: crema(),
    roughness: 0.32,
    clearcoat: 0.24,
    clearcoatRoughness: 0.21,
    side: T.DoubleSide,
  })
  const bead = new T.SphereGeometry(1, 12, 8)
  const bubble = new T.SphereGeometry(1, 7, 5)
  const wave = waveGeometry()
  const receiver = master.settings.lights.find((l) => l.name.startsWith('Inner lip'))?.mask ?? 0
  function moving(geometry, material) {
    const mesh = new T.Mesh(geometry, material)
    mesh.userData.receiver = receiver
    root.add(mesh)
    dynamic.add(mesh)
    return mesh
  }

  for (const [x, y, z, r, ox, hx, hy, side] of [
    [-46.8, -17.1, -82.35, 37.984, -27.007, -27.778, -14.366, -1],
    [24, -28, -94.35, 27.144, 16.993, 16.478, -14.225, 1],
  ]) {
    const pool = new T.RingGeometry(0.001, r, 96, 32)
    const q = pool.attributes.position
    for (let i = 0; i < q.count; i++) {
      const distance = Math.hypot(q.getX(i), q.getY(i))
      q.setZ(i, 0.49 * Math.exp((distance - r) * 1.8))
    }
    pool.computeVertexNormals()
    const cup = new T.Mesh(pool, foam)
    cup.position.set(x, y, z)
    root.add(cup)

    const top = -64,
      oy = -14.14,
      fall = z - top
    const jet = new T.CylinderGeometry(1, 1, 1, 16, 18, true).rotateX(Math.PI / 2)
    const p = jet.attributes.position
    for (let j = 0; j <= 18; j++) {
      const u = j / 18
      const rad = 0.76 - 0.19 * u + 1.05 * Math.exp(-20 * u) + 0.66 * Math.exp(-18 * (1 - u))
      for (let k = 0; k <= 16; k++) {
        const angle = (Math.PI * k) / 8
        p.setXYZ(j * 17 + k, rad * Math.sin(angle), -rad * Math.cos(angle), (fall - 1) * u)
      }
    }
    jet.computeVertexNormals()
    const stream = moving(jet, coffee)
    stream.matrixAutoUpdate = false
    const pulse = moving(bead, caramel)
    const impact = moving(bead, eddy)
    const waves = [moving(wave, froth), moving(wave, froth)]
    const bubbles = Array.from({ length: 6 }, () => moving(bubble, froth))
    actions.push((t) => {
      const a = t + side
      const width = 1 + 0.106 * Math.sin(7 * a) + 0.056 * Math.cos(13 * a)
      const dx = hx - ox + 0.73 * Math.sin(5 * a) + 0.27 * Math.cos(11 * a)
      const dy = hy - oy + 0.44 * Math.cos(6 * a)
      // Shear around the fixed spout. The lower end stays inside the pool.
      stream.matrix.set(width, 0, dx / fall, ox, 0, width, dy / fall, oy, 0, 0, 1, top, 0, 0, 0, 1)
      stream.matrixWorldNeedsUpdate = true

      // A thicker, lighter thread accelerates down each jet. At the wrap
      // it is entirely hidden inside the stream, as are the wave endpoints.
      const phase = ((t * (8 + side)) / (2 * Math.PI) + (side > 0 ? 0.34 : 0.72)) % 1
      const u = phase * (0.48 + 0.52 * phase)
      const swell = Math.sin(Math.PI * phase)
      const w = width * (0.32 + 0.68 * swell)
      pulse.position.set(ox + dx * u, oy + dy * u, top + fall * u)
      pulse.scale.set(w, w, 0.22 + 4.6 * swell)
      pulse.rotation.set(-dy / fall, dx / fall, 0)
      const px = ox + dx,
        py = oy + dy
      impact.position.set(px, py, z - 0.18)
      impact.scale.set(2.06 * width, 1.84 * width, 0.46)
      for (const [i, ring] of waves.entries()) {
        const age = (phase + 0.5 * i) % 1
        const radius = 1.25 + 7.1 * age
        ring.position.set(px, py, z - 0.055)
        ring.rotation.z = a + 1.7 * i
        ring.scale.set(radius, radius * 0.93, 0.025 + 0.35 * Math.sin(Math.PI * age) * (1 - age))
      }
      for (const [i, speck] of bubbles.entries()) {
        const angle = a * side + 2.4 * i
        const radius = 2.1 + 0.76 * i + 0.54 * Math.sin(3 * a + i)
        const size = 0.18 + 0.23 * (0.5 + 0.5 * Math.sin(i * 7 + 4 * a))
        speck.position.set(px + radius * Math.cos(angle), py + radius * Math.sin(angle), z)
        speck.scale.set(size, size, size * 0.61)
      }
    })
  }
  return {
    root,
    dynamic,
    update(t) {
      for (const fn of actions) fn(t)
    },
  }
}
