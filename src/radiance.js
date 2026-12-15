import { Matrix3, Vector3, PerspectiveCamera, Quaternion } from 'three'
import { woodProjections, crema, extraction } from './model.js'
import { cups } from './cups.js'

async function image(name) {
  const res = await fetch('./pbr/' + name + '.webp')
  if (!res.ok) throw Error('Could not load ' + name)
  const bitmap = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none' })
  const { width, height } = bitmap
  const ctx = new OffscreenCanvas(width, height).getContext('2d')
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close()
  return ctx.getImageData(0, 0, width, height)
}

async function packedScene() {
  const worker = new Worker(new URL('./scene-worker.js', import.meta.url), { type: 'module' })
  try {
    const result = new Promise((resolve, reject) => {
      worker.onerror = (e) => reject(Error(e.message))
      worker.onmessage = ({ data }) => (data.error ? reject(Error(data.error)) : resolve(data))
    })
    const send = async () => {
      const response = await fetch('./linea.mesh')
      if (!response.ok) throw Error('Could not load espresso geometry')
      const raw = await new Response(
        response.body.pipeThrough(new DecompressionStream('gzip')),
      ).arrayBuffer()
      worker.postMessage(raw, [raw])
    }
    return (await Promise.all([result, send()]))[0]
  } finally {
    worker.terminate()
  }
}

function triangles(mesh, o, slot, matrix) {
  const geo = o.geometry
  const normalMatrix = new Matrix3().getNormalMatrix(matrix)
  const vertex = new Vector3()
  const read = (a, normal) =>
    Array.from({ length: a.count }, (_, i) => {
      vertex.fromBufferAttribute(a, i)
      if (normal) vertex.applyNormalMatrix(normalMatrix)
      else vertex.applyMatrix4(matrix)
      return vertex.toArray()
    })
  const positions = read(geo.attributes.position, false)
  const normals = read(geo.attributes.normal, true)
  const ix = geo.index.array
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i],
      b = ix[i + 1],
      c = ix[i + 2]
    mesh.tri(positions[a], positions[b], positions[c], slot, [normals[a], normals[b], normals[c]])
  }
}

function environment({ data, width, height }) {
  const pixels = new Float32Array(width * height * 3)
  const lut = Float32Array.from({ length: 256 }, (_, i) => (2 ** (i / 15) - 1) / 1024)
  let total = 0
  for (let y = 0; y < height; y++) {
    const area =
      (Math.cos((Math.PI * y) / height) - Math.cos((Math.PI * (y + 1)) / height)) / (2 * width)
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 3
      for (let c = 0; c < 3; c++) pixels[at + c] = lut[data[4 * (y * width + x) + c]]
      total += area * (0.2126 * pixels[at] + 0.7152 * pixels[at + 1] + 0.0722 * pixels[at + 2])
    }
  }
  return { sky: { width, height, pixels }, environment: total * 0.67 }
}

function camera(lens) {
  return {
    eye: lens.position.toArray(),
    target: lens.getWorldDirection(new Vector3()).add(lens.position).toArray(),
    up: new Vector3(0, 1, 0).applyQuaternion(lens.quaternion).toArray(),
    fov: lens.fov,
  }
}

function detailImages(oak, walnut) {
  const images = [oak, walnut, crema()]
  const projections = [
    woodProjections.oak,
    woodProjections.walnut,
    ...cups.map(([x, y, , r]) => ({ axis: 1, center: [x, y], span: [2 * r, 2 * r] })),
  ]
  let words = 8 * projections.length
  const offsets = images.map((img) => {
    const start = words
    words += img.width * img.height
    return start
  })
  const detail = new Uint8Array(Math.ceil(words / 4) * 16)
  projections.forEach(({ axis, center, span }, i) => {
    const j = Math.min(i, 2),
      { width, height } = images[j]
    new Uint32Array(detail.buffer, i * 32, 4).set([width, height, offsets[j], axis])
    new Float32Array(detail.buffer, i * 32 + 16, 4).set([...center, ...span])
  })
  images.forEach((img, j) => detail.set(img.data, 4 * offsets[j]))
  return detail
}

