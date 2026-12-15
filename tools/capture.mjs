import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
mkdirSync('work', { recursive: true })
const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  args: ['--enable-unsafe-webgpu', '--disable-background-networking', '--no-first-run'],
})
try {
  for (const [key, width, height, target] of [
    ['wide', 2184, 840, 1560],
    ['portrait', 1080, 1080, 860],
    ['phone', 504, 1440, 378],
  ]) {
    const page = await browser.newPage({ viewport: { width, height } })
    page.on('pageerror', (e) => console.error(e.stack))
    await page.goto((process.env.URL || 'http://127.0.0.1:5173/') + '?still')
    await page.waitForSelector('body[data-ready]', { state: 'attached', timeout: 10000 })
    await page.addStyleTag({ content: '#ui{display:none}' })
    await page.waitForTimeout(660)
    await page.screenshot({ path: 'work/' + key + '.png' })
    execFileSync('cwebp', [
      '-quiet',
      '-q',
      '79',
      '-m',
      '6',
      '-resize',
      String(target),
      '0',
      'work/' + key + '.png',
      '-o',
      'public/' + key + '.webp',
    ])
    await page.close()
  }
} finally {
  await browser.close()
}
