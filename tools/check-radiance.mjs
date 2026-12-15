import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'
mkdirSync('work', { recursive: true })
const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  args: ['--enable-unsafe-webgpu', '--disable-background-networking', '--no-first-run'],
})
const url = process.env.URL || 'http://127.0.0.1:4173/'
const errors = []
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 810 }, deviceScaleFactor: 2 })
  page.setDefaultTimeout(40000)
  let loads = 0
  page.on('console', (m) => {
    if (m.type() === 'error') {
      errors.push(m.text().slice(0, 150))
      if (errors.length < 3) console.error(errors.at(-1))
    }
  })
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (r.url().endsWith('/radiance.js') && r.resourceType() === 'script' && !r.url().includes('/src/'))
      loads++
  })
  const status = async () =>
    page.locator('#panel').evaluate((p) => ({
      ...p.dataset,
      label: document.querySelector('#sampleCount').textContent,
      pixels: document.querySelector('#pixels').textContent,
    }))
  const snapshot = async (key) =>
    page.screenshot({ path: 'work/radiance-' + key + '.png', scale: 'css' })
  const engine = async (id) => {
    await page.waitForSelector('#panel[data-renderer=' + id + ']', { state: 'attached' })
    assert.equal(await page.locator('.radiance-frame').isVisible(), id === 'radiance')
    console.log(await status())
  }
  // Hold the scene download until the poster and progress line are visible.
  let release
  const waitForPoster = new Promise((resolve) => {
    release = resolve
  })
  await page.route(
    '**/linea.mesh',
    async (route) => {
      await waitForPoster
      await route.continue()
    },
    { times: 1 },
  )
  await page.goto(url + '?viewport=50', { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#loading.running')
  await page.locator('#opening').evaluate((img) => img.decode())
  assert.equal(await page.getAttribute('#opening', 'src'), './radiance-portrait.webp')
  const bar = await page.locator('#loading').boundingBox()
  assert.deepEqual(bar, { x: 0, y: 809, width: 1400, height: 1 })
  assert.equal(
    await page.locator('#loading').evaluate((el) => getComputedStyle(el, '::before').backgroundColor),
    'rgb(255, 255, 255)',
  )
  await snapshot('loading')
  release()
  await page.waitForSelector('#opening', { state: 'detached' })
  await engine('radiance')
  assert.equal(await page.locator('#loading').count(), 0)
  const startup = await page.evaluate(() =>
    performance.getEntriesByType('resource').map((r) => r.name.split('/').pop()),
  )
  assert.deepEqual(
    startup.filter((n) => /(phone|wide|portrait)\.webp$/.test(n)),
    ['radiance-portrait.webp'],
  )
  assert.ok(!startup.some((n) => n.endsWith('.tza')))
  assert.equal(loads, 1)
  assert.equal((await status()).playing, 'true')
  await page.waitForFunction(
    (n) => +document.querySelector('#panel').dataset.renders > n + 8,
    +(await status()).renders,
  )
  assert.equal((await status()).samples, '0')
  await page.click('#split')
  await page.waitForFunction(() =>
    document.querySelector('#sampleCount').textContent.includes('Raw left'),
  )
  assert.equal(await page.getAttribute('#split', 'aria-pressed'), 'true')
  assert.ok(await page.isHidden('#panel'))
  await snapshot('playing')
  await page.click('#split')
  await page.click('#settings')
  await page.waitForSelector('#play')
  assert.equal(await page.isChecked('#play'), true)
  await snapshot('settings')
  loads = 0
  await page.goto(url + '?still&radiance=0')
  await page.waitForSelector('body[data-ready]', { state: 'attached' })
  await page.waitForSelector('#opening', { state: 'detached' })
  await engine('three')
  assert.equal(loads, 0)
  await page.click('#settings')
  await page.waitForSelector('#play')
  const toggle = page.getByRole('checkbox', { name: 'Denoiser', exact: true })
  const split = page.getByRole('checkbox', { name: 'Compare', exact: true })
  const switches = async (denoise, compare = false) => {
    await page.waitForSelector('#panel[data-denoiser=' + denoise + ']', { state: 'attached' })
    assert.ok(await toggle.isVisible())
    assert.equal(await toggle.isChecked(), denoise)
    assert.equal(await split.isChecked(), compare)
    assert.equal(await split.isDisabled(), !denoise)
  }
  await switches(true)
  await split.click()
  await page.waitForFunction(() =>
    document.querySelector('#sampleCount').textContent.includes('OIDN right'),
  )
  await switches(true, true)
  await snapshot('oidn-split')
  await page.keyboard.press('d')
  await switches(false)
  await page.click('#radiance')
  await engine('radiance')
  await switches(false)
  assert.ok(await page.isDisabled('#refine'))
  await page.click('#split')
  await switches(true, true)
  await page.click('#split')
  await switches(false)
  await toggle.click()
  await switches(true)
  assert.equal((await status()).denoiser, 'true')
  await page.waitForFunction(() => +document.querySelector('#panel').dataset.samples >= 8)
  await snapshot('filtered')
  await split.click()
  await page.waitForFunction(() =>
    document.querySelector('#sampleCount').textContent.includes('Raw left'),
  )
  await page.click('#play')
  const before = +(await status()).renders
  await page.waitForFunction((n) => +document.querySelector('#panel').dataset.renders > n + 12, before)
  await snapshot('compare')
  await page.keyboard.press('d')
  await switches(false)
  await page.click('#play')
  await toggle.click()
  await switches(true)
  await page.fill('#viewport', '50')
  await page.press('#viewport', 'Enter')
  await page.waitForFunction(
    () =>
      document.querySelector('#pixels').textContent.includes('324 × 405') &&
      document.querySelector('.radiance-frame')?.width === 324,
  )
  await page.click('#settings')
  await page.mouse.move(600, 420)
  await page.mouse.down()
  await page.mouse.move(680, 380, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(850)
  await snapshot('orbit')
  await page.keyboard.press('d')
  await page.click('#settings')
  await switches(false)
  await page.keyboard.press('r')
  await engine('three')
  await switches(false)
  await page.keyboard.press('d')
  await switches(true)
  await page.keyboard.press('r')
  await engine('radiance')
  await switches(true)
  assert.equal(loads, 1)
  assert.deepEqual(errors, [])
  console.log(
    'Passed cold switch, progressive accumulation, compare, motion, raw, resize and hotkey round trip',
  )
} finally {
  await browser.close()
}
