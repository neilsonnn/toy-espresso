import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
const url = process.env.URL || 'http://127.0.0.1:5173/'
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  args: ['--enable-unsafe-webgpu', '--disable-background-networking', '--no-first-run'],
})
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  page.on('pageerror', (e) => console.error(e))
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text())
  })
  const urls = []
  page.on('request', (req) => urls.push(req.url()))
  await page.goto(url)
  await page.waitForFunction(() => document.body.dataset.ready || document.body.dataset.failed)
  assert.equal(await page.textContent('#error'), '')
  assert.equal(await page.getAttribute('#panel', 'data-renderer'), 'radiance')
  assert.ok(!urls.some((u) => u.includes('settings')))
  console.log(
    await page.evaluate(() => performance.getEntriesByName('espresso-live')[0].startTime),
    urls,
  )
  await page.click('#split')
  await page.waitForFunction(() =>
    document.querySelector('#sampleCount').textContent.includes('Raw left'),
  )
  await page.click('#settings')
  await page.waitForSelector('#play', { state: 'attached' })
  console.log('Compare and lazy settings OK')
} finally {
  await browser.close()
}
