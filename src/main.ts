import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'
import { RANDOM_BLUE_DITHER, RANDOM_PCG, RANDOM_SOBOL, WebGPUPathTracer } from 'three-gpu-pathtracer/webgpu'
import GUI from 'lil-gui'
import './style.css'
import { makeAnisotropyMap, makeDetail, makeLabels } from './scene/textures'
import { ANISO_MATERIALS, detailMaps, labelTextures, makeMaterials } from './scene/materials'
import { makeEnvironment, makeStudioCards } from './scene/env'
import { buildScene } from './scene/build'
import { TILE } from './scene/geometry'
import { Display, watchHDR } from './display'
import { BUILTIN, assignKnown, diffFromBuiltin, loadDefaults } from './settings'

const FLASH_BASE = 1400 // flash window radiance at 0 stops
const canvas = document.querySelector<HTMLCanvasElement>('#c')!
const refEl = document.querySelector<HTMLImageElement>('#ref')!
const statusEl = document.querySelector<HTMLElement>('#status')!

function fail(msg: string) {
  document.body.classList.add('failed')
  document.querySelector<HTMLElement>('#fail')!.textContent = msg
  console.error(msg)
}
const status = (s: string) => (statusEl.textContent = s)
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(null)))

/** the defaults "reset all" returns to: built-ins + src/defaults.json */
let defaults = loadDefaults()
const settings = structuredClone(defaults)

