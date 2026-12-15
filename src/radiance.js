import { Matrix3, Matrix4, Vector3, DataUtils } from 'three/webgpu'
import { woodProjections } from './model.js'
import master from './master.json' with { type: 'json' }

let loading
async function kit() {
  if (!loading)
    loading = new Promise((resolve, reject) => {
      const tag = document.createElement('script')
      tag.src = './radiance.js'
      tag.onload = () => (window.Radiance?.create ? resolve(window.Radiance) : tag.onerror())
      tag.onerror = () => {
        loading = null
        tag.remove()
        reject(Error('Radiance is unavailable. Start the local server with the kit installed.'))
      }
      document.head.appendChild(tag)
    })
  return loading
}

// Radiance accepts linear material factors and explicit corner normals.
// Use the calibrated means, not the scale factors used to decode Three maps.
function finish(R, m) {
  const p = master.materials[m.name]
  if (!p) return R.matte(m.color.toArray(), m.roughness, m.metalness)
  const material = R.matte(p.color, p.roughness, p.metalness)
  if (m.userData.panel) {
    material.pattern = 2
    material.frequency = 14
  }
  if (p.emissiveIntensity) material.emission = p.emission.map((x) => x * p.emissiveIntensity)
  if (p.transmission > 0.95) material.ior = p.ior
  return material
}

// The kit has no alpha material. Keep a stable subset of the subpixel
// scratch facets using the coverage baked from Blender's Mix Shader.
function coverage(o, m) {
  const { width: w, height: h } = m.alphaMap.image
  const ctx = new OffscreenCanvas(w, h).getContext('2d')
  ctx.drawImage(m.alphaMap.image, 0, 0)
  const alpha = ctx.getImageData(0, 0, w, h).data
  const uv = o.geometry.attributes.uv
  return (a, b, c, i) => {
    const u = (uv.getX(a) + uv.getX(b) + uv.getX(c)) / 3
    const v = 1 - (uv.getY(a) + uv.getY(b) + uv.getY(c)) / 3
    const x = Math.floor((u - Math.floor(u)) * w)
    const y = Math.floor((v - Math.floor(v)) * h)
    const threshold = Math.imul(i + 1, 0x9e3779b9) >>> 24
    return threshold < alpha[4 * (y * w + x) + 1]
  }
}
function triangles(mesh, o, slot, matrix, keep) {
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
    if (keep && !keep(a, b, c, i)) continue
    mesh.tri(positions[a], positions[b], positions[c], slot, [normals[a], normals[b], normals[c]])
  }
}

