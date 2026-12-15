import { radianceRenderer } from './radiance.js'
import { defaultScale, frameSize, initialScale } from './viewport.js'
import { rig } from './camera.js'

const $ = (id) => document.getElementById(id)
const canvas = document.querySelector('canvas')
const params = new URLSearchParams(location.search)
const mobile = matchMedia('(pointer: coarse) and (hover: none)')
const defaults = {
  play: !params.has('still'),
  orbit: true,
  view: 'detail',
  viewport: defaultScale,
  compare: false,
  radianceSpp: 1,
  refine: true,
  denoise: true,
  megapixels: 1,
  samples: 64,
  bounces: 8,
  flash: 2,
  ambient: 1,
  exposure: -2,
  softness: 28,
  speed: 1,
}
const options = {
  ...defaults,
  viewport: initialScale(params),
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
  if (options.viewport === defaults.viewport) url.searchParams.delete('viewport')
  else url.searchParams.set('viewport', options.viewport)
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
  if (!navigator.gpu) throw Error('WebGPU unavailable. Open in Chrome on HTTPS or localhost.')
  const gfx = radianceRenderer(canvas, options)
  let resizeUntil = 0
  addEventListener('pagehide', (e) => {
    if (!e.persisted) gfx.dispose()
  })
  const cam = rig(gfx.camera, canvas)
  function resize() {
    const frame = layout()
    gfx.size(frame.width, frame.height, mobile.matches)
  }
  resize()
  mobile.addEventListener('change', () => {
    updateControls()
    resize()
    wake()
  })
  let resizing = 0
  addEventListener('resize', () => {
    resizeUntil = performance.now() + 160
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
    if (key === 'denoise' && !options.denoise) {
      options.compare = false
      restoreRaw = false
    }
    if (key === 'compare') {
      if (options.compare) restoreRaw = !options.denoise
      options.denoise = options.compare || !restoreRaw
    }
    if (key === 'view') cam.select(options.view)
    gfx.reset()
    if (key === 'viewport') saveView()
    if (key === 'megapixels' || key === 'viewport') resize()
    wake()
    updateControls()
  }
  function flip(key) {
    options[key] = !options[key]
    change(key)
  }
  function reset() {
    $('kitNotice').textContent = ''
    Object.assign(options, defaults)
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
        syncGui = settings($('gui'), options, { mobile, change, reset })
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
      if (e.code === 'KeyD') flip('denoise')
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
    const done = gfx.settled()
    if (live && !options.play && now > idleAt && done) {
      frames = 0
      fpsAt = now
      $('fps').textContent = 'Paused'
      requestAnimationFrame(loop)
      return
    }
    if (live && options.play) {
      const step = (dt * options.speed) / 4
      clock = (clock + step) % 1
      if (options.orbit) orbitClock = (orbitClock + step) % 1
    }
    cam.update(orbitClock, dt)
    if (now < resizeUntil) return requestAnimationFrame(loop)
    const stats = await gfx.draw(clock * Math.PI * 2)
    if (!stats) return requestAnimationFrame(loop)
    panel.dataset.renderer = 'radiance'
    $('sampleCount').textContent = 'Radiance · ' + stats.status
    panel.dataset.samples = stats.samples
    panel.dataset.renders = stats.renders
    panel.dataset.denoiser = String(stats.denoiser)
    if (!submitted && ++readyFrames >= 2) {
      submitted = true
      requestAnimationFrame(reveal)
    }
    frames++
    if (now - fpsAt >= 500) {
      $('fps').textContent = Math.round((1000 * frames) / (now - fpsAt)) + ' fps'
      frames = 0
      fpsAt = now
    }
    const pixels = stats.width + ' × ' + stats.height
    $('pixels').textContent = mobile.matches ? pixels : '4:5 · ' + pixels + ' · 1×'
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
