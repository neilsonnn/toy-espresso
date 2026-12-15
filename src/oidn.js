import { Denoiser } from 'denoiser'
import { WgslRuntime } from 'denoiser/wgsl'
import { StorageTexture, HalfFloatType } from 'three/webgpu'

// The path tracer keeps running means in three r32uint array layers.
// pmndrs expects [0,1] linear albedo and signed normals, all on the same device.
const unpack = `
@group(0) @binding(0) var aux: texture_2d_array<u32>;
@group(0) @binding(1) var albedo: texture_storage_2d<rgba16float,write>;
@group(0) @binding(2) var normal: texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,8)
fn guides(@builtin(global_invocation_id) id: vec3u){
 let p=id.xy;
 if(any(p>=textureDimensions(aux))){return;}
 let rg=unpack2x16float(textureLoad(aux,p,0,0).r);
 let bz=unpack2x16float(textureLoad(aux,p,1,0).r);
 let xy=unpack2x16float(textureLoad(aux,p,2,0).r);
 textureStore(albedo,p,vec4f(clamp(vec3f(rg,bz.x),vec3f(0.),vec3f(1.)),1.));
 textureStore(normal,p,vec4f(vec3f(xy,bz.y)*2.-1.,1.));
}`

// The factory preloads an unused LDR model. Use the protected constructor
// so denoiseTextures loads just the requested guided HDR model.
class GuidedOIDN extends Denoiser {
  constructor(opts) {
    super(opts)
  }
}

export function createFilter(renderer) {
  const device = renderer.backend.device
  const pipeline = device.createComputePipeline({
    label: 'Path tracing • split auxiliary buffers',
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: unpack }), entryPoint: 'guides' },
  })
  const output = new StorageTexture(1, 1)
  output.type = HalfFloatType
  output.generateMipmaps = false
  const texture = (t) => renderer.backend.get(t).texture
  let albedo, normal, net, model
  function buffer(width, height) {
    return device.createTexture({
      size: [width, height],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    })
  }
  async function run(color, aux, quality) {
    const { width, height } = color
    if (!albedo || width !== albedo.width || height !== albedo.height) {
      albedo?.destroy()
      normal?.destroy()
      albedo = buffer(width, height)
      normal = buffer(width, height)
      output.setSize(width, height)
      renderer.initTexture(output)
    }
    if (model !== quality) {
      await net?.dispose()
      net = new GuidedOIDN({
        precision: 'fp16',
        quality,
        device,
        runtime: new WgslRuntime({ device, tzaUrl: './oidn' }),
        maxRunPixels: 1024 * 1024,
        batch: 1,
      })
      model = quality
    }
    const bindings = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [texture(aux), albedo, normal].map((t, binding) => ({
        binding,
        resource: t.createView(),
      })),
    })
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, bindings)
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8))
    pass.end()
    device.queue.submit([encoder.finish()])
    await net.denoiseTextures({
      color: texture(color),
      albedo,
      normal,
      hdr: true,
      output: texture(output),
      transfer: 'linear',
    })
    return output
  }
  return { output, run }
}
