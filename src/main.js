import { cycles } from './stock.js'
import { makeRenderer } from './render.js'
import { frameSize, initialScale } from './viewport.js'
import { rig } from './camera.js'

const $ = (id) => document.getElementById(id)
const canvas = document.querySelector('canvas')
const params = new URLSearchParams(location.search)
const mobile = matchMedia('(pointer: coarse) and (hover: none)')
const defaults = {
  play: !params.has('still'),
  orbit: true,
  view: 'detail',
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
    resizeUntil = 0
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
    updateControls()
    resize()
    wake()
  })
  let resizing = 0
  addEventListener('resize', () => {
    cancelAnimationFrame(resizing)
    resizing = requestAnimationFrame(resize)
  })
  let syncGui, guiLoading
  const panel = $('panel')
  const gear = $('settings')
  const split = $('split')
  function updateControls() {
    split.setAttribute('aria-pressed', String(options.compare))
    panel.dataset.playing = String(options.play)
    syncGui?.()
  }
  let restoreRaw = false
  function change(key) {
    if (['upscale', 'ratio', 'spp'].includes(key)) gfx.configure()
    if (key === 'denoise' && !options.denoise) {
      options.compare = false
      restoreRaw = false
    }
    if (key === 'compare') {
      if (options.compare) restoreRaw = !options.denoise
      options.denoise = options.compare || !restoreRaw
    }
    if (key === 'view') cam.select(options.view)
    if (key === 'radiance') {
      $('kitNotice').textContent = ''
      if (!options.radiance) kit?.hide()
      saveView()
    }
    if (options.radiance) kit?.reset()
    if (key === 'viewport') {
      options.upscale = 'native'
      saveView()
    }
    if (key === 'megapixels' || key === 'viewport') resize()
    if (['clay', 'bounces', 'network', 'samples', 'view'].includes(key)) gfx.reset()
    wake()
    updateControls()
  }
  function flip(key) {
    options[key] = !options[key]
    change(key)
  }
  function reset() {
    $('kitNotice').textContent = ''
    Object.assign(options, defaults, { radiance: options.radiance })
    restoreRaw = false
    clock = orbitClock = 0
    saveView()
    resize()
    change('view')
  }
  function toggle(open) {
    gear.setAttribute('aria-expanded', String(open))
    panel.hidden = !open
    if (!open || syncGui || guiLoading) return
    guiLoading = import('./settings.js')
      .then(({ settings }) => {
        syncGui = settings($('gui'), options, { localKit: defaults.radiance, mobile, change, reset })
        syncGui()
      })
      .catch((error) => {
        guiLoading = null
        console.error(error)
        $('kitNotice').textContent = 'Could not load settings. Reopen to retry.'
      })
  }
  updateControls()
  gear.onclick = () => toggle(panel.hidden)
  split.onclick = () => flip('compare')
  document.addEventListener('pointerdown', (e) => {
    if (!panel.hidden && !$('ui').contains(e.target)) toggle(false)
  })
  addEventListener(
    'keydown',
    (e) => {
      if (e.code === 'Escape' && !panel.hidden) {
        toggle(false)
        gear.focus({ preventScroll: true })
        return
      }
      if (
        e.repeat ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.target.matches('select,textarea,input:not([type=checkbox]),[contenteditable]')
      )
        return
      if (e.code === 'KeyR' && defaults.radiance) flip('radiance')
      else if (e.code === 'KeyD') flip('denoise')
      else if (e.code === 'Space' && e.target === document.body) flip('play')
      else return
      e.preventDefault()
    },
    { capture: true },
  )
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
    orbitClock = 0,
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
    if (live && !options.play && now > idleAt && done) {
      frames = 0
      fpsAt = now
      $('fps').textContent = options.radiance ? 'Paused' : gfx.active().samples + ' spp'
      requestAnimationFrame(loop)
      return
    }
    if (live && options.play) {
      const step = (dt * options.speed) / 4
      clock = (clock + step) % 1
      if (options.orbit) orbitClock = (orbitClock + step) % 1
    }
    cam.update(orbitClock, dt)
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
        $('kitNotice').textContent = ''
        alternate = true
      } catch (error) {
        console.warn('Radiance', error)
        kit?.dispose()
        kit = null
        options.radiance = false
        $('kitNotice').textContent = error.message || 'Radiance could not start. Using Three.js.'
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
    if (panel.dataset.renderer !== (alternate ? 'radiance' : 'three')) {
      fpsAt = performance.now()
      frames = 0
      $('fps').textContent = ''
    }
    panel.dataset.renderer = alternate ? 'radiance' : 'three'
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
    panel.dataset.samples = stats.samples
    panel.dataset.renders = stats.renders
    panel.dataset.dispatches = stats.dispatches ?? 0
    panel.dataset.denoiser = String(stats.denoiser)
    panel.dataset.reconstruction = String(!!stats.upscaler)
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
