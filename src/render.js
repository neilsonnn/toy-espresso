import * as T from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  mrt,
  normalWorld,
  output,
  pass,
  positionWorld,
  sampler,
  screenCoordinate,
  screenUV,
  texture,
  uniform,
  vec4,
  velocity,
  wgslFn,
  mix,
} from 'three/tsl'
import { ao } from 'three/addons/tsl/display/GTAONode.js'
import { ffxShadows } from 'denoiser/three'
import { upscale } from '@pmndrs/upscaler/three'
import finishCode from './finish.wgsl?raw'
import flashCode from './flash.wgsl?raw'
import { loadModel, extraction } from './model.js'

const surface = attribute('surface', 'vec4')
const finish = attribute('finish', 'vec2')
const print = wgslFn(`
  fn printFilm(color:vec3f, xy:vec2f, controls:vec2f) -> vec4f {
    let c=max(color*controls.x,vec3f(0.));
    let grain=fract(52.982*fract(dot(xy,vec2f(.06711056,.00583715))))-.5;
    let developed = c*(1.+c*.28)/(1.+c);
    let pedestal=vec3f(.0038,.0025,.0054);
    return vec4f(pedestal+developed+grain*controls.y*(.008+sqrt(developed)*.041),1.);
  }`)

export async function makeRenderer(canvas, options) {
  if (!navigator.gpu)
    throw Error('WebGPU is unavailable. Open this page in a WebGPU browser over HTTPS or localhost.')
  const renderer = new T.WebGPURenderer({ canvas, alpha: false, powerPreference: 'high-performance' })
  const camera = new T.PerspectiveCamera(20, 1, 30, 6000)
  camera.up.set(0, 0, 1)
  const scene = new T.Scene()
  const textures = new T.TextureLoader()
  const [model, shop, steel] = await Promise.all([
    loadModel(),
    textures.loadAsync('./shop.webp'),
    textures.loadAsync('./steel.webp'),
    renderer.init(),
  ])
  if (!renderer.backend.isWebGPUBackend)
    throw Error('WebGPU adapter unavailable. Enable GPU acceleration and reload.')
  for (const tex of [shop, steel]) {
    tex.flipY = false
    tex.wrapS = T.RepeatWrapping
    tex.wrapT = tex === steel ? T.RepeatWrapping : T.ClampToEdgeWrapping
    tex.anisotropy = 4
  }
  const flash = new T.PerspectiveCamera(61, 1, 240, 3800)
  flash.up.set(0, 0, 1)
  flash.coordinateSystem = camera.coordinateSystem = T.WebGPUCoordinateSystem
  flash.updateProjectionMatrix()
  const depthTexture = new T.DepthTexture(2048, 2048, T.FloatType)
  const map = new T.RenderTarget(2048, 2048, { depthTexture })
  const caster = new T.MeshBasicMaterial({ side: T.DoubleSide, colorWrite: false })
  const reflected = new T.PerspectiveCamera()
  const back = new T.RenderTarget(640, 480, {
    type: T.HalfFloatType,
    generateMipmaps: true,
    minFilter: T.LinearMipmapLinearFilter,
  })
  const virtual = new T.MeshBasicNodeMaterial({ side: T.DoubleSide })
  virtual.maskNode = positionWorld.y.lessThan(91.92)
  virtual.colorNode = surface.rgb.mul(
    normalWorld.dot(cameraPosition.sub(positionWorld).normalize()).abs().mul(0.42).add(0.11),
  )
  const material = new T.MeshBasicNodeMaterial({ side: T.DoubleSide })
  const phase = uniform(0),
    flashPos = uniform(flash.position),
    projection = uniform(new T.Matrix4())
  const settings = uniform(new T.Vector4()),
    grain = uniform(new T.Vector2()),
    stochastic = uniform(new T.Vector2())
  const visibility = wgslFn(flashCode)(
    positionWorld,
    normalWorld,
    flashPos,
    projection,
    texture(depthTexture),
    screenCoordinate.xy,
    stochastic,
  )
  material.colorNode = wgslFn(finishCode)(
    positionWorld,
    normalWorld,
    cameraPosition,
    flashPos,
    surface,
    finish,
    texture(shop),
    sampler(shop),
    texture(steel),
    sampler(steel),
    texture(back.texture),
    sampler(back.texture),
    screenUV,
    settings,
    phase,
  )
  const pour = extraction(material)
  scene.add(...model(material), pour.root)
  const raster = pass(scene, camera)
  raster.setMRT(mrt({ output, normal: normalWorld, velocity, visibility }))
  const [color, depth, normal, motion, raw] = [
    'output',
    'depth',
    'normal',
    'velocity',
    'visibility',
  ].map((n) => raster.getTextureNode(n))
  const shade = ao(depth, null, camera)
  shade.radius.value = 26
  shade.thickness.value = 12
  shade.samples.value = 8
  const ambient = uniform(1)
  let dispatches = 0
  const filtered = ffxShadows(raw, {
    camera,
    depth,
    normal,
    velocity: motion,
    node: { onDispatch: () => dispatches++ },
  })
  const occlusion = mix(1, shade.r, ambient)
  const post = new T.RenderPipeline(renderer)
  let scaleNode = null,
    mode = ''
  function configure() {
    const ratio = options.upscale === 'native' ? 1 : options.ratio
    raster.setResolutionScale(1 / ratio)
    shade.resolutionScale = 1 / ratio
    const key = options.upscale + options.denoise
    if (mode !== key) {
      const visible = options.denoise ? filtered.r : raw.r
      const shaded = vec4(color.rgb.mul(visible.mul(0.79).add(0.21)).mul(occlusion), 1)
      scaleNode?.dispose()
      mode = key
      scaleNode =
        options.upscale === 'native'
          ? null
          : upscale(shaded, depth, motion, camera, { path: options.upscale, ratio })
      post.outputNode = print((scaleNode || shaded).rgb, screenCoordinate.xy, grain)
      post.needsUpdate = true
    }
    reset()
  }
  function reset() {
    scaleNode?.upscaler?.resetHistory()
    filtered.resetHistory()
  }
  function size(width, height) {
    const density = Math.min(
      window.devicePixelRatio,
      2,
      Math.sqrt((options.megapixels * 1e6) / (width * height)),
    )
    const w = Math.round(width * density),
      h = Math.round(height * density)
    renderer.setSize(w, h, false)
    back.setSize(Math.round(w * 0.55), Math.round(h * 0.55))
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    configure()
  }
  const plane = new T.Matrix4().makeScale(1, -1, 1).setPosition(0, 184, 0)
  const flip = new T.Matrix4().makeScale(-1, 1, 1)
  const reflection = new T.Matrix4()
  const aim = new T.Vector3(),
    offset = new T.Vector3(-101, 5, 200)
  const ref = new T.Quaternion(0.6289499, 0.1346638, 0.1723097, 0.7460542)
  offset.applyQuaternion(ref.invert())
  let frame = 0
  function draw(t) {
    phase.value = t
    settings.value.set(options.flash, options.wear, options.ambient, Number(options.clay))
    grain.value.set(2 ** options.exposure, options.grain)
    stochastic.value.set(frame++ % 1024, options.softness)
    ambient.value = options.ao
    if (scaleNode?.upscaler) scaleNode.upscaler.settings.sharpness = options.sharpness
    pour.update(t)
    camera.updateMatrixWorld()
    // Speedlight stays in the same position relative to the lens.
    flash.position.copy(offset).applyQuaternion(camera.quaternion).add(camera.position)
    flash.lookAt(aim.set(70, 30, -50))
    flash.updateMatrixWorld()
    projection.value.multiplyMatrices(flash.projectionMatrix, flash.matrixWorldInverse)
    scene.overrideMaterial = caster
    renderer.setRenderTarget(map)
    renderer.render(scene, flash)
    // Y=92 mm is the polished back wall. Mirror the camera, restore its handedness
    // and discard everything behind the sheet in the reflection pass.
    reflected.copy(camera)
    reflection
      .copy(plane)
      .multiply(camera.matrixWorld)
      .multiply(flip)
      .decompose(reflected.position, reflected.quaternion, reflected.scale)
    scene.overrideMaterial = virtual
    renderer.setRenderTarget(back)
    renderer.setClearColor(0x000000, 0)
    renderer.render(scene, reflected)
    scene.overrideMaterial = null
    renderer.setRenderTarget(null)
    renderer.setClearColor(0x100d12, 1)
    post.render()
  }
  return {
    camera,
    draw,
    reset,
    size,
    configure,
    device: renderer.backend.device,
    ready: () => !scaleNode || scaleNode.upscaler?.isReady,
    active: () => ({
      dispatches,
      denoiser: !!(options.denoise && filtered.denoiser),
      upscaler: scaleNode?.upscaler?.isReady ?? false,
    }),
    dimensions: () => [
      raster.renderTarget.width,
      raster.renderTarget.height,
      canvas.width,
      canvas.height,
    ],
  }
}
