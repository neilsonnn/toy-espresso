// Isolated, same-camera comparison. No changes to the production light rig.
// Each scene gets fresh GPU resources. Ignore shader compilation and warmup.
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { strict as assert } from 'node:assert'
const server = await createServer({
  cacheDir: 'work/benchmark-cache',
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 5188, hmr: false, open: false },
})
await server.listen()
let browser
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args: ['--enable-unsafe-webgpu', '--disable-background-networking', '--no-first-run'],
  })
  const url = server.resolvedUrls.local[0]
  const errors = []
  const rows = []
  // Reverse the order on the second pass to reduce clock and thermal bias.
  for (const count of [116, 16, 1, 1, 16, 116]) {
    const page = await browser.newPage({ viewport: { width: 720, height: 900 }, deviceScaleFactor: 1 })
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type())) console.log(m.text().slice(0, 480))
      if (m.type() === 'error') errors.push(m.text().slice(0, 280))
    })
    await page.route(url, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><link rel="icon" href="data:,"><canvas></canvas>',
      }),
    )
    await page.goto(url)
    const data = await page.evaluate(async (count) => {
      const { makeRenderer } = await import('/src/render.js')
      const { cycles } = await import('/src/stock.js')
      const { rig } = await import('/src/camera.js')
      const canvas = document.querySelector('canvas')
      const top = cycles.lights
        .slice()
        .sort((a, b) => b.watts - a.watts)
        .slice(0, count)
      cycles.lights = cycles.lights.filter((l) => top.includes(l))
      const options = {
        upscale: 'native',
        viewport: 100,
        megapixels: 2.56,
        network: 'balanced',
        denoise: true,
        strength: 1,
        samples: 64,
        bounces: cycles.max_bounces,
        spp: 4,
        flash: 1,
        ambient: 1,
        exposure: cycles.exposure,
        grain: 1,
        wear: 1,
        clay: false,
        softness: 28,
      }
      const gfx = await makeRenderer(canvas, options)
      const camera = rig(gfx.camera, canvas)
      const rows = []
      for (const [w, h] of [
        [720, 900],
        [360, 450],
      ]) {
        gfx.size(w, h)
        camera.update(0, 1)
        const times = []
        for (let i = -4; i < 10; i++) {
          gfx.reset()
          const start = performance.now()
          while (!(await gfx.draw(0))) await new Promise((r) => setTimeout(r, 10))
          if (i >= 0) times.push(performance.now() - start)
        }
        if (
          gfx.active().samples !== 4 ||
          !gfx.active().denoiser ||
          gfx.dimensions().join() !== [w, h, w, h].join()
        )
          throw Error('Unexpected render settings')
        rows.push({ lights: cycles.lights.length, w, h, times })
      }
      return rows
    }, count)
    await page.close()
    assert.deepEqual(errors, [])
    rows.push(...data)
    console.log(
      'Lights',
      count,
      'mean ms',
      ...data.map((d) => Math.round(d.times.reduce((s, x) => s + x, 0) / d.times.length)),
    )
  }
  for (const n of [116, 16, 1])
    for (const width of [720, 360]) {
      const a = rows
        .filter((r) => r.lights === n && r.w === width)
        .flatMap((r) => r.times)
        .sort((a, b) => a - b)
      console.log({ lights: n, width, frames: a.length, medianMs: +((a[9] + a[10]) / 2).toFixed(1) })
    }
} finally {
  await browser?.close()
  await server.close()
}
