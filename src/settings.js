import GUI from 'three/addons/libs/lil-gui.module.min.js'

// The controls share the renderer state with the keyboard and the two corner buttons.
export function settings(container, options, { localKit, mobile, change, reset }) {
  const gui = new GUI({ container, title: 'Render settings' })
  const fields = {}
  function field(folder, key, label, ...range) {
    const control = folder.add(options, key, ...range).name(label)
    control.onChange(() => change(key))
    const input = control.$input || control.$select
    input.id = key
    fields[key] = control
    return control
  }
  field(gui, 'play', 'Play')
  field(gui, 'view', 'Camera', { Detail: 'detail', Pour: 'pour', Wide: 'whole' })
  field(gui, 'viewport', 'Viewport (%)', 25, 100, 5)
  field(gui, 'megapixels', 'Output limit', { '1 MP': 1, '2.56 MP': 2.56, '4.2 MP': 4.2, '8.3 MP': 8.3 })
  if (localKit) field(gui, 'radiance', 'Radiance renderer')
  field(gui, 'denoise', 'Denoiser')
  field(gui, 'compare', 'Compare')

  const motion = gui.addFolder('Motion').close()
  field(motion, 'orbit', 'Camera orbit')
  field(motion, 'speed', 'Playback speed', 0.1, 2, 0.05)

  const tracing = gui.addFolder('Path tracing').close()
  field(tracing, 'radianceSpp', 'Live samples', [1, 2, 4, 8])
  field(tracing, 'refine', 'Refine when still')
  field(tracing, 'spp', 'Samples / frame', [1, 2, 4, 8])
  field(tracing, 'network', 'OIDN network', { Fast: 'fast', Balanced: 'balanced' })
  field(tracing, 'strength', 'Denoise mix', 0, 1, 0.01)
  field(tracing, 'bounces', 'Path bounces', [2, 3, 4, 6, 8, 12])
  field(tracing, 'samples', 'Paused samples', [8, 16, 32, 64, 128, 256])

  const scaling = gui.addFolder('Upscaling').close()
  field(scaling, 'upscale', 'Mode', {
    Native: 'native',
    Temporal: 'temporal',
    Spatial: 'spatial',
    Bilinear: 'bilinear',
  })
  field(scaling, 'ratio', 'Render scale', {
    '100%': 1,
    '80%': 1.25,
    '67%': 1.5,
    '59%': 1.7,
    '50%': 2,
    '33%': 3,
  })
  field(scaling, 'sharpness', 'Sharpness', 0, 1, 0.01)

  const lighting = gui.addFolder('Lighting & finish').close()
  field(lighting, 'softness', 'Flash width (mm)', 10, 120, 1)
  field(lighting, 'flash', 'Flash', 0, 2.5, 0.01)
  field(lighting, 'ambient', 'Environment', 0, 3, 0.01)
  field(lighting, 'exposure', 'Exposure', -4, 2, 0.001)
  field(lighting, 'wear', 'Steel wear', 0, 3, 0.01)
  field(lighting, 'grain', 'Film grain', 0, 2, 0.01)
  field(lighting, 'clay', 'Clay study')
  gui.add({ reset }, 'reset').name('Reset settings').$button.id = 'reset'

  return function sync() {
    const { radiance, denoise, compare, refine, upscale } = options
    for (const control of Object.values(fields)) control.updateDisplay()
    fields.viewport.show(!mobile.matches)
    fields.megapixels.show(mobile.matches)
    for (const key of ['spp', 'network', 'strength', 'wear', 'grain', 'clay'])
      fields[key].show(!radiance)
    scaling.show(!radiance)
    fields.radianceSpp.show(radiance)
    fields.refine.show(radiance).enable(denoise && !compare)
    fields.samples.enable(!radiance || (refine && denoise && !compare))
    fields.compare.enable(denoise)
    fields.network.enable(denoise)
    fields.strength.enable(denoise)
    fields.ratio.enable(upscale !== 'native')
    fields.sharpness.enable(['spatial', 'temporal'].includes(upscale))
  }
}