// The kit stores an eight-float alias record per environment texel. Reduce
// in linear light and change south-first Three rows to north-first sky rows.
function environment(env) {
  const { data, width: w, height: h } = env.image
  const width = w / 4,
    height = h / 4
  const pixels = new Float32Array(width * height * 3)
  const half = Float32Array.from({ length: 65536 }, (_, i) => DataUtils.fromHalfFloat(i))
  let total = 0
  for (let y = 0; y < height; y++) {
    const area =
      (Math.cos((Math.PI * y) / height) - Math.cos((Math.PI * (y + 1)) / height)) / (2 * width)
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 3
      for (let j = 0; j < 4; j++) {
        let q = ((h - 1 - y * 4 - j) * w + x * 4) * 4
        for (let k = 0; k < 4; k++, q += 4) {
          for (let c = 0; c < 3; c++) pixels[at + c] += half[data[q + c]] / 16
        }
      }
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

// Share the decoded Three texture images. Keep the packed data local to
// the Radiance scene and use its existing extra image storage.
function detailImages(originals) {
  const projections = new Array(Object.keys(woodProjections).length)
  const patterns = new Map()
  const images = new Map()
  for (const [mesh, mat] of originals) {
    let projection = woodProjections[mat.userData.wood]
    if (mat.name === 'Crema') {
      const diameter = mesh.geometry.parameters.outerRadius * 2
      projection = {
        layer: projections.length,
        axis: 1,
        center: [mesh.position.x, mesh.position.y],
        span: [diameter, diameter],
      }
    }
    if (!projection) continue
    const image = mat.map.image
    patterns.set(mesh, 100 + projection.layer)
    projections[projection.layer] = { ...projection, image }
    images.set(image, 0)
  }
  // Both cups reference the same linear crema map at different scales.
  // Each projection needs two vec4 records, each RGBA texel one word.
  let words = projections.length * 8
  for (const image of images.keys()) {
    images.set(image, words)
    words += image.width * image.height
  }
  const detail = new Uint8Array(Math.ceil(words / 4) * 16)
  for (const { image, axis, center, span, layer } of projections) {
    new Uint32Array(detail.buffer, layer * 32, 4).set([
      image.width,
      image.height,
      images.get(image),
      axis,
    ])
    new Float32Array(detail.buffer, layer * 32 + 16, 4).set([...center, ...span])
  }
  for (const [image, offset] of images) {
    if (image.data) {
      // Three's generated DataTexture is already linear and bottom-up.
      detail.set(image.data, offset * 4)
    } else {
      const { width, height } = image
      const ctx = new OffscreenCanvas(width, height).getContext('2d')
      ctx.drawImage(image, 0, 0)
      detail.set(ctx.getImageData(0, 0, width, height).data, offset * 4)
    }
  }
  return { detail, patterns }
}

function makeScene(R, world) {
  const { originals, scene, pour, lens } = world
  world.aim()
  pour.update(0)
  scene.updateMatrixWorld(true)
  const fixed = new R.Mesh()
  const flow = []
  const { detail, patterns } = detailImages(originals)
  for (const [o, m] of originals) {
    if (pour.dynamic.has(o)) {
      o.geometry.computeBoundingBox()
      const center = o.geometry.boundingBox.getCenter(new Vector3())
      flow.push([o, finish(R, m), center])
      continue
    }
    // Glass in the kit is solid. Leave the thin transparent gauge film open.
    if (m.name.startsWith('Dial cover')) continue
    const surface = finish(R, m)
    if (patterns.has(o)) surface.pattern = patterns.get(o)
    const slot = fixed.material(surface)
    if (o.isInstancedMesh) {
      const local = new Matrix4()
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, local)
        triangles(fixed, o, slot, local.premultiply(o.matrixWorld))
      }
    } else triangles(fixed, o, slot, o.matrixWorld, m.alphaMap ? coverage(o, m) : null)
  }
  // Keep the direct flash and unlinked rectangular sources. Kit emitters
  // are otherwise opaque, so the studio cards are sampling records only.
  const lights = scene.children.filter((l) => l.isRectAreaLight && !l.userData.receiver)
  const flash = lights.find((l) => l.name === 'On-camera • daylight flash')
  return {
    id: 'crema',
    title: 'Linea Classic EE',
    fixed,
    controls: R.defaults(),
    camera: camera(lens),
    ...environment(world.env),
    detail,
    exposure: 1,
    dynamic(mesh, current, previous) {
      for (const l of lights) {
        const u = new Vector3(l.width, 0, 0).applyQuaternion(l.quaternion).toArray()
        const v = new Vector3(0, -l.height, 0).applyQuaternion(l.quaternion).toArray()
        const color = l.color.toArray().map((x) => x * l.intensity * (l.isCircular ? Math.PI / 4 : 1))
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
      world.aim()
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

const nextPaint = () => new Promise((resolve) => requestAnimationFrame(resolve))

// Own the kit's device and canvas independently. A failed kit initialization
// must leave the previous, fully converged Three frame usable.
export function radianceRenderer(gfx, options, stage) {
  let scene,
    app,
    canvas,
    dimensions,
    revision = '',
    error,
    active = false
  let draws = 0,
    sequence = 0,
    settled = false,
    frames = 0
  function reset() {
    if (app) app.state.reset = true
    settled = false
    frames = 0
  }
  function dispose() {
    app?.destroy()
    canvas?.remove()
    app = canvas = null
    active = false
  }
  function hide() {
    if (canvas) canvas.hidden = true
    active = false
    reset()
  }
  async function draw(time) {
    const [width, height] = gfx.outputSize()
    const key = width + 'x' + height
    if (!app || dimensions !== key) {
      if (canvas) canvas.hidden = true
      const R = await kit()
      if (!options.radiance) return false
      await nextPaint()
      scene ??= makeScene(R, gfx.world)
      dispose()
      error = null
      canvas = document.createElement('canvas')
      canvas.className = 'radiance-frame'
      canvas.setAttribute('aria-hidden', 'true')
      canvas.hidden = true
      stage.appendChild(canvas)
      app = await R.create(canvas, { scene, width, height })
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
      if (!options.radiance || gfx.outputSize().join('x') !== key) return false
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
    if (config !== revision || !active) reset()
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
    if (!options.radiance) return false
    canvas.hidden = false
    active = true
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
  return { draw, hide, dispose, reset, settled: () => settled, active: () => active }
}