async function makeScene(R, source, options) {
  const [{ nodes, triangles: faces, surfaces, lights: specs }, studio, oak, walnut] =
    await Promise.all([packedScene(), image('studio'), image('oak'), image('walnut')])
  const fixed = new R.Mesh()
  fixed.surfaces = surfaces
  const pour = extraction()
  pour.root.scale.setScalar(0.001)
  pour.root.rotation.x = -Math.PI / 2
  const rotation = pour.root.quaternion
  const flow = Array.from(pour.dynamic, (o) => {
    o.geometry.computeBoundingBox()
    return [
      o,
      R.matte(o.material.color, o.material.roughness),
      o.geometry.boundingBox.getCenter(new Vector3()),
    ]
  })
  const lens = new PerspectiveCamera()
  const lights = specs.map((spec) => ({
    spec,
    p: new Vector3(...spec.position).multiplyScalar(0.001),
    q: new Quaternion(...spec.rotation),
    position: new Vector3(),
    quaternion: new Quaternion(),
    width: spec.size[0] * 0.001,
    height: spec.size[1] * 0.001,
    isCircular: ['DISK', 'ELLIPSE'].includes(spec.shape),
  }))
  const flash = lights.find((l) => l.spec.name === 'On-camera • daylight flash')
  function aim() {
    lens.position.copy(source.position).multiplyScalar(0.001).applyQuaternion(rotation)
    lens.quaternion.copy(rotation).multiply(source.quaternion)
    lens.fov = source.fov
    const power =
      options.flash * Math.min(1, lens.position.distanceToSquared(new Vector3(0, -0.09, 0.02)))
    flash.width = options.softness * 0.001
    flash.height = (flash.width * flash.spec.size[1]) / flash.spec.size[0]
    for (const l of lights) {
      const basis = l.spec.tracked ? lens.quaternion : rotation
      l.position.copy(l.p).applyQuaternion(basis)
      if (l.spec.tracked) l.position.add(lens.position)
      l.quaternion.copy(basis).multiply(l.q)
      l.intensity =
        (((l.spec.watts * 1e-6) / Math.PI) * (l === flash ? power : 1)) /
        (l.width * l.height * (l.isCircular ? Math.PI / 4 : 1))
    }
  }
  aim()
  return {
    id: 'crema',
    title: 'Linea Classic EE',
    fixed,
    controls: R.defaults(),
    camera: camera(lens),
    ...environment(studio),
    hierarchy: { nodes, triangles: faces },
    detail: detailImages(oak, walnut),
    exposure: 1,
    dynamic(mesh, current, previous) {
      for (const l of lights) {
        const u = new Vector3(l.width, 0, 0).applyQuaternion(l.quaternion).toArray()
        const v = new Vector3(0, -l.height, 0).applyQuaternion(l.quaternion).toArray()
        const color = l.spec.rgb.map((x) => x * l.intensity * (l.isCircular ? Math.PI / 4 : 1))
        const center = l.position.toArray()
        if (l === flash) {
          mesh.light(center, u, v, color, previous.pose?.slice(0, 3) ?? center)
        } else {
          const area = l.width * l.height
          mesh.lights.push({
            center,
            u,
            v,
            color,
            area,
            power: area * (0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2]),
          })
        }
      }
      for (const [i, [o, mat]] of flow.entries()) {
        const translation = current.flow[i].map((v, k) => (previous.flow?.[i]?.[k] ?? v) - v)
        const slot = mesh.material(mat, { translation, angle: 0 })
        triangles(mesh, o, slot, o.matrixWorld)
      }
    },
    prepare(state, t, options) {
      aim()
      pour.update(t)
      pour.root.updateWorldMatrix(true, true)
      state.camera = camera(lens)
      const s = state.controls
      s.pose = [...flash.position.toArray(), ...flash.quaternion.toArray()]
      // Track each moving surface independently for the temporal denoiser.
      s.flow = flow.map(([o, , center]) => center.clone().applyMatrix4(o.matrixWorld).toArray())
      s.intensity = options.ambient
      s.size = options.softness * 0.001
      s.x = options.flash
      s.time = t
    },
  }
}

export function radianceRenderer(canvas, options) {
  const camera = new PerspectiveCamera(20, 1, 30, 6000)
  let scene,
    app,
    width,
    height,
    dimensions,
    error,
    revision = '',
    draws = 0,
    sequence = 0,
    settled = false,
    frames = 0
  function reset() {
    if (app) app.state.reset = true
    settled = false
    frames = 0
  }
  function size(w, h, fullPage) {
    camera.aspect = w / h
    const d = fullPage
      ? Math.min(devicePixelRatio, 2, Math.sqrt((options.megapixels * 1e6) / (w * h)))
      : 1
    width = Math.max(1, Math.round(w * d))
    height = Math.max(1, Math.round(h * d))
    reset()
  }
  function dispose() {
    app?.destroy()
    app = null
  }
  async function draw(time) {
    const key = width + 'x' + height
    if (!app || dimensions !== key) {
      const R = await window.radianceReady
      scene ??= makeScene(R, camera, options)
      dispose()
      error = null
      app = await R.create(canvas, { scene, width, height })
      scene = await scene
      const device = app.device
      device.addEventListener('uncapturederror', (e) => {
        if (device === app?.device) error = e.error
      })
      device.lost.then((info) => {
        if (info.reason !== 'destroyed' && device === app?.device)
          error = Error('Radiance GPU connection lost.')
      })
      dimensions = key
      reset()
      if (width + 'x' + height !== key) return false
    }
    const mode = !options.denoise ? 'raw' : options.compare ? 'compare' : 'filter'
    const config = [
      mode,
      options.bounces,
      options.radianceSpp,
      options.refine,
      options.exposure,
      options.samples,
    ].join()
    if (config !== revision) reset()
    revision = config
    const state = app.state
    scene.prepare(state, time, options)
    state.method = mode === 'raw' ? 'raw' : 'filter'
    state.divider = mode === 'compare' ? 0.5 : 0
    state.compare = 'raw'
    state.refine = options.refine && mode === 'filter'
    state.bounces = options.bounces
    state.spp = options.radianceSpp
    state.exposure = 2 ** options.exposure
    if (error) throw error
    app.draw()
    await app.device.queue.onSubmittedWorkDone()
    if (error) throw error
    sequence = state.tick
    frames++
    draws++
    // One progressive sample completes after four interleaved phases.
    const samples = Math.max(0, Math.floor((sequence - 2) / 4))
    settled = state.refine ? samples >= options.samples : frames >= 40
    return {
      samples,
      frames,
      settled,
      renders: draws,
      denoiser: state.method === 'filter',
      width,
      height,
      status:
        mode === 'compare'
          ? 'Raw left · Filtered right'
          : mode === 'raw'
            ? 'Raw'
            : sequence >= 0
              ? 'Refining · ' + samples + ' spp'
              : 'Learned filter',
    }
  }
  return { camera, draw, size, dispose, reset, settled: () => settled }
}
