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
async function check(width, height, name, slow = false) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
  const snapshot = (key) => page.screenshot({ path: 'work/' + key + '.png' })
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => {
    if (['warning', 'error'].includes(m.type())) {
      if (problems.length < 5) console.log(m.type(), m.text().slice(0, 340))
      if (m.type() === 'error') problems.push(m.text().slice(0, 200))
    }
  })
  if (slow) {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 65,
      downloadThroughput: 1250000,
      uploadThroughput: 500000,
    })
  }
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('body[data-ready]', { state: 'attached', timeout: 18000 })
  await page.waitForSelector('#opening', { state: 'detached' })
  await page.waitForTimeout(600)
  const timing = await page.evaluate(() => ({
    paint: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime),
    live: Math.round(performance.getEntriesByName('espresso-live')[0].startTime),
    fadeEnd: Math.round(performance.getEntriesByName('espresso-fade-complete')[0].startTime),
    assets: performance
      .getEntriesByType('resource')
      .filter((r) => /\.(mesh|webp)$/.test(r.name))
      .map((r) => r.name.split('/').pop()),
    stats: { ...document.querySelector('#panel').dataset },
    fps: document.getElementById('fps').textContent,
  }))
  console.log(name, timing)
  assert.deepEqual(
    timing.assets.sort(),
    ['linea.mesh', name + '.webp', 'steel.webp', 'shop.webp'].sort(),
  )
  assert.equal(timing.stats.reconstruction, 'true')
  assert.equal(timing.stats.denoiser, 'true')
  assert.ok(+timing.stats.dispatches > 0)
  await snapshot(name + '-ui')
  await page.click('#settings')
  await snapshot(name + '-settings')
  if (!slow) {
    await page.click('#denoise')
    await page.waitForSelector('#panel[data-denoiser=false]')
    await page.waitForTimeout(550)
    const prev = await page.getAttribute('#panel', 'data-dispatches')
    await page.waitForTimeout(630)
    assert.equal(await page.getAttribute('#panel', 'data-dispatches'), prev)
    await page.click('#denoise')
    await page.waitForSelector('#panel[data-denoiser=true]')
    for (const [mode, ratio] of [
      ['native', '1'],
      ['spatial', '2'],
      ['bilinear', '1.7'],
      ['temporal', '1.25'],
    ]) {
      await page.selectOption('#upscale', mode)
      if (mode !== 'native') await page.selectOption('#ratio', ratio)
      await page.waitForTimeout(680)
      console.log(mode, await page.textContent('#pixels'))
      const [x, , y] = (await page.textContent('#pixels')).split(' ')
      assert.ok(Math.abs(Number(x) - width / Number(ratio)) < 1.1)
      assert.ok(Math.abs(Number(y) - height / Number(ratio)) < 1.1)
    }
    await page.click('summary')
    await page.click('#clay')
    await page.click('#settings')
    await page.click('[data-view=whole]')
    await page.waitForTimeout(950)
    await snapshot('clay')
    await page.click('#play')
    assert.equal(await page.getAttribute('#play', 'aria-label'), 'Play')
    await page.click('#settings')
    await page.click('#clay')
    await page.click('#settings')
    await page.waitForTimeout(500)
    await snapshot('whole')
    await page.click('[data-view=pour]')
    await page.waitForTimeout(990)
    await snapshot('pour')
    await page.mouse.move(350, 300)
    await page.mouse.down()
    await page.mouse.move(470, 390, { steps: 7 })
    await page.mouse.up()
    await page.mouse.wheel(0, -100)
    await page.waitForTimeout(480)
    await snapshot('drag')
    await page.setViewportSize({ width: 650, height: 840 })
    await page.click('#settings')
    await page.click('#reset')
    await page.waitForTimeout(900)
    await snapshot('resize')
  }
  await page.close()
}
try {
  await check(1240, 840, 'wide')
  await check(390, 844, 'phone', true)
  assert.deepEqual(problems, [])
} finally {
  await browser.close()
}