async function main() {
  if (!navigator.gpu) return fail('WebGPU is not available in this browser.')

  status('baking textures…')
  await nextFrame()
  const t0 = performance.now()
  const DETAIL = 2048
  const anisoMap = { data: makeAnisotropyMap(512), size: 512 }
  let bakedScratches = settings.scratches
  const maps = detailMaps(makeDetail(DETAIL, TILE, bakedScratches), DETAIL, anisoMap)
  const labels = makeLabels()
  const mats = makeMaterials(maps, labelTextures(labels.data, labels.size), settings.anisotropy)
  const es = buildScene(mats)
  const { scene, camera, rig } = es
  // environments: real HDRIs from three.js's example library (Poly Haven, CC0) —
  // a dark, very high contrast studio and a black & white softbox studio — plus
  // Poly Haven's "Comfy Café", generated studio light cards, or the procedural room
  const HDR_FILES: Record<string, string> = {
    'dark studio': './hdri/ferndale_studio_04_1k.hdr',
    'b&w studio': './hdri/monochrome_studio_02_1k.hdr',
    café: './hdri/comfy_cafe_2k.hdr',
  }
  const envCache = new Map<string, THREE.Texture>()
  const loadEnv = async (name: string): Promise<THREE.Texture> => {
    if (envCache.has(name)) return envCache.get(name)!
    let tex: THREE.Texture
    if (HDR_FILES[name]) {
      try {
        tex = await new HDRLoader().loadAsync(HDR_FILES[name])
        tex.mapping = THREE.EquirectangularReflectionMapping
      } catch (e) {
        console.warn('HDRI failed to load, using the procedural room', e)
        tex = makeEnvironment()
      }
    } else if (name === 'room') tex = makeEnvironment()
    else tex = makeStudioCards()
    envCache.set(name, tex)
    return tex
  }
  status('preparing lighting…')
  let envName = settings.envMap
  const env0 = await loadEnv(envName)
  scene.environment = env0
  scene.background = env0
  console.info(`scene built in ${(performance.now() - t0).toFixed(0)} ms`)

  // rgba16float canvas with "extended" tone mapping: values above 1 reach an HDR screen
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, trackTimestamp: true, outputType: THREE.HalfFloatType })
  await renderer.init()
  renderer.toneMapping = THREE.NoToneMapping // the display pass tone-maps
  const display = new Display()
  let screenHDR = watchHDR((hdr) => {
    screenHDR = hdr
    applyDisplayMode()
  })
  const hdrActive = () => settings.display === 'hdr' || (settings.display === 'auto' && screenHDR)
  const applyDisplayMode = () => {
    display.headroom.value = hdrActive() ? settings.headroom : 1
    showStatus()
  }

  // the render fills the whole page; the vertical field of view is fixed, so a
  // wider window shows more of the bar to either side
  const layout = () => {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setSize(window.innerWidth, window.innerHeight, false)
    camera.aspect = window.innerWidth / window.innerHeight
    camera.updateProjectionMatrix()
  }
  layout()

  const pt = new WebGPUPathTracer(renderer)
  // accumulate only; each frame the render goes to the display pass instead of the canvas
  pt.renderToCanvas = false
  let samples = 0
  let stage = 'building'
  let progress = ''
  function showStatus() {
    const mode = hdrActive() ? `HDR ×${settings.headroom}` : 'SDR'
    status(stage === 'rendering' ? `${samples.toFixed(0)} samples / px · ${mode}` : `${stage}${progress}…`)
  }
  pt.addEventListener('progress', (e: any) => {
    stage = e.stage
    if (e.samples) samples = e.samples.avg ?? e.samples.min ?? samples
    progress = e.progress == null ? '' : ` ${(e.progress * 100).toFixed(0)}%`
    showStatus()
  })
  status('building BVH…')
  await pt.setScene(scene, camera)

  // ---------------------------------------------------------------- render modes
  // Preview mode (low-res while moving): the wavefront tracer spends an adaptive
  // budget of path steps per frame, so a full-res sample spans several frames.
  // After every move it shows a low-res frame that fits one frame's budget,
  // accumulates full-res behind it, and cross-fades once the average pixel has
  // `revealSamples`.
  // Live mode (low-res while moving off): the megakernel tracer with a budget of
  // exactly one full-res sample per frame — every frame is a complete full-res
  // image, shown as is, at whatever frame rate that costs.
  const R = settings.render
  const RANDOM = { sobol: RANDOM_SOBOL, 'blue noise': RANDOM_BLUE_DITHER, pcg: RANDOM_PCG }
  let activeNoise = 'sobol'
  let liveBackend = false
  const _px = new THREE.Vector2()
  const renderPixels = () => {
    renderer.getDrawingBufferSize(_px)
    return Math.floor(_px.x * R.resolution) * Math.floor(_px.y * R.resolution)
  }
  const applyRender = () => {
    const live = !R.lowResWhileMoving
    if (live !== liveBackend) {
      // (a private switch in three-gpu-pathtracer 0.0.30; it rebuilds the kernels)
      ;(pt as any).useMegakernel(live)
      liveBackend = live
    }
    if (R.noise !== activeNoise) {
      pt.setRandom(RANDOM[R.noise])
      activeNoise = R.noise
    }
    pt.maxSamples = R.maxSamples
    pt.renderScale = R.resolution
    pt.filterGlossyFactor = R.fireflyFilter
    pt.dynamicLowRes = !live
    if (live) {
      pt.adaptiveFrameBudget = false
      pt.frameBudget = renderPixels()
      pt.renderDelay = 0
      pt.minSamples = 0
      pt.fadeDuration = 1
    } else {
      pt.adaptiveFrameBudget = true
      pt.targetFrameTime = R.frameMs
      pt.renderDelay = 16
      pt.minSamples = R.revealSamples
      pt.fadeDuration = Math.max(1, R.revealFadeMs) // 0 would divide by zero in the fade
    }
    previewCtls.forEach((c) => c.enable(!live))
    pt.reset()
  }

  // ---------------------------------------------------------------- camera
  const controls = new OrbitControls(camera, canvas)
  const home = { pos: camera.position.clone(), target: es.target.clone() }
  controls.target.copy(home.target)
  // no ease-out: the camera stops the moment you let go, so the render starts settling right away
  controls.enableDamping = false
  controls.minDistance = 0.15
  controls.maxDistance = 2
  controls.update()
  // autofocus: the focus plane sits at the portafilter basket's depth along the
  // optical axis (the path tracer measures focusDistance that way)
  const FOCUS_LOCAL = new THREE.Vector3(0, -0.015, 0) // basket centre, in the portafilter's frame
  const _fp = new THREE.Vector3()
  const _fwd = new THREE.Vector3()
  let focusCtl: ReturnType<GUI['add']> | undefined
  const autofocus = () => {
    if (!settings.autofocus) return
    es.portafilter.updateMatrixWorld()
    es.portafilter.localToWorld(_fp.copy(FOCUS_LOCAL))
    camera.getWorldDirection(_fwd)
    camera.focusDistance = Math.max(0.05, _fp.sub(camera.position).dot(_fwd))
    settings.focus = camera.focusDistance
    focusCtl?.updateDisplay()
  }
  const syncCamera = () => {
    camera.updateMatrixWorld()
    autofocus()
    rig.matrix.copy(camera.matrixWorld)
    rig.updateMatrixWorld(true)
    pt.updateTransforms()
    pt.updateCamera()
  }
  controls.addEventListener('change', syncCamera)
  const resetView = () => {
    camera.position.copy(home.pos)
    controls.target.copy(home.target)
    controls.update()
    syncCamera()
  }

  window.addEventListener('resize', () => {
    layout()
    if (liveBackend) pt.frameBudget = renderPixels()
    pt.updateCamera()
  })
  window.addEventListener('keydown', (e) => {
    if (e.key === 'r' || e.key === 'R') {
      settings.reference = settings.reference > 0 ? 0 : 0.5
      refEl.style.opacity = String(settings.reference)
      gui.controllersRecursive().forEach((c) => c.updateDisplay())
    }
    if (e.key === 'f' || e.key === 'F') resetView()
  })

  // ---------------------------------------------------------------- applying settings
  const flashMat = mats.flash as THREE.MeshStandardMaterial
  const applyFlash = () => {
    const gain = 2 ** settings.flash
    flashMat.emissiveIntensity = FLASH_BASE * gain
    // the default indirect clamp (10) would eat the flash's bounce light as it gets brighter
    pt.clampIndirect = 10 * Math.max(1, gain)
    pt.updateMaterials()
  }
  const applyEnvironment = async () => {
    if (settings.envMap !== envName) {
      envName = settings.envMap
      const tex = await loadEnv(envName)
      scene.environment = tex
      scene.background = tex
    }
    scene.environmentIntensity = settings.environment
    scene.backgroundIntensity = settings.environment
    scene.environmentRotation.set(0, THREE.MathUtils.degToRad(settings.envRotation), 0)
    scene.backgroundRotation.copy(scene.environmentRotation)
    pt.updateEnvironment()
  }
  const applyLens = () => {
    camera.fStop = settings.fStop
    if (settings.autofocus) autofocus()
    else camera.focusDistance = settings.focus
    pt.updateCamera()
  }
  const applyMetal = () => {
    for (const k of ANISO_MATERIALS) (mats[k] as THREE.MeshPhysicalMaterial).anisotropy = settings.anisotropy
    pt.updateMaterials()
  }
  // re-bakes the 2048² detail maps (about a second), so only on release / when it changed
  const applyScratches = () => {
    if (settings.scratches === bakedScratches) return
    bakedScratches = settings.scratches
    status('re-baking scratches…')
    setTimeout(() => {
      detailMaps(makeDetail(DETAIL, TILE, bakedScratches), DETAIL, anisoMap, maps)
      pt.updateMaterials()
    }, 30)
  }
  const applyAll = () => {
    display.exposure.value = settings.exposure
    display.contrast.value = settings.contrast
    applyDisplayMode()
    applyFlash()
    applyEnvironment()
    applyLens()
    applyMetal()
    applyScratches()
    pt.maxBounces = settings.bounces
    refEl.style.opacity = String(settings.reference)
    applyRender()
    gui.controllersRecursive().forEach((c) => c.updateDisplay())
  }

  // ---------------------------------------------------------------- panel
  const gui = new GUI({ title: 'espresso' })
  gui.add(settings, 'exposure', 0.1, 4, 0.01).onChange((v: number) => (display.exposure.value = v))
  gui.add(settings, 'contrast', 0, 1, 0.01).onChange((v: number) => (display.contrast.value = v))
  gui.add(settings, 'display', ['auto', 'hdr', 'sdr']).onChange(applyDisplayMode)
  gui.add(settings, 'headroom', 1, 8, 0.1).name('HDR headroom').onChange(applyDisplayMode)
  gui.add(settings, 'flash', -3, 12, 0.1).name('flash (stops)').onChange(applyFlash)
  gui.add(settings, 'envMap', ['dark studio', 'b&w studio', 'studio cards', 'café', 'room']).name('lighting').onChange(applyEnvironment)
  gui.add(settings, 'environment', 0, 4, 0.01).onChange(applyEnvironment)
  gui.add(settings, 'envRotation', -180, 180, 1).name('env rotation°').onChange(applyEnvironment)
  gui.add(settings, 'fStop', 1.4, 22, 0.1).onChange(applyLens)
  gui.add(settings, 'autofocus').name('autofocus portafilter').onChange(applyLens)
  focusCtl = gui.add(settings, 'focus', 0.05, 2, 0.005).onChange(() => {
    // dragging the focus takes over from autofocus
    settings.autofocus = false
    gui.controllersRecursive().forEach((c) => c.updateDisplay())
    applyLens()
  })
  gui.add(settings, 'scratches', 0, 3, 0.05).onFinishChange(applyScratches)
  gui.add(settings, 'anisotropy', 0, 1, 0.01).name('anisotropy (steel)').onChange(applyMetal)
  gui.add(settings, 'bounces', 1, 20, 1).onChange((v: number) => {
    pt.maxBounces = v
    pt.reset()
  })
  gui.add(settings, 'reference', 0, 1, 0.01).name('reference overlay').onChange((v: number) => (refEl.style.opacity = String(v)))
  gui.add({ resetView }, 'resetView').name('reset view (F)')

  const rf = gui.addFolder('render')
  rf.add(R, 'lowResWhileMoving').name('low-res while moving').onChange(applyRender)
  const previewCtls = [
    rf.add(R, 'frameMs', 8, 100, 1).name('GPU ms / frame').onChange(applyRender),
    rf.add(R, 'revealSamples', 1, 64, 1).name('samples before reveal').onChange(applyRender),
    rf.add(R, 'revealFadeMs', 0, 1000, 10).name('reveal fade ms').onChange(applyRender),
  ]
  rf.add(R, 'maxSamples', 0, 8192, 64).name('max samples (0 = ∞)').onChange(applyRender)
  rf.add(R, 'noise', Object.keys(RANDOM)).name('noise pattern').onChange(applyRender)
  rf.add(R, 'resolution', 0.25, 1, 0.05).onChange(applyRender)
  rf.add(R, 'fireflyFilter', 0, 3, 0.05).name('firefly filter').onChange(applyRender)

  const actions = {
    resetAll: () => {
      const keepRef = settings.reference
      assignKnown(settings as any, structuredClone(defaults) as any)
      settings.reference = keepRef
      applyAll()
    },
    saveDefaults: async () => {
      const snapshot = structuredClone(settings)
      // with autofocus on the focus distance is derived from the camera, not a setting
      if (snapshot.autofocus) snapshot.focus = BUILTIN.focus
      const diff = diffFromBuiltin(snapshot as any)
      let ok = false
      try {
        const res = await fetch('/__save-defaults', { method: 'POST', body: JSON.stringify(diff) })
        ok = res.ok
      } catch {
        ok = false
      }
      if (ok) {
        defaults = structuredClone(settings)
        defaults.reference = 0
      }
      saveCtl.name(ok ? 'saved ✓' : 'save needs the dev server')
      setTimeout(() => saveCtl.name('save as defaults'), 1800)
    },
  }
  gui.add(actions, 'resetAll').name('reset all settings')
  const saveCtl = gui.add(actions, 'saveDefaults').name('save as defaults')
  gui.close()

  // ---------------------------------------------------------------- dev hooks for automated checks
  Object.assign(window as any, {
    __esp: {
      pt,
      scene,
      camera,
      renderer,
      settings,
      display,
      controls,
      actions,
      gui,
      get samples() {
        return samples
      },
      /** Save the current canvas as .snapshots/<name>.png (dev server only). */
      async snap(name = 'snap') {
        await new Promise<void>((resolve) => {
          renderer.setAnimationLoop(null)
          requestAnimationFrame(() => {
            frame()
            canvas.toBlob(async (b) => {
              if (b) await fetch(`/__snap?name=${encodeURIComponent(name)}`, { method: 'POST', body: b })
              renderer.setAnimationLoop(frame)
              resolve()
            }, 'image/png')
          })
        })
      },
    },
  })

  function frame() {
    controls.update()
    pt.renderSample()
    pt.renderTo(display.target) // linear "beauty": preview + fade-in, then the accumulated render
    display.render(renderer)
  }
  applyAll()
  renderer.setAnimationLoop(frame)
}

main().catch((e) => fail(String(e?.stack ?? e)))
