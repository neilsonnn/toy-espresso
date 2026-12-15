import { cycles } from './stock.js'
import { makeRenderer } from './render.js'
import { frameSize, initialScale } from './viewport.js'
import { rig } from './camera.js'

const $ = (id) => document.getElementById(id)
const canvas = document.querySelector('canvas')
const params = new URLSearchParams(location.search)
const mobile = matchMedia('(pointer: coarse) and (hover: none)')
const defaults = {
  viewport: 100,
  radiance: document.documentElement.dataset.defaultRenderer === 'radiance',
  compare: false,
  radianceSpp: 1,
  refine: true,
  upscale: 'native',
  ratio: 1.5,
  sharpness: 0.66,
  denoise: true,
  megapixels: 1,
  network: 'balanced',
  strength: 1,
  samples: cycles.samples,
  bounces: cycles.max_bounces,
  spp: 4,
  flash: 1,
  ambient: 1,
  exposure: cycles.exposure,
  grain: 1,
  wear: 1,
  clay: false,
  softness: 28,
  speed: 1,
}
const options = {
  ...defaults,
  viewport: initialScale(params),
  radiance: document.documentElement.dataset.openingRenderer === 'radiance',
}
const stage = $('stage')
function layout() {
  const frame = frameSize(innerWidth, innerHeight, options.viewport, mobile.matches)
  stage.style.width = frame.width + 'px'
  stage.style.height = frame.height + 'px'
  // Snap the origin to whole CSS pixels as well as the image dimensions.
  stage.style.marginLeft = Math.floor((innerWidth - frame.width) / 2) + 'px'
  stage.style.marginTop = Math.floor((innerHeight - frame.height) / 2) + 'px'
  // Keep the slider under the pointer while the stage changes size.
  document.body.classList.toggle('side-panel', !mobile.matches && innerWidth >= 1080)
  return frame
}
function saveView() {
  const url = new URL(location.href)
  if (options.viewport === 100) url.searchParams.delete('viewport')
  else url.searchParams.set('viewport', options.viewport)
  if (options.radiance === defaults.radiance) url.searchParams.delete('radiance')
  else url.searchParams.set('radiance', options.radiance ? '1' : '0')
  history.replaceState(history.state, '', url)
}
layout()
let paused = !params.has('play') || params.has('still')
let failed = false
function fail(e) {
  if (failed) return
  failed = true
  console.error(e)
  $('error').textContent = e.message || 'Rendering stopped. Reload to retry.'
  $('ui').hidden = true
  document.body.dataset.failed = 'true'
}

