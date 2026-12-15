export async function openDevice() {
  if (!navigator.gpu) throw new Error('WebGPU needs a recent browser on localhost or HTTPS.');
  const gpu = navigator.gpu;
  let adapter = await gpu.requestAdapter({powerPreference:'high-performance'});
  if (!adapter) {
    await new Promise(resolve=>setTimeout(resolve,600));
    adapter = await gpu.requestAdapter();
  }
  if (!adapter) throw new Error('No WebGPU adapter found.');
  const wanted: GPUFeatureName[] = ['timestamp-query','shader-f16'];
  const device = await adapter.requestDevice({
    requiredFeatures: wanted.filter(name => adapter.features.has(name)),
    requiredLimits: {
      maxStorageTexturesPerShaderStage: Math.min(8,adapter.limits.maxStorageTexturesPerShaderStage),
      maxStorageBuffersPerShaderStage: Math.min(10,adapter.limits.maxStorageBuffersPerShaderStage),
    }
  });
  const errors:string[]=[];
  device.addEventListener('uncapturederror',e=>{
    if(errors.length<8)errors.push(e.error.message);
    console.error(e.error.message);
  });
  device.lost.then(info => {
    if (info.reason !== 'destroyed') console.error('Device lost',info.message);
  });
  const info = adapter.info;
  return {device, gpu, description:{vendor:info.vendor,architecture:info.architecture,
    name:info.description,errors,fallback:info.isFallbackAdapter,features:[...device.features]}};
}

export function buffer(device: GPUDevice, label: string, size: number, usage =
                        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST) {
  return device.createBuffer({label,size:Math.max(16,size),usage});
}

export function texture(device: GPUDevice, label: string, size: [number,number],
                        format: GPUTextureFormat = 'rgba16float', raster = false, extra = 0) {
  const usage = extra | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC |
    (raster ? GPUTextureUsage.RENDER_ATTACHMENT : GPUTextureUsage.STORAGE_BINDING);
  return device.createTexture({label,size,format,usage});
}

export function group(device: GPUDevice, pipeline: GPURenderPipeline | GPUComputePipeline,
                      index: number, entries: Record<number, GPUBuffer | GPUTexture>) {
  return device.createBindGroup({
    layout:pipeline.getBindGroupLayout(index),
    entries:Object.entries(entries).map(([id,item]) => ({
      binding:Number(id), resource: 'createView' in item ? item.createView() : {buffer:item},
    })),
  });
}

export async function shader(device: GPUDevice, label: string, code: string) {
  const module = device.createShaderModule({label,code});
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter(m => m.type==='error');
  if (errors.length) {
    const lines = code.split('\n');
    throw new Error(label + '\n' + errors.map(e=>e.lineNum+': '+e.message+'\n'+lines[e.lineNum-1]).join('\n'));
  }
  return module;
}

export async function readBuffer(device: GPUDevice, src: GPUBuffer, size=src.size) {
  const dst = buffer(device,'readback',size,GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST);
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(src,0,dst,0,size);
  device.queue.submit([encoder.finish()]);
  await dst.mapAsync(GPUMapMode.READ);
  const data = dst.getMappedRange().slice(0);
  dst.destroy();
  return data;
}

export async function readTexture(device: GPUDevice, src: GPUTexture, bpp=8) {
  const tight = src.width*bpp;
  const bytesPerRow = Math.ceil(tight/256)*256;
  const dst = buffer(device,'texture readback',src.height*bytesPerRow,GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST);
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({texture:src},{buffer:dst,bytesPerRow},[src.width,src.height]);
  device.queue.submit([encoder.finish()]);
  await dst.mapAsync(GPUMapMode.READ);
  const data = new Uint8Array(dst.getMappedRange());
  const out = new Uint8Array(src.height*tight);
  for(let y=0;y<src.height;y++) out.set(data.subarray(y*bytesPerRow,y*bytesPerRow+tight),y*tight);
  dst.destroy();
  return out.buffer;
}
