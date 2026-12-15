import { frameLoop } from './web/engine'
import { compileNetwork } from './web/model/network'
import weights from './web/model/weights.bin'
import { filterPipelines } from './web/reconstruct/filter'
import { openDevice } from './web/renderer/device'
import { pipelines } from './web/renderer/renderer'
import { Mesh, matte } from './web/scenes/mesh'
import { defaults, type Scene } from './web/scenes/scene'

// The espresso scene supplies its own geometry and draw loop. It uses the
// standard Radiance pipeline, without the physics demo or its dependencies.
export { Mesh, matte, defaults }
type Options = { scene: Scene; width: number; height: number; device?: GPUDevice }

export async function create(canvas: HTMLCanvasElement, options: Options) {
  const { width, height, scene } = options
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
    throw Error('Invalid dimensions')
  if (scene.environment && !scene.sky)
    throw Error('Provide scene.sky when environment lighting is enabled')
  if (!navigator.gpu) throw Error('WebGPU unavailable. Use a recent Chrome on localhost or HTTPS.')
  const context = canvas.getContext('webgpu')
  if (!context) throw Error('A fresh WebGPU canvas is required')
  const device = options.device ?? (await openDevice()).device
  const format = navigator.gpu.getPreferredCanvasFormat()
  canvas.width = width
  canvas.height = height
  context.configure({ device, format, alphaMode: 'opaque' })
  const spacing = 0.0625
  const network = compileNetwork(device, [Math.ceil(width / 2), Math.ceil(height / 2)], {
    ...TRAINED_GRAPH,
    half: true,
    weights: new Float32Array(weights.buffer),
  })
  try {
    const [tracer, filters, model] = await Promise.all([
      pipelines(device, format, spacing, 0.4, true, 0, 4, 0, false, 2, 32, false, 262144),
      network.then((net) =>
        filterPipelines(device, net, 16, false, 'reconnect/variance', 8, 0.4, 0, undefined, false),
      ),
      network,
    ])
    const loop = frameLoop(device, context, tracer, scene, { size: [width, height], stride: 2 }, filters)
    const state = loop.state
    state.method = 'filter'
    state.learned = state.stratified = state.coherent = state.glossyGuide = state.refine = true
    state.bounces = 4
    let disposed = false
    function draw(target?: GPUTextureView) {
      if (disposed) throw Error('Renderer already disposed')
      loop.draw({}, target)
    }
    const destroy = () => {
      if (disposed) return
      disposed = true
      loop.destroy()
      model.destroy()
      context.unconfigure()
      if (!options.device) device.destroy()
    }
    return { device, format, state, draw, destroy }
  } catch (error) {
    context.unconfigure()
    if (!options.device) device.destroy()
    throw error
  }
}
