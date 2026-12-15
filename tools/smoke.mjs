import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
mkdirSync('work', { recursive: true })
const url = process.env.URL || 'http://127.0.0.1:5173/'
const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  args: ['--enable-unsafe-webgpu', '--disable-background-networking', '--no-first-run'],
})
const problems = []
async function check(mobile) {
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1480, height: 900 }
  const page = await browser.newPage({
    viewport,
    deviceScaleFactor: 2,
    hasTouch: mobile,
    isMobile: mobile,
  })
  page.setDefaultTimeout(40000)
  const snapshot = (key) => page.screenshot({ path: 'work/' + key + '.png', scale: 'css' })
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text().slice(0, 400))
    if (['error', 'warning'].includes(m.type()) && problems.length <= 3)
      console.log(m.type(), m.text().slice(0, 250))
  })
  const status = () => page.locator('#panel').evaluate((el) => ({ ...el.dataset }))
  async function settled(width, height, samples = 64, after = 0) {
    await page.waitForFunction(
      ({ width, height, samples, after, mobile }) => {
        const d = document.querySelector('#panel').dataset,
          c = document.querySelector('canvas')
        return (
          (mobile || document.getElementById('pixels').textContent.includes(width + ' × ' + height)) &&
          c.clientWidth === width &&
          c.clientHeight === height &&
          (mobile || (c.width === width && c.height === height)) &&
          +d.samples === samples &&
          +d.renders > after
        )
      },
      { width, height, samples, after, mobile },
    )
    const dims = await page.locator('canvas').boundingBox()
    assert.ok(Math.abs(dims.x - (page.viewportSize().width - width) / 2) <= 0.5)
    assert.ok(Math.abs(dims.y - (page.viewportSize().height - height) / 2) <= 0.5)
    console.log(mobile ? 'Mobile' : 'Desktop', dims, await page.textContent('#pixels'))
    assert.deepEqual(problems, [])
  }
  await page.goto(url + '?still&radiance=0' + (mobile ? '&viewport=50' : ''))
  await page.waitForSelector('body[data-ready]', { state: 'attached' })
  await page.waitForSelector('#opening', { state: 'detached' })
  await settled(mobile ? 390 : 720, mobile ? 844 : 900)
  const state = await status()
  assert.equal(state.denoiser, 'true')
  assert.equal(state.reconstruction, 'false')
  assert.ok(+state.dispatches > 0)
  const resources = await page.evaluate(() =>
    performance.getEntriesByType('resource').map((a) => a.name.split('/').pop()),
  )
  assert.deepEqual(
    resources.filter((r) => /^(radiance-)?(phone|portrait|wide)\.webp$/.test(r)),
    [mobile ? 'phone.webp' : 'portrait.webp'],
  )
  assert.ok(
    resources.includes('linea.mesh') &&
      resources.includes('studio.webp') &&
      resources.includes('rt_hdr_calb_cnrm.tza'),
  )
  await snapshot(mobile ? 'phone-ui' : 'desktop-ui')
  assert.deepEqual(
    await page.locator('button:visible').evaluateAll((buttons) => buttons.map((b) => b.id)),
    ['split', 'settings'],
  )
  assert.ok(!resources.some((file) => file.startsWith('settings-')))
  await page.click('#split')
  await page.waitForFunction(() =>
    document.getElementById('sampleCount').textContent.includes('Raw left'),
  )
  assert.equal(await page.getAttribute('#split', 'aria-pressed'), 'true')
  assert.ok(await page.isHidden('#panel'))
  await page.click('#split')
  await page.click('#settings')
  await page.waitForSelector('#panel .lil-gui')
  const kitAvailable = (await page.getAttribute('html', 'data-default-renderer')) === 'radiance'
  assert.equal(await page.locator('#radiance').isVisible(), kitAvailable)
  assert.equal(await page.locator('#viewport').isVisible(), !mobile)
  assert.equal(await page.locator('#megapixels').isVisible(), mobile)
  if (mobile) {
    await snapshot('phone-settings')
    await page.click('#settings')
    await page.setViewportSize({ width: 844, height: 390 })
    await settled(844, 390, 64, +state.renders)
    await snapshot('phone-landscape')
    await page.close()
    return
  }
  await page.fill('#viewport', '50')
  await page.press('#viewport', 'Enter')
  await settled(360, 450, 64, +state.renders)
  assert.equal(new URL(page.url()).searchParams.get('viewport'), '50')
  await snapshot('desktop-half')
  await page.click('#denoise')
  await page.waitForSelector('#panel[data-denoiser=false]')
  const raw = await status()
  await page.click('#denoise')
  await page.waitForSelector('#panel[data-denoiser=true]')
  assert.equal(raw.renders, (await status()).renders)
  await page.getByRole('button', { name: 'Path tracing' }).click()
  await page.selectOption('#samples', '8')
  await settled(360, 450, 8, +raw.renders)
  const oldModel = +(await status()).renders
  await page.selectOption('#network', { label: 'Fast' })
  await settled(360, 450, 8, oldModel)
  await page.waitForFunction(() => document.getElementById('sampleCount').textContent.includes('fast'))
  await page.getByRole('button', { name: 'Path tracing' }).click()
  await page.getByRole('button', { name: 'Upscaling' }).click()
  for (const mode of ['spatial', 'bilinear', 'temporal', 'native']) {
    const before = +(await status()).renders
    await page.selectOption('#upscale', { label: mode[0].toUpperCase() + mode.slice(1) })
    await settled(360, 450, 8, before)
    const reconstructed = ['spatial', 'temporal'].includes(mode)
    await page.waitForFunction(
      (value) => document.querySelector('#panel').dataset.reconstruction === value,
      String(reconstructed),
    )
    assert.match(
      await page.textContent('#pixels'),
      mode === 'native' ? /360 × 450 · 1×/ : /240 × 300 → 360 × 450/,
    )
  }
  await page.click('#play')
  await page.waitForFunction(
    () =>
      document.getElementById('play').checked &&
      document.querySelector('#panel').dataset.samples === '4',
  )
  await page.click('#play')
  await page.selectOption('#view', { label: 'Pour' })
  await page.keyboard.press('Escape')
  await page.waitForSelector('#panel', { state: 'hidden' })
  await page.waitForTimeout(850)
  await settled(360, 450, 8)
  await snapshot('pour')
  await page.setViewportSize({ width: 799, height: 683 })
  await settled(272, 340, 8)
  await page.click('#settings')
  await page.click('#reset')
  await settled(544, 680)
  assert.equal(new URL(page.url()).searchParams.has('viewport'), false)
  await page.close()
}
try {
  await check(false)
  await check(true)
  assert.deepEqual(problems, [])
} finally {
  await browser.close()
}
