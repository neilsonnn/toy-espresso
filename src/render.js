import * as T from 'three/webgpu'
import { mrt, output, pass, screenUV, texture, uniform, velocity, mix, step } from 'three/tsl'
import { WebGPUPathTracer } from 'three-gpu-pathtracer/webgpu'
import { upscale, upscaleSpatial } from '@pmndrs/upscaler/three'
import { loadModel, extraction, environment, maps } from './model.js'
import { createFilter } from './oidn.js'

import { cycles, displayLUT, print, fixtures } from './stock.js'

export async function makeRenderer(canvas, options) {
  if (!navigator.gpu) throw Error('WebGPU is unavailable. Use a WebGPU browser on localhost or HTTPS.')
  const renderer = new T.WebGPURenderer({ canvas, powerPreference: 'high-performance' })
  const camera = new T.PerspectiveCamera(20, 1, 30, 6000)
  const lens = new T.PerspectiveCamera(20, 1, 0.03, 6)
  const scene = new T.Scene()
  const [root, env, lut] = await Promise.all([
    loadModel(maps()),
    environment(),
    displayLUT(),
    renderer.init(),
  ])
  if (!renderer.backend.isWebGPUBackend) throw Error('A WebGPU adapter is required.')
  const device = renderer.backend.device
  const pour = extraction()
  root.add(pour.root)
  root.scale.setScalar(0.001)
  root.rotation.x = -Math.PI / 2
  scene.add(root)
  scene.environment = scene.background = env
  scene.environmentRotation.y = scene.backgroundRotation.y = 0
  const originals = new Map()
  root.traverse((o) => {
    if (o.material) originals.set(o, o.material)
  })
  const clay = new T.MeshPhysicalMaterial({
    color: new T.Color(0.69, 0.68, 0.66),
    roughness: 0.66,
    side: T.DoubleSide,
  })
  const updateLights = fixtures(scene, lens, root, options)
  function aim() {
    lens.aspect = camera.aspect
    lens.fov = camera.fov
    lens.quaternion.copy(root.quaternion).multiply(camera.quaternion)
    lens.position.copy(camera.position).multiplyScalar(0.001).applyQuaternion(root.quaternion)
    lens.updateProjectionMatrix()
    lens.updateMatrixWorld()
    updateLights()
  }
  function lighting() {
    scene.environmentIntensity = scene.backgroundIntensity = 0.67 * options.ambient
  }
  function materials() {
    for (const [mesh, mat] of originals) {
      if (mat.normalMap) mat.normalScale.setScalar(mat.userData.scale * options.wear)
      mesh.material = options.clay ? clay : mat
    }
  }
  const pt = new WebGPUPathTracer(renderer)
  pt.renderToCanvas = false
  pt.useMegakernel(true)
  pt.adaptiveFrameBudget = false
  pt.dynamicLowRes = false
  pt.renderDelay = 0
  pt.fadeDuration = 1
  pt.minSamples = 0
  pt.maxTransparentBounces = cycles.transparent_max_bounces
  pt.filterGlossyFactor = cycles.blur_glossy
  pt.clampDirect = cycles.sample_clamp_direct
  pt.clampIndirect = cycles.sample_clamp_indirect
  pt.stableNoise = true
  const color = new T.RenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false })
  const filter = createFilter(renderer)
  const post = new T.RenderPipeline(renderer)
  const film = uniform(new T.Vector2())
  const weight = uniform(0)
  const tex = texture(color.texture, screenUV)
  const clean = texture(filter.output, screenUV)
  // Compare the same accumulated paths before and after OIDN.
  const divider = uniform(0)
  const beauty = mix(tex, clean, weight.mul(step(divider, screenUV.x)))
  // Only temporal upscaling needs raster depth and velocity. The colour input
  // in every mode is the HDR radiance from the path tracer.
  const guideScene = new T.Scene()
  const guideMaterial = new T.MeshBasicNodeMaterial({ side: T.DoubleSide })

  for (const [mesh] of originals) {
    const proxy = mesh.clone(false)
    proxy.material = guideMaterial
    proxy.matrixAutoUpdate = false
    proxy.matrixWorldAutoUpdate = false
    proxy.matrixWorld = mesh.matrixWorld
    guideScene.add(proxy)
  }
  const motionPass = pass(guideScene, lens)
  motionPass.setMRT(mrt({ output, velocity }))
  const depth = motionPass.getTextureNode('depth'),
    motion = motionPass.getTextureNode('velocity')
  let scaleNode,
    mode,
    dirty = true,
    resize = true,
    configured = false
  let samples = 0,
    denoised = 0,
    renders = 0,
    filterCount = 0,
    width = 1,
    height = 1
  let wasFiltered = true,
    fullPage = false
  let prevTime = -1,
    prevFov = 0
  const previous = new T.Matrix4()
  let lightKey = '',
    matKey = ''
  function reset() {
    dirty = true
  }
  function configure() {
    resize = true
    reset()
  }
  function size(w, h, mobile = false) {
    fullPage = mobile
    width = w
    height = h
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    configure()
  }
  function outputSize() {
    const d = fullPage
      ? Math.min(devicePixelRatio, 2, Math.sqrt((options.megapixels * 1e6) / (width * height)))
      : 1
    const w = Math.max(6, Math.round(width * d)),
      h = Math.max(6, Math.round(height * d))
    return [w, h]
  }
  function resolution() {
    const [w, h] = outputSize()
    const ratio = options.upscale === 'native' ? 1 : options.ratio
    renderer.setSize(w, h, false)
    pt.renderScale = 1 / ratio
    pt.frameBudget =
      Math.max(1, Math.floor(w * pt.renderScale)) *
      Math.max(1, Math.floor(h * pt.renderScale)) *
      options.spp
    motionPass.setResolutionScale(1 / ratio)
    const key = options.upscale + ratio
    if (key !== mode) {
      scaleNode?.dispose()
      const config = { ratio, jitter: false }
      if (options.upscale === 'temporal') scaleNode = upscale(beauty, depth, motion, lens, config)
      else if (options.upscale === 'spatial') scaleNode = upscaleSpatial(beauty, config)
      else scaleNode = null
      post.outputNode = print((scaleNode || beauty).rgb, film, lut)
      post.needsUpdate = true
      mode = key
    }
    resize = false
  }
  async function draw(t) {
    if (resize) resolution()
    aim()
    const moved = !lens.matrixWorld.equals(previous) || lens.fov !== prevFov || t !== prevTime
    const light = [options.ambient, options.softness, options.flash].join()
    const material = [options.clay, options.wear].join()
    if (!configured) {
      pour.update(t)
      materials()
      lighting()
      scene.updateMatrixWorld(true)
      pt.maxBounces = options.bounces
      await pt.setScene(scene, lens)
      // Version 0.0.30 only exposes automatic denoising at final convergence.
      // Enable its guide accumulation directly to also run OIDN while orbiting.
      pt._pathTracer.setAccumulateAux(true)
      configured = true
    } else {
      if (lightKey !== light) {
        lighting()
        pt.updateEnvironment()
      }
      if (matKey !== material) {
        materials()
        pt.updateMaterials()
      }
      if (moved) {
        pour.update(t)
        pt.updateTransforms()
        pt.updateCamera()
      }
      if (moved || lightKey !== light) pt.updateLights()
    }
    if (moved || dirty || lightKey !== light || matKey !== material) {
      samples = denoised = 0
      pt.maxBounces = options.bounces
      pt.reset()
      if (dirty || matKey !== material || lightKey !== light) scaleNode?.upscaler?.resetHistory()
      previous.copy(lens.matrixWorld)
      prevFov = lens.fov
      prevTime = t
      lightKey = light
      matKey = material
      dirty = false
    }
    if (samples < options.samples) {
      pt.renderSample()
      if (pt.compiling || !pt._renderedLastCall) return false
      pt.renderTo(color, { output: 'accumulated' })
      samples += options.spp
      renders++
    }
    if (
      options.denoise &&
      (samples <= options.spp * 2 || samples >= options.samples || samples >= denoised * 1.6) &&
      samples !== denoised
    ) {
      await filter.run(color.texture, pt._pathTracer.auxTarget, options.network)
      denoised = samples
      filterCount++
    }
    const split = options.denoise && options.compare ? 0.5 : 0
    if (wasFiltered !== options.denoise || divider.value !== split) scaleNode?.upscaler?.resetHistory()
    divider.value = split
    wasFiltered = options.denoise
    weight.value = options.denoise && denoised ? options.strength : 0
    film.value.set(2 ** options.exposure, options.grain)
    if (scaleNode?.upscaler) scaleNode.upscaler.settings.sharpness = options.sharpness
    post.render()
    // Keep a single frame in flight to bound interactive latency on slow GPUs.
    await device.queue.onSubmittedWorkDone()
    return true
  }
  return {
    camera,
    outputSize,
    // A second renderer can read the same model, poses and light transforms
    // without running a Three path trace or sharing its reconstruction history.
    world: { originals, lens, scene, env, pour, aim },
    draw,
    size,
    reset,
    configure,
    device,
    ready: () => renders > 0 && (!scaleNode || scaleNode.upscaler?.isReady),
    active: () => ({
      samples,
      denoised,
      renders,
      dispatches: filterCount,
      denoiser: !!(options.denoise && denoised),
      upscaler: scaleNode?.upscaler?.isReady ?? false,
    }),
    dimensions: () => [color.width, color.height, canvas.width, canvas.height],
  }
}
