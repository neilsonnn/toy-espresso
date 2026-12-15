import test from 'node:test'
import assert from 'node:assert/strict'
import { frameSize, initialScale } from '../src/viewport.js'
test('desktop scales the frame in whole pixels without changing the 4:5 gate', () => {
  for (const [w, h] of [
    [1920, 1080],
    [761, 1021],
    [397, 910],
    [1007, 685],
  ]) {
    for (let percent = 25; percent <= 100; percent += 5) {
      const { width, height } = frameSize(w, h, percent, false)
      assert.equal(width * 5, height * 4)
      assert.ok(width <= w && height <= h && Number.isInteger(width) && Number.isInteger(height))
    }
  }
  assert.deepEqual(frameSize(1440, 900, 50, false), { width: 360, height: 450 })
})
test('mobile always fills the page in either orientation', () => {
  for (const [width, height] of [
    [390, 844],
    [844, 390],
  ]) {
    assert.deepEqual(frameSize(width, height, 25, true), { width, height })
  }
})
test('shareable viewport values have safe bounds', () => {
  for (const [query, size] of [
    ['', 90],
    ['viewport=50', 50],
    ['viewport=100', 100],
    ['viewport=NaN', 90],
    ['viewport=-1', 90],
    ['viewport=280', 90],
  ])
    assert.equal(initialScale(new URLSearchParams(query)), size)
})
