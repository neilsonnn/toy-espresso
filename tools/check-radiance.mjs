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
    page
      .locator('#panel')
      .evaluate((p) => ({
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
  await page.goto(url)
  await page.waitForSelector('body[data-ready]', { state: 'attached' })
  await page.waitForSelector('#opening', { state: 'detached' })
  await engine('three')
  assert.equal(loads, 0)
  await page.click('#settings')
  await page.click('#radiance')
  await engine('radiance')
  assert.ok(await page.isHidden('#denoise'))
  assert.equal((await status()).denoiser, 'true')
  await page.waitForFunction(() => +document.querySelector('#panel').dataset.samples >= 8)
  await snapshot('filtered')
  await page.selectOption('#radianceView', 'compare')
  await page.waitForFunction(() =>
    document.querySelector('#sampleCount').textContent.includes('Raw left'),
  )
  await page.click('#play')
  const before = +(await status()).renders
  await page.waitForFunction((n) => +document.querySelector('#panel').dataset.renders > n + 12, before)
  await snapshot('compare')
  await page.selectOption('#radianceView', 'raw')
  await page.waitForSelector('#panel[data-denoiser=false]')
  await page.click('#play')
  await page.selectOption('#radianceView', 'filter')
  await page.locator('#viewport').evaluate((el) => {
    el.value = '50'
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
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
  await page.keyboard.press('r')
  await engine('three')
  await page.keyboard.press('r')
  await engine('radiance')
  assert.equal(loads, 1)
  assert.deepEqual(errors, [])
  console.log(
    'Passed cold switch, progressive accumulation, compare, motion, raw, resize and hotkey round trip',
  )
} finally {
  await browser.close()
}
