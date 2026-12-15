import { makeRenderer } from './render.js'
import { rig } from './camera.js'

const $ = (id) => document.getElementById(id)
const canvas = document.querySelector('canvas')
const still = new URLSearchParams(location.search).has('still')
const defaults = {
  upscale: 'temporal',
  ratio: 1.5,
  sharpness: 0.48,
  denoise: true,
  megapixels: matchMedia('(pointer:coarse)').matches ? 1 : 2.56,
  ao: 0.78,
  flash: 1,
  ambient: 1.08,
  exposure: 0,
  grain: 0.34,
  wear: 1.14,
  clay: false,
  softness: 1.6,
  speed: 1,
}
const options = { ...defaults }
let paused = still || matchMedia('(prefers-reduced-motion:reduce)').matches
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
  const cam = rig(gfx.camera, canvas)
  gfx.device.lost.then(() => fail(Error('GPU connection lost. Reload to reconnect.')))
  gfx.device.addEventListener('uncapturederror', (e) => fail(e.error))
  function resize() {
    gfx.size(innerWidth, innerHeight)
  }
  resize()
  let resizing = 0
  addEventListener('resize', () => {
    cancelAnimationFrame(resizing)
    resizing = requestAnimationFrame(resize)
  })
  function updateControls() {
    for (const [name, value] of Object.entries(options)) {
      const input = $(name)
      if (input.type === 'checkbox') input.checked = value
      else input.value = value
      if (input.type === 'range') input.nextElementSibling.value = value.toFixed(2)
    }
    $('ratio').disabled = options.upscale === 'native'
    $('sharpness').disabled = ['native', 'bilinear'].includes(options.upscale)
    $('play').setAttribute('aria-label', paused ? 'Play' : 'Pause')
  }
  updateControls()
  for (const key of Object.keys(options)) {
    const input = $(key)
    input.addEventListener('input', () => {
      options[key] =
        input.type === 'checkbox' ? input.checked : key === 'upscale' ? input.value : Number(input.value)
      if (['upscale', 'denoise', 'ratio'].includes(key)) gfx.configure()
      if (key === 'megapixels') resize()
      if (key === 'clay') gfx.reset()
      updateControls()
    })
  }
  const toggle = (open) => {
    $('panel').hidden = !open
    $('settings').setAttribute('aria-expanded', String(open))
  }
  $('settings').onclick = () => toggle($('panel').hidden)
  canvas.addEventListener('pointerdown', () => toggle(false))
  function view(btn) {
    for (const el of document.querySelectorAll('[data-view]'))
      el.setAttribute('aria-pressed', String(btn === el))
    cam.select(btn.dataset.view)
    gfx.reset()
  }
  for (const el of document.querySelectorAll('[data-view]')) el.onclick = () => view(el)
  $('play').onclick = () => {
    paused = !paused
    updateControls()
  }
  $('reset').onclick = () => {
    Object.assign(options, defaults)
    resize()
    view(document.querySelector('[data-view=detail]'))
    updateControls()
  }
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') toggle(false)
    if (e.code === 'Space' && e.target === document.body) {
      e.preventDefault()
      $('play').click()
    }
  })
  // Keep a short settling window for temporal reconstruction when paused.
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
    document.body.dataset.ready = 'true'
    performance.mark('espresso-live')
    setTimeout(() => {
      $('opening')?.remove()
      performance.mark('espresso-fade-complete')
      live = true
      wake()
    }, 210)
  }
  const fpsStart = performance.now()
  function tick(now) {
    if (failed) return
    const dt = Math.min(0.067, (now - last) * 0.001)
    last = now
    if (live && (paused || !options.speed) && now > idleAt) {
      $('fps').textContent = 'Paused'
      requestAnimationFrame(loop)
      return
    }
    if (!paused && live) clock = (clock + dt * options.speed * 0.25) % 1
    cam.update(clock, dt)
    gfx.draw(clock * Math.PI * 2)
    if (!submitted && (gfx.ready() || now - fpsStart > 4500) && ++readyFrames >= 3) {
      submitted = true
      // Keep the opening pose fixed through the last blended frame. Wait
      // for actual draws, not a network event or just shader compilation.
      gfx.device.queue
        .onSubmittedWorkDone()
        .then(() => requestAnimationFrame(reveal))
        .catch(fail)
    }
    frames++
    if (now - fpsAt >= 500 || frames === 1) {
      if (now - fpsAt >= 500) {
        $('fps').textContent = Math.round((1000 * frames) / (now - fpsAt)) + ' fps'
        frames = 0
        fpsAt = now
      }
      const [w, h, x, y] = gfx.dimensions()
      $('pixels').textContent = w + ' × ' + h + ' → ' + x + ' × ' + y
      const status = gfx.active()
      $('panel').dataset.dispatches = status.dispatches
      $('panel').dataset.denoiser = String(status.denoiser)
      $('panel').dataset.reconstruction = String(status.upscaler)
    }
    requestAnimationFrame(loop)
  }
  function loop(now) {
    try {
      tick(now)
    } catch (e) {
      fail(e)
    }
  }
  requestAnimationFrame(loop)
}
main().catch(fail)
