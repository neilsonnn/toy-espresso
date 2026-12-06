// Dev-only helper (not imported by the app): tone-maps an equirect .hdr to a
// small PNG in .snapshots/ and reports luminance stats, for choosing HDRIs.
import * as THREE from 'three/webgpu'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'

export async function previewHDR(url: string, name: string) {
  const tex = await new HDRLoader().setDataType(THREE.FloatType).loadAsync(url)
  const { width: w, height: h, data } = tex.image as { width: number; height: number; data: Float32Array }
  const lum = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) lum[i] = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]
  const sorted = Float32Array.from(lum).sort()
  const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
  const stats = { p10: pct(0.1), p50: pct(0.5), p90: pct(0.9), p99: pct(0.99), max: sorted[sorted.length - 1] }
  // simple exposure-normalised Reinhard preview, flipped so up is up
  const pw = 512
  const ph = 256
  const c = new OffscreenCanvas(pw, ph)
  const g = c.getContext('2d')!
  const img = g.createImageData(pw, ph)
  const k = 0.18 / Math.max(stats.p50, 1e-4)
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const sx = Math.floor((x / pw) * w)
      const sy = Math.floor((1 - y / ph) * (h - 1))
      const s = (sy * w + sx) * 4
      const o = (y * pw + x) * 4
      for (let ch = 0; ch < 3; ch++) {
        const v = data[s + ch] * k
        img.data[o + ch] = 255 * Math.pow(v / (1 + v), 1 / 2.2)
      }
      img.data[o + 3] = 255
    }
  }
  g.putImageData(img, 0, 0)
  await fetch(`/__snap?name=${name}`, { method: 'POST', body: await c.convertToBlob({ type: 'image/png' }) })
  return Object.fromEntries(Object.entries(stats).map(([k2, v]) => [k2, +v.toFixed(3)]))
}
