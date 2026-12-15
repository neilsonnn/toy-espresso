import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
mkdirSync('work', { recursive: true })
const radiance = !process.argv.includes('--three')
const engine = radiance ? 'radiance' : 'three'
const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  args: ['--enable-unsafe-webgpu', '--disable-background-networking', '--no-first-run'],
})
try {
  for (const [key, width, height, target] of [
    ['wide', 1696, 804, 1200],
    ['portrait', 1080, 1350, 792],
    ['phone', 504, 1152, 434],
  ]) {
    const name = (radiance ? 'radiance-' : '') + key
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: key !== 'portrait',
      hasTouch: key !== 'portrait',
    })
    page.on('pageerror', (e) => console.error(e.stack))
    await page.goto(
      (process.env.URL || 'http://127.0.0.1:5173/') + '?still&radiance=' + Number(radiance),
    )
    await page.waitForSelector('body[data-ready]', { state: 'attached', timeout: 40000 })
    await page.addStyleTag({ content: '#ui,#rendererName{display:none!important}' })
    const active = await page.getAttribute('#panel', 'data-renderer')
    if (active !== engine) throw Error('Expected ' + engine + ' but loaded ' + active)
    await page.waitForFunction(
      () => Number(document.querySelector('#panel').dataset.samples) >= 64,
      null,
      { timeout: 40000 },
    )
    await page.waitForSelector('#opening', { state: 'detached' })
    const bounds = await page
      .locator(radiance ? '.radiance-frame' : '#stage > canvas:first-child')
      .boundingBox()
    if (bounds.width !== width || bounds.height !== height)
      throw Error('Unexpected viewport ' + JSON.stringify(bounds))
    await page.screenshot({ path: 'work/' + name + '.png' })
    execFileSync('cwebp', [
      '-quiet',
      '-q',
      '79',
      '-m',
      '6',
      '-resize',
      String(target),
      '0',
      'work/' + name + '.png',
      '-o',
      'public/' + name + '.webp',
    ])
    console.log('Captured', name, width, height)
    await page.close()
  }
} finally {
  await browser.close()
}
