import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { bundleRadiance } from '../tools/radiance.mjs'

test('the public bundle contains the model, material sampler and scene API', () => {
  const script = bundleRadiance()
  const ctx = { atob, Uint8Array }
  runInNewContext(script, ctx)
  const { create, Mesh, defaults, matte } = ctx.Radiance
  assert.equal(typeof create, 'function')
  assert.equal(typeof defaults, 'function')
  assert.equal(new Mesh().material(matte(0.6)), 0)
  assert.ok(script.includes('fn cremaMap('))
  assert.ok(script.includes(readFileSync('radiance/web/model/weights.bin').toString('base64')))
})

test('the deployed route defaults to Radiance and preloads only the selected renderer', () => {
  const html = readFileSync('index.html', 'utf8')
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  for (const [search, renderer] of [
    ['', 'radiance'],
    ['?radiance=0', 'three'],
  ]) {
    const preloads = []
    const root = { dataset: {} }
    const location = new URL('https://neilsonks.com/toy/espresso/' + search)
    runInNewContext(script, {
      location,
      URLSearchParams,
      innerWidth: 1200,
      innerHeight: 800,
      matchMedia: () => ({ matches: false }),
      document: {
        documentElement: root,
        createElement: () => ({}),
        head: { appendChild: (el) => preloads.push(new URL(el.href, location).href) },
      },
    })
    assert.equal(root.dataset.openingRenderer, renderer)
    assert.equal(
      preloads.includes(location.origin + location.pathname + 'radiance.js'),
      renderer === 'radiance',
    )
    assert.equal(
      preloads.some((url) => url.endsWith('.tza')),
      renderer === 'three',
    )
  }
})