async function main() {
  const gfx = await makeRenderer(canvas, options)
  let kit,
    resizeUntil = 0,
    noteTimer
  function notice(message, pending = false) {
    clearTimeout(noteTimer)
    $('rendererName').textContent = message
    if (!pending) noteTimer = setTimeout(() => ($('rendererName').textContent = ''), 1600)
  }
  addEventListener('pagehide', (e) => {
    if (!e.persisted) kit?.dispose()
  })
  const cam = rig(gfx.camera, canvas)
  gfx.device.lost.then(() => fail(Error('GPU connection lost. Reload to reconnect.')))
  gfx.device.addEventListener('uncapturederror', (e) => fail(e.error))
  function resize() {
    const frame = layout()
    gfx.size(frame.width, frame.height, mobile.matches)
    if (kit) {
      kit.reset()
      resizeUntil = performance.now() + 160
    }
  }
  resize()
  mobile.addEventListener('change', () => {
    resize()
    wake()
  })
  let resizing = 0
  addEventListener('resize', () => {
    cancelAnimationFrame(resizing)
    resizing = requestAnimationFrame(resize)
  })
  // A public build has no kit to load, even when a shared URL requests it.
  $('radiance').disabled = !defaults.radiance
  function updateControls() {
    for (const [name, value] of Object.entries(options)) {
      const input = $(name)
      if (input.type === 'checkbox') input.checked = value
      else input.value = value
      if (input.type === 'range')
        input.nextElementSibling.value = name === 'viewport' ? value + '%' : value.toFixed(2)
    }
    $('panel').toggleAttribute('data-kit', options.radiance)
    $('compare').disabled = !options.denoise
    $('refine').disabled = !options.denoise || options.compare
    $('samples').disabled = options.radiance && ($('refine').disabled || !options.refine)
    $('network').disabled = $('strength').disabled = !options.denoise
    $('ratio').disabled = options.upscale === 'native'
    $('sharpness').disabled = ['native', 'bilinear'].includes(options.upscale)
    $('play').setAttribute('aria-label', paused ? 'Play' : 'Pause')
  }
  updateControls()
  for (const key of Object.keys(options)) {
    const input = $(key)
    input.addEventListener('input', () => {
      options[key] =
        input.type === 'checkbox'
          ? input.checked
          : ['upscale', 'network'].includes(key)
            ? input.value
            : Number(input.value)
      if (['upscale', 'ratio', 'spp'].includes(key)) gfx.configure()
      if (key === 'denoise') {
        if (!options.denoise) options.compare = false
        notice(options.denoise ? 'Denoiser on' : 'Denoiser off')
      }
      if (key === 'radiance') {
        $('kitNotice').textContent = ''
        if (!options.radiance) kit?.hide()
        notice(options.radiance ? 'Preparing Radiance…' : 'Three.js · Path tracer', options.radiance)
        saveView()
      }
      if (options.radiance) kit?.reset()
      if (key === 'viewport') {
        options.upscale = 'native'
        saveView()
      }
      if (key === 'megapixels' || key === 'viewport') resize()
      if (['clay', 'bounces', 'network', 'samples'].includes(key)) gfx.reset()
      wake()
      updateControls()
    })
  }
  const toggle = (open) => {
    $('panel').hidden = !open
    $('settings').setAttribute('aria-expanded', String(open))
  }
  $('settings').onclick = () => toggle($('panel').hidden)
  document.addEventListener('pointerdown', (e) => {
    if (!$('ui').contains(e.target)) toggle(false)
  })
  function view(btn) {
    for (const el of document.querySelectorAll('[data-view]'))
      el.setAttribute('aria-pressed', String(btn === el))
    kit?.reset()
    cam.select(btn.dataset.view)
    gfx.reset()
  }
  for (const el of document.querySelectorAll('[data-view]')) el.onclick = () => view(el)
  $('play').onclick = () => {
    paused = !paused
    updateControls()
  }
  $('reset').onclick = () => {
    kit?.hide()
    notice('')
    $('kitNotice').textContent = ''
    Object.assign(options, defaults, { radiance: options.radiance })
    saveView()
    resize()
    view(document.querySelector('[data-view=detail]'))
    updateControls()
  }
  addEventListener('keydown', (e) => {
    if (
      (e.code === 'KeyR' || e.code === 'KeyD') &&
      !e.repeat &&
      !(e.altKey || e.ctrlKey || e.metaKey) &&
      !e.target.matches('select,textarea,[contenteditable]')
    ) {
      e.preventDefault()
      $(e.code === 'KeyR' ? 'radiance' : 'denoise').click()
      return
    }
    if (e.key === 'Escape') toggle(false)
    if (e.code === 'Space' && e.target === document.body) {
      e.preventDefault()
      $('play').click()
    }
  })
  // After the last input, let the camera ease into place and trace to the sample limit.
  let idleAt = Infinity
  function wake() {
    idleAt = performance.now() + 1200
  }
  for (const event of ['pointerdown', 'wheel', 'dblclick', 'input', 'click', 'resize']) {
    addEventListener(event, wake, { passive: true })
  }
  canvas.addEventListener('pointermove', (e) => {
    if (e.buttons) wake()
  })
  let frames = 0,
    last = 0,
    clock = 0,
    fpsAt = 0,
    live = false,
    submitted = false,
    readyFrames = 0
  function reveal() {
    if (failed) return
    $('loading').classList.add('complete')
    performance.mark('espresso-live')
    setTimeout(() => {
      if (failed) return
      dispatchEvent(new Event('espresso-ready'))
      document.body.dataset.ready = 'true'
      setTimeout(() => {
        $('opening')?.remove()
        $('loading')?.remove()
        performance.mark('espresso-fade-complete')
        live = true
        wake()
      }, 250)
    }, 100)
  }
  const fpsStart = performance.now()
  fpsAt = fpsStart
  async function tick(now) {
    if (failed) return
    const dt = Math.min(0.25, (now - last) * 0.001)
    last = now
    const done = options.radiance ? kit?.settled() : gfx.active().samples >= options.samples
    if (live && (paused || !options.speed) && now > idleAt && done) {
      frames = 0
      fpsAt = now
      $('fps').textContent = options.radiance ? 'Paused' : gfx.active().samples + ' spp'
      requestAnimationFrame(loop)
      return
    }
    if (!paused && live) clock = (clock + dt * options.speed * 0.25) % 1
    cam.update(clock, dt)
    let stats,
      alternate = false
    if (options.radiance) {
      if (now < resizeUntil) {
        requestAnimationFrame(loop)
        return
      }
      if (!kit?.active()) $('kitNotice').textContent = 'Preparing Radiance…'
      try {
        if (!kit) kit = (await import('./radiance.js')).radianceRenderer(gfx, options, stage)
        stats = await kit.draw(clock * Math.PI * 2)
        if (!stats) {
          requestAnimationFrame(loop)
          return
        }
        if (live && $('kitNotice').textContent) notice('Radiance · ' + stats.status)
        $('kitNotice').textContent = ''
        alternate = true
      } catch (error) {
        console.warn('Radiance', error)
        kit?.dispose()
        kit = null
        options.radiance = false
        $('kitNotice').textContent = error.message || 'Radiance could not start. Using Three.js.'
        notice('Radiance unavailable · Three.js active')
        updateControls()
        saveView()
        wake()
        requestAnimationFrame(loop)
        return
      }
    } else {
      if (!(await gfx.draw(clock * Math.PI * 2))) {
        requestAnimationFrame(loop)
        return
      }
      stats = gfx.active()
    }
    if ($('panel').dataset.renderer !== (alternate ? 'radiance' : 'three')) {
      fpsAt = performance.now()
      frames = 0
      $('fps').textContent = ''
    }
    $('panel').dataset.renderer = alternate ? 'radiance' : 'three'
    $('sampleCount').textContent = alternate
      ? 'Radiance · ' + stats.status
      : 'Path traced · ' +
        stats.samples +
        ' spp' +
        (stats.denoiser
          ? options.compare
            ? ' · Raw left · OIDN right'
            : ' · OIDN ' + options.network
          : ' · Raw')
    $('panel').dataset.samples = stats.samples
    $('panel').dataset.renders = stats.renders
    $('panel').dataset.dispatches = stats.dispatches ?? 0
    $('panel').dataset.denoiser = String(stats.denoiser)
    $('panel').dataset.reconstruction = String(!!stats.upscaler)
    if (!submitted && (alternate || gfx.ready() || now - fpsStart > 4500) && ++readyFrames >= 2) {
      submitted = true
      // Keep the opening pose fixed through the last blended frame. Wait
      // for actual draws, not a network event or just shader compilation.
      gfx.device.queue
        .onSubmittedWorkDone()
        .then(() => requestAnimationFrame(reveal))
        .catch(fail)
    }
    frames++
    if (now - fpsAt >= 500) {
      $('fps').textContent = Math.round((1000 * frames) / (now - fpsAt)) + ' fps'
      frames = 0
      fpsAt = now
    }
    const [w, h, x, y] = alternate
      ? [stats.width, stats.height, stats.width, stats.height]
      : gfx.dimensions()
    const pixels = w + ' × ' + h
    $('pixels').textContent =
      w === x && h === y
        ? mobile.matches
          ? pixels
          : '4:5 · ' + pixels + ' · 1×'
        : pixels + ' → ' + x + ' × ' + y
    requestAnimationFrame(loop)
  }
  async function loop(now) {
    try {
      await tick(now)
    } catch (e) {
      fail(e)
    }
  }
  requestAnimationFrame(loop)
}
main().catch(fail)
