// Procedural textures, drawn with Canvas 2D at start-up.
//
// detail: one tiling micro-surface for every metal and plastic.
//   r, g  height-field slope (scratch grooves, swirl marks) → normal perturbation
//   b     scratch mask → roughness
//   a     smudges / wipe haze → roughness
// labels: printed and painted artwork (logo plate, gauge face, cup print…),
//   uploaded flipped so v = 0 is the bottom, as three.js geometries expect.

import { LABEL, LABEL_COUNT } from './materials'

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Ctx = OffscreenCanvasRenderingContext2D

function canvas(w: number, h: number) {
  const c = new OffscreenCanvas(w, h)
  const g = c.getContext('2d', { willReadFrequently: true }) as Ctx
  return { c, g }
}

/** Draw `fn` at the 9 wrap offsets that can touch the tile. */
function wrapped(size: number, x: number, y: number, reach: number, fn: (ox: number, oy: number) => void) {
  for (const ox of [-size, 0, size]) {
    if (x + ox + reach < 0 || x + ox - reach > size) continue
    for (const oy of [-size, 0, size]) {
      if (y + oy + reach < 0 || y + oy - reach > size) continue
      fn(ox, oy)
    }
  }
}

/**
 * The fingerprints in the detail tile, in tile uv (v up). Panels that should
 * show one shift their box uvs so a print lands where a hand would touch
 * (see PRINT_AT in build.ts). cut < 1 makes a partial print.
 */
export const PRINTS = [
  { u: 0.25, v: 0.3, angle: 0.4, scale: 1.0, strength: 0.55, cutDir: 0, cut: 9 },
  { u: 0.62, v: 0.72, angle: 2.2, scale: 0.95, strength: 0.45, cutDir: 1.1, cut: 0.35 },
  { u: 0.85, v: 0.2, angle: -0.7, scale: 1.08, strength: 0.4, cutDir: 3.6, cut: 0.15 },
]

/** `density` scales every kind of mark (1 = the default amount, 0 = none). */
export function makeDetail(size = 2048, tileMeters = 0.4, density = 1, seed = 11): Uint8Array {
  const n = (base: number) => Math.round(base * density)
  const rnd = mulberry32(seed)
  const { c: hc, g } = canvas(size, size)
  g.fillStyle = 'rgb(128,128,128)'
  g.fillRect(0, 0, size, size)
  g.lineCap = 'round'
  g.lineJoin = 'round'

  const stroke = (x: number, y: number, ang: number, len: number, bend: number, w: number, depth: number) => {
    const dx = Math.cos(ang) * len
    const dy = Math.sin(ang) * len
    const mx = x + dx / 2 - Math.sin(ang) * bend
    const my = y + dy / 2 + Math.cos(ang) * bend
    g.lineWidth = w
    g.strokeStyle = `rgba(0,0,0,${depth})`
    wrapped(size, x + dx / 2, y + dy / 2, len / 2 + Math.abs(bend) + w, (ox, oy) => {
      g.beginPath()
      g.moveTo(x + ox, y + oy)
      g.quadraticCurveTo(mx + ox, my + oy, x + dx + ox, y + dy + oy)
      g.stroke()
    })
  }

  // a few faint rag swirls
  for (let k = 0; k < n(3); k++) {
    const cx = rnd() * size
    const cy = rnd() * size
    const n = 3 + ((rnd() * 4) | 0)
    for (let i = 0; i < n; i++) {
      const r = size * (0.1 + rnd() * 0.25)
      const a0 = rnd() * Math.PI * 2
      const a1 = a0 + 0.2 + rnd() * 0.9
      g.lineWidth = 0.6 + rnd() * 0.6
      g.strokeStyle = `rgba(0,0,0,${0.012 + rnd() * 0.02})`
      const ccx = cx + (rnd() - 0.5) * size * 0.03
      const ccy = cy + (rnd() - 0.5) * size * 0.03
      wrapped(size, ccx, ccy, r + 2, (ox, oy) => {
        g.beginPath()
        g.arc(ccx + ox, ccy + oy, r, a0, a1)
        g.stroke()
      })
    }
  }
  // hairline scratches: half run with the polishing grain (horizontal, along u), half anywhere
  for (let i = 0; i < n(330); i++) {
    const along = rnd() < 0.5
    const ang = along ? (rnd() - 0.5) * 0.3 : rnd() * Math.PI
    const len = size * (0.003 + (along ? 0.07 : 0.04) * rnd() ** 2.2)
    stroke(rnd() * size, rnd() * size, ang, len, (rnd() - 0.5) * len * 0.08, 0.5 + rnd() * 0.5, 0.03 + 0.1 * rnd() ** 2)
  }
  // a few longer ones
  for (let i = 0; i < n(8); i++) {
    const len = size * (0.06 + 0.18 * rnd())
    stroke(rnd() * size, rnd() * size, rnd() * Math.PI, len, (rnd() - 0.5) * len * 0.06, 0.6 + rnd() * 0.3, 0.05 + 0.08 * rnd())
  }
  // a few dings
  for (let i = 0; i < n(4); i++) {
    const len = size * (0.001 + 0.004 * rnd())
    stroke(rnd() * size, rnd() * size, rnd() * Math.PI, len, 0, 1.5 + rnd() * 2, 0.35 + 0.3 * rnd())
  }

  // soften the grooves into smooth V/U profiles
  const { c: bc, g: bg } = canvas(size, size)
  bg.filter = 'blur(0.8px)'
  bg.drawImage(hc, 0, 0)
  const H = bg.getImageData(0, 0, size, size).data

  // haze: a few very faint, broad greasy patches, low frequency, tiled
  const S = 512
  const { c: sc, g: sg } = canvas(S, S)
  sg.fillStyle = '#000'
  sg.fillRect(0, 0, S, S)
  for (let i = 0; i < 12; i++) {
    const x = rnd() * S
    const y = rnd() * S
    const r = S * (0.04 + 0.08 * rnd())
    const a = 0.03 + 0.07 * rnd()
    wrapped(S, x, y, r, (ox, oy) => {
      const gr = sg.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r)
      gr.addColorStop(0, `rgba(255,255,255,${a})`)
      gr.addColorStop(1, 'rgba(255,255,255,0)')
      sg.fillStyle = gr
      sg.beginPath()
      sg.arc(x + ox, y + oy, r, 0, Math.PI * 2)
      sg.fill()
    })
  }
  // blur with wrap: tile 3×3, blur, take the centre, then upscale
  const { c: tc, g: tg } = canvas(S * 3, S * 3)
  tg.filter = 'blur(6px)'
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) tg.drawImage(sc, i * S, j * S)
  const { g: ug } = canvas(size, size)
  ug.imageSmoothingQuality = 'high'
  ug.drawImage(tc, S, S, S, S, 0, 0, size, size)
  const M = ug.getImageData(0, 0, size, size).data
  const A = new Float32Array(size * size)
  for (let i = 0; i < size * size; i++) A[i] = M[i * 4] / 255

  // fingerprints: a few loose prints per tile — an oily oval of ridges (whorl
  // around an off-centre core), some only partial, that haze the reflection
  const pxPerMm = size / (tileMeters * 1000)
  const ss = (e0: number, e1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)
  }
  for (const P of PRINTS) {
    const cx = P.u * size
    const cy = P.v * size
    const sc2 = P.scale
    const a = 7.5 * sc2 * pxPerMm
    const b = 10 * sc2 * pxPerMm
    const ct = Math.cos(P.angle)
    const st = Math.sin(P.angle)
    const core = [(rnd() - 0.5) * 0.4 * a, (rnd() - 0.3) * 0.4 * b]
    const period = 0.48 * pxPerMm
    const strength = P.strength
    const cutDir = P.cutDir
    const cut = P.cut
    const seed = rnd() * 100
    const R = Math.ceil(b * 1.2)
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        const u = dx * ct + dy * st
        const v = -dx * st + dy * ct
        const e = Math.sqrt((u / a) ** 2 + (v / b) ** 2)
        if (e > 1.15) continue
        // soft, slightly lumpy edge
        let m = 1 - ss(0.45, 1.1, e + 0.12 * Math.sin(Math.atan2(v, u) * 3 + seed))
        const side = (u * Math.cos(cutDir) + v * Math.sin(cutDir)) / a
        m *= Math.max(0, Math.min(1, (cut - side) / 0.4 + 0.5))
        if (m <= 0) continue
        const wu = u + 0.25 * a * Math.sin((v / b) * 2.1 + seed)
        const wv = v + 0.2 * b * Math.sin((u / a) * 1.7 + seed * 1.3)
        const r = Math.hypot(wu - core[0], (wv - core[1]) * 0.8)
        const ridge = 0.5 + 0.5 * Math.cos((2 * Math.PI * r) / period)
        const val = m * strength * (0.35 + 0.65 * ridge)
        const X = (((Math.round(cx) + dx) % size) + size) % size
        const Y = (((Math.round(cy) + dy) % size) + size) % size
        const k = Y * size + X
        A[k] = 1 - (1 - A[k]) * (1 - val)
      }
    }
  }

  const out = new Uint8Array(size * size * 4)
  const K = 7.0 // slope gain: height units per texel → encoded slope
  const h = (x: number, y: number) => H[(((y + size) % size) * size + ((x + size) % size)) * 4] / 255
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      const sx = (h(x + 1, y) - h(x - 1, y)) * 0.5 * K
      const sy = (h(x, y + 1) - h(x, y - 1)) * 0.5 * K
      out[i] = Math.max(0, Math.min(255, 127.5 + 127.5 * Math.max(-1, Math.min(1, sx))))
      // canvas row y is texture row y, i.e. v grows with y
      out[i + 1] = Math.max(0, Math.min(255, 127.5 + 127.5 * Math.max(-1, Math.min(1, sy))))
      out[i + 2] = Math.max(0, Math.min(255, (0.5 - H[i] / 255) * 5 * 255))
      out[i + 3] = Math.min(255, A[i >> 2] * 255)
    }
  }
  return out
}

/**
 * Anisotropy direction map (KHR_materials_anisotropy encoding): rg = direction
 * in tangent space ([-1, 1]), b = strength. The polishing grain runs along u
 * (horizontal on every panel), so the stretch — the direction the highlight
 * smears — is across it, along v, wandering a little so it doesn't look
 * machined. Periodic over the tile like the detail map.
 */
export function makeAnisotropyMap(size = 512): Uint8Array {
  const out = new Uint8Array(size * size * 4)
  const TAU = Math.PI * 2
  for (let y = 0; y < size; y++) {
    const v = y / size
    for (let x = 0; x < size; x++) {
      const u = x / size
      // a gentle drift only: more and the stretched highlight squiggles
      const wander =
        0.05 * Math.sin(TAU * (v * 3 + 0.35 * Math.sin(TAU * u * 2))) +
        0.025 * Math.sin(TAU * (u * 5 + v * 2)) +
        0.015 * Math.sin(TAU * (u * 11 - v * 7))
      const theta = Math.PI / 2 + wander
      const strength = 0.8 + 0.2 * Math.sin(TAU * (u * 2 + v * 3) + 0.8 * Math.sin(TAU * v * 4))
      const o = (y * size + x) * 4
      out[o] = (0.5 + 0.5 * Math.cos(theta)) * 255
      out[o + 1] = (0.5 + 0.5 * Math.sin(theta)) * 255
      out[o + 2] = strength * 255
      out[o + 3] = 255
    }
  }
  return out
}

// ---------------------------------------------------------------- labels

const SIZE = 1024

function toLayer(src: OffscreenCanvas): Uint8Array {
  const { g } = canvas(SIZE, SIZE)
  g.imageSmoothingQuality = 'high'
  g.drawImage(src, 0, 0, SIZE, SIZE)
  const col = g.getImageData(0, 0, SIZE, SIZE).data
  const out = new Uint8Array(SIZE * SIZE * 4)
  for (let y = 0; y < SIZE; y++) {
    const sy = SIZE - 1 - y // flip: v = 0 at the bottom
    for (let x = 0; x < SIZE; x++) {
      const s = (sy * SIZE + x) * 4
      const d = (y * SIZE + x) * 4
      out[d] = col[s]
      out[d + 1] = col[s + 1]
      out[d + 2] = col[s + 2]
      // opaque: the path tracer reads map alpha as cut-out opacity
      out[d + 3] = 255
    }
  }
  return out
}

function grainFill(g: Ctx, w: number, h: number, base: [number, number, number], amp: number, rnd: () => number) {
  const img = g.createImageData(w, h)
  for (let i = 0; i < w * h; i++) {
    const n = (rnd() - 0.5) * amp
    img.data[i * 4] = base[0] + n
    img.data[i * 4 + 1] = base[1] + n
    img.data[i * 4 + 2] = base[2] + n
    img.data[i * 4 + 3] = 255
  }
  g.putImageData(img, 0, 0)
}

// Blocky single-stroke wordmark glyphs on a 4 × 6 grid (stroke centrelines).
// Blocky single-stroke wordmark glyphs on a 4 × 6 grid (stroke centrelines),
// in the squared, thin-stroke style of an old enamelled machine plate.
const GLYPHS: Record<string, { w: number; s: number[][][] }> = {
  L: { w: 4, s: [[[0.5, 0.5], [0.5, 5.5], [3.5, 5.5]]] },
  A: { w: 4, s: [[[0.5, 5.5], [0.5, 0.5], [3.5, 0.5], [3.5, 5.5]], [[0.5, 3.2], [3.5, 3.2]]] },
  M: { w: 4, s: [[[0.5, 5.5], [0.5, 0.5], [3.5, 0.5], [3.5, 5.5]], [[2, 0.5], [2, 4]]] },
  C: { w: 4, s: [[[3.5, 0.5], [0.5, 0.5], [0.5, 5.5], [3.5, 5.5]]] },
  H: { w: 4, s: [[[0.5, 0.5], [0.5, 5.5]], [[3.5, 0.5], [3.5, 5.5]], [[0.5, 3], [3.5, 3]]] },
  I: { w: 1, s: [[[0.5, 0.5], [0.5, 5.5]]] },
  N: { w: 4, s: [[[0.5, 5.5], [0.5, 0.5], [3.5, 0.5], [3.5, 5.5]]] },
}

function wordmarkWidth(text: string) {
  return [...text].reduce((w, ch) => w + (GLYPHS[ch]?.w ?? 4) + 1, -1)
}

function wordmark(g: Ctx, text: string, x: number, y: number, unit: number, weight: number) {
  g.lineWidth = unit * weight
  g.lineCap = 'square'
  g.lineJoin = 'miter'
  let cx = x
  for (const ch of text) {
    const glyph = GLYPHS[ch]
    if (glyph) {
      for (const st of glyph.s) {
        g.beginPath()
        st.forEach(([px, py], i) => (i ? g.lineTo(cx + px * unit, y + py * unit) : g.moveTo(cx + px * unit, y + py * unit)))
        g.stroke()
      }
    }
    cx += unit * ((glyph?.w ?? 4) + 1)
  }
}

/** Generic maker's name on the drip-tray plate ("the machine"). */
export const WORDMARK = 'LAMACCHINA'

function logoPlate(rnd: () => number) {
  // the plate is 0.146 × 0.056 m: grey anodised aluminium, a thin dark inset
  // line, thin red blocky letters, two white rivet dots
  const W = 2048
  const H = Math.round((W * 0.056) / 0.146)
  const { c, g } = canvas(W, H)
  grainFill(g, W, H, [74, 76, 81], 12, rnd)
  // faint horizontal brushing in the anodising
  for (let i = 0; i < 400; i++) {
    g.fillStyle = `rgba(${rnd() < 0.5 ? '255,255,255' : '0,0,0'},${0.02 + rnd() * 0.04})`
    g.fillRect(rnd() * W, rnd() * H, 40 + rnd() * 400, 1)
  }
  g.strokeStyle = 'rgba(38,38,42,0.95)'
  g.lineWidth = H * 0.022
  g.beginPath()
  g.roundRect(H * 0.08, H * 0.08, W - H * 0.16, H - H * 0.16, H * 0.06)
  g.stroke()
  g.strokeStyle = 'rgba(70,70,74,0.8)'
  g.lineWidth = H * 0.012
  g.beginPath()
  g.roundRect(H * 0.15, H * 0.15, W - H * 0.3, H - H * 0.3, H * 0.04)
  g.stroke()
  const unit = Math.min((W * 0.86) / wordmarkWidth(WORDMARK), (H * 0.48) / 6)
  const x0 = (W - unit * wordmarkWidth(WORDMARK)) / 2
  const y0 = (H - unit * 6) / 2
  g.strokeStyle = '#e01408'
  wordmark(g, WORDMARK, x0, y0, unit, 0.85)
  g.fillStyle = '#e6e3dc'
  for (const [x, y] of [[0.035, 0.5], [0.965, 0.5]]) {
    g.beginPath()
    g.arc(x * W, y * H, H * 0.035, 0, Math.PI * 2)
    g.fill()
  }
  // chips and grime in the paint
  for (let i = 0; i < 300; i++) {
    g.fillStyle = `rgba(${rnd() < 0.7 ? '200,200,200' : '40,30,20'},${0.05 + rnd() * 0.2})`
    g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 5, 1 + rnd() * 3)
  }
  return toLayer(c)
}

function gaugeFace(rnd: () => number) {
  const S = 1024
  const { c, g } = canvas(S, S)
  grainFill(g, S, S, [238, 234, 226], 6, rnd)
  const cx = S / 2
  const cy = S / 2
  const R = S * 0.46
  g.strokeStyle = '#c8281e'
  g.fillStyle = '#c8281e'
  // pump scale (lower arc) and boiler scale (upper arc)
  const arc = (a0: number, a1: number, r: number, ticks: number, labels: string[]) => {
    g.lineWidth = S * 0.006
    g.beginPath()
    g.arc(cx, cy, r, a0, a1)
    g.stroke()
    for (let i = 0; i <= ticks; i++) {
      const a = a0 + ((a1 - a0) * i) / ticks
      const major = i % (ticks / (labels.length - 1)) === 0
      const r0 = r - (major ? S * 0.055 : S * 0.03)
      g.lineWidth = major ? S * 0.008 : S * 0.004
      g.beginPath()
      g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0)
      g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r)
      g.stroke()
    }
    g.font = `500 ${S * 0.06}px Helvetica, Arial, sans-serif`
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    labels.forEach((t, i) => {
      const a = a0 + ((a1 - a0) * i) / (labels.length - 1)
      const rr = r - S * 0.11
      g.fillText(t, cx + Math.cos(a) * rr, cy + Math.sin(a) * rr)
    })
  }
  arc(Math.PI * 0.82, Math.PI * 2.18, R * 0.92, 32, ['0', '2', '4', '6', '8', '10', '12', '14', '16'])
  arc(Math.PI * 1.2, Math.PI * 1.8, R * 0.55, 10, ['0', '0,5', '1', '1,5', '2', '2,5'].slice(0, 6))
  g.font = `italic 500 ${S * 0.055}px Helvetica, Arial, sans-serif`
  g.fillText('bar', cx, cy + S * 0.17)
  // needle
  g.save()
  g.translate(cx, cy)
  g.rotate(Math.PI * 1.08)
  g.fillStyle = '#111'
  g.beginPath()
  g.moveTo(-S * 0.05, -S * 0.012)
  g.lineTo(S * 0.4, -S * 0.003)
  g.lineTo(S * 0.4, S * 0.003)
  g.lineTo(-S * 0.05, S * 0.012)
  g.fill()
  g.beginPath()
  g.arc(0, 0, S * 0.035, 0, Math.PI * 2)
  g.fill()
  g.restore()
  return toLayer(c)
}

function rotaryPlate(rnd: () => number) {
  // square black plate (the geometry chamfers its top-right corner): white
  // 0 / 1 / 2, a thin light edge, and a tiny red maker's mark
  const S = 1024
  const { c, g } = canvas(S, S)
  grainFill(g, S, S, [4, 4, 4], 2, rnd)
  g.strokeStyle = 'rgba(200,200,200,0.55)'
  g.lineWidth = S * 0.012
  g.strokeRect(S * 0.006, S * 0.006, S * 0.988, S * 0.988)
  g.fillStyle = '#ecebe6'
  g.font = `700 ${S * 0.12}px Helvetica, Arial, sans-serif`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText('0', S * 0.5, S * 0.12)
  g.fillText('1', S * 0.8, S * 0.25)
  g.fillText('2', S * 0.88, S * 0.55)
  // maker's mark: a short run of tiny red glyph-like ticks, too small to read
  g.fillStyle = '#c8261c'
  let x = S * 0.08
  for (let i = 0; i < 11; i++) {
    const w = S * (0.012 + rnd() * 0.012)
    g.fillRect(x, S * 0.885, w, S * 0.022)
    x += w + S * 0.006
  }
  return toLayer(c)
}

function sticker(rnd: () => number) {
  const S = 1024
  const { c, g } = canvas(S, S)
  grainFill(g, S, S, [226, 222, 212], 10, rnd)
  g.fillStyle = '#1b1b1b'
  g.strokeStyle = '#1b1b1b'
  g.lineWidth = S * 0.02
  g.beginPath()
  g.arc(S / 2, S / 2, S * 0.44, 0, Math.PI * 2)
  g.stroke()
  g.font = `700 ${S * 0.085}px Helvetica, Arial, sans-serif`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  const ring = (text: string, r: number, a0: number, dir: number) => {
    const step = 0.2
    ;[...text].forEach((ch, i) => {
      const a = a0 + dir * (i - (text.length - 1) / 2) * step
      g.save()
      g.translate(S / 2 + Math.cos(a) * r, S / 2 + Math.sin(a) * r)
      g.rotate(a + (dir > 0 ? Math.PI / 2 : -Math.PI / 2))
      g.fillText(ch, 0, 0)
      g.restore()
    })
  }
  ring('HANDS ON', S * 0.33, -Math.PI / 2, 1)
  ring('COFFEE', S * 0.33, Math.PI / 2, -1)
  // two little hands → a simple heart-in-cup glyph
  g.lineWidth = S * 0.03
  g.beginPath()
  g.moveTo(S * 0.36, S * 0.42)
  g.lineTo(S * 0.4, S * 0.62)
  g.lineTo(S * 0.6, S * 0.62)
  g.lineTo(S * 0.64, S * 0.42)
  g.closePath()
  g.stroke()
  g.beginPath()
  g.arc(S * 0.68, S * 0.5, S * 0.05, -Math.PI / 2, Math.PI / 2)
  g.stroke()
  // edge grime
  const gr = g.createRadialGradient(S / 2, S / 2, S * 0.38, S / 2, S / 2, S * 0.5)
  gr.addColorStop(0, 'rgba(90,70,50,0)')
  gr.addColorStop(1, 'rgba(90,70,50,0.35)')
  g.fillStyle = gr
  g.fillRect(0, 0, S, S)
  return toLayer(c)
}

function knobCap(rnd: () => number) {
  const S = 1024
  const { c, g } = canvas(S, S)
  grainFill(g, S, S, [232, 226, 210], 5, rnd)
  const drop = (x: number, y: number, s: number) => {
    g.beginPath()
    g.moveTo(x, y - s)
    g.bezierCurveTo(x + s * 0.2, y - s * 0.4, x + s * 0.62, y + s * 0.05, x + s * 0.62, y + s * 0.38)
    g.arc(x, y + s * 0.38, s * 0.62, 0, Math.PI)
    g.bezierCurveTo(x - s * 0.62, y + s * 0.05, x - s * 0.2, y - s * 0.4, x, y - s)
    g.closePath()
  }
  g.strokeStyle = 'rgba(150,140,120,0.9)'
  g.fillStyle = 'rgba(205,198,180,1)'
  g.lineWidth = S * 0.012
  for (const [x, y] of [[0.5, 0.34], [0.36, 0.6], [0.64, 0.6]]) {
    drop(x * S, y * S, S * 0.14)
    g.fill()
    g.stroke()
  }
  return toLayer(c)
}

function woodGrain(rnd: () => number, endGrain: boolean) {
  const S = 1024
  const { c, g } = canvas(S, S)
  const img = g.createImageData(S, S)
  // smooth value noise
  const N = 64
  const grid = new Float32Array(N * N).map(() => rnd())
  const vn = (x: number, y: number) => {
    const xi = Math.floor(x), yi = Math.floor(y)
    const fx = x - xi, fy = y - yi
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy)
    const at = (i: number, j: number) => grid[((j % N) + N) % N * N + (((i % N) + N) % N)]
    return (at(xi, yi) * (1 - ux) + at(xi + 1, yi) * ux) * (1 - uy) + (at(xi, yi + 1) * (1 - ux) + at(xi + 1, yi + 1) * ux) * uy
  }
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S
      const v = y / S
      let t: number
      if (endGrain) {
        const dx = u - 0.35 + (vn(u * 6, v * 6) - 0.5) * 0.08
        const dy = v - 0.55 + (vn(u * 6 + 9, v * 6) - 0.5) * 0.08
        t = Math.sqrt(dx * dx + dy * dy) * 60
      } else {
        t = (v + (vn(u * 3, v * 12) - 0.5) * 0.18 + (vn(u * 24, v * 60) - 0.5) * 0.02) * 70
      }
      const ring = Math.pow(0.5 + 0.5 * Math.sin(t), 3)
      const fleck = vn(u * 200, v * (endGrain ? 200 : 8))
      const k = 0.55 + 0.45 * (1 - ring) * (0.8 + 0.2 * fleck)
      const i = (y * S + x) * 4
      img.data[i] = 168 * k + (endGrain ? 10 * fleck : 0)
      img.data[i + 1] = 120 * k
      img.data[i + 2] = 78 * k
      img.data[i + 3] = 255
    }
  }
  g.putImageData(img, 0, 0)
  if (endGrain) {
    // radial checks and saw marks
    g.strokeStyle = 'rgba(40,25,15,0.5)'
    for (let i = 0; i < 14; i++) {
      const a = rnd() * Math.PI * 2
      g.lineWidth = 2 + rnd() * 4
      g.beginPath()
      g.moveTo(S * 0.35 + Math.cos(a) * S * 0.05, S * 0.55 + Math.sin(a) * S * 0.05)
      g.lineTo(S * 0.35 + Math.cos(a) * S * (0.2 + rnd() * 0.4), S * 0.55 + Math.sin(a) * S * (0.2 + rnd() * 0.4))
      g.stroke()
    }
  }
  return toLayer(c)
}

function cupPrint(rnd: () => number) {
  // the paper cup's outer wall: 360° around × the wall height (aspect ≈ 2.6).
  // A faint grey stamped print: script line, an engraved botanical (coffee
  // branch with leaves and cherries, a vine down the left), caps below.
  const H = 1024
  const W = Math.round(H * 2.6)
  const { c, g } = canvas(W, H)
  grainFill(g, W, H, [236, 232, 222], 8, rnd)
  const ink = 'rgba(132,124,112,0.9)'
  g.strokeStyle = ink
  g.fillStyle = ink
  g.lineCap = 'round'
  g.lineJoin = 'round'
  const cx = W * 0.5
  const cy = H * 0.5
  // main branch
  const branch: [number, number][] = []
  for (let i = 0; i <= 40; i++) {
    const t = i / 40
    branch.push([cx - H * 0.18 + H * 0.36 * t + Math.sin(t * 5) * H * 0.02, cy + H * 0.2 - H * 0.42 * t + Math.sin(t * 3 + 1) * H * 0.03])
  }
  g.lineWidth = 6
  g.beginPath()
  branch.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)))
  g.stroke()
  // leaves in pairs with midribs and hatching
  const leaf = (x: number, y: number, ang: number, len: number) => {
    g.save()
    g.translate(x, y)
    g.rotate(ang)
    g.lineWidth = 4
    g.beginPath()
    g.moveTo(0, 0)
    g.quadraticCurveTo(len * 0.5, -len * 0.32, len, 0)
    g.quadraticCurveTo(len * 0.5, len * 0.32, 0, 0)
    g.stroke()
    g.lineWidth = 2.5
    g.beginPath()
    g.moveTo(0, 0)
    g.lineTo(len * 0.95, 0)
    g.stroke()
    g.lineWidth = 1.5
    for (let k = 1; k < 7; k++) {
      const px = (len * k) / 7.5
      g.beginPath()
      g.moveTo(px, 0)
      g.lineTo(px + len * 0.08, len * 0.16 * Math.sin((Math.PI * k) / 7.5))
      g.stroke()
    }
    g.restore()
  }
  for (let i = 4; i < 38; i += 5) {
    const [x, y] = branch[i]
    const [x2, y2] = branch[i + 1]
    const a = Math.atan2(y2 - y, x2 - x)
    leaf(x, y, a - 0.9, H * (0.1 + 0.04 * rnd()))
    leaf(x, y, a + 0.9, H * (0.1 + 0.04 * rnd()))
  }
  // cherries
  for (const [i, dx, dy] of [[12, 0.02, 0.03], [13, 0.045, 0.01], [24, -0.03, 0.035], [25, -0.005, 0.05]] as const) {
    const [x, y] = branch[i]
    const r = H * 0.028
    g.lineWidth = 3.5
    g.beginPath()
    g.arc(x + dx * H, y + dy * H, r, 0, Math.PI * 2)
    g.stroke()
    g.lineWidth = 1.5
    for (let k = -2; k <= 2; k++) {
      g.beginPath()
      g.moveTo(x + dx * H + k * r * 0.3, y + dy * H + r * 0.2)
      g.lineTo(x + dx * H + k * r * 0.3 + r * 0.3, y + dy * H + r * 0.8)
      g.stroke()
    }
  }
  // a vine down the left of the illustration
  g.lineWidth = 3
  g.beginPath()
  for (let i = 0; i <= 30; i++) {
    const t = i / 30
    const x = cx - H * 0.3 + Math.sin(t * 9) * H * 0.02
    const y = cy - H * 0.25 + H * 0.5 * t
    i ? g.lineTo(x, y) : g.moveTo(x, y)
    if (i % 5 === 2) leaf(x, y, Math.PI + (i % 10 ? 0.6 : -0.6), H * 0.05)
  }
  g.stroke()
  g.textAlign = 'left'
  g.textBaseline = 'middle'
  g.font = `italic 400 ${H * 0.07}px 'Snell Roundhand', 'Brush Script MT', Georgia, serif`
  g.fillText('Coffee & Pastry', cx - H * 0.05, cy - H * 0.36)
  g.font = `400 ${H * 0.1}px 'Courier New', Georgia, serif`
  g.fillText('/CAFFÈ', cx - H * 0.36, cy + H * 0.33)
  g.fillText(' BAR', cx - H * 0.2, cy + H * 0.43)
  // stamped ink: knock holes out of the print
  const img = g.getImageData(0, 0, W, H)
  for (let i = 0; i < W * H; i++) {
    if (img.data[i * 4] < 200 && rnd() < 0.22) {
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 222
    }
  }
  g.putImageData(img, 0, 0)
  return toLayer(c)
}

/** Periodic noise field from summed integer-frequency sines (tiles seamlessly). */
function periodicNoise(u: number, v: number, seed: number) {
  const TAU = Math.PI * 2
  let s = 0
  let a = 1
  let norm = 0
  for (let o = 0; o < 5; o++) {
    const f = 2 ** o
    const ph = seed * (o + 1.7)
    s += a * Math.sin(TAU * (f * u + 0.5 * Math.sin(TAU * (f * v + ph)) + ph)) * Math.sin(TAU * (f * v + 0.3 * Math.sin(TAU * f * u) + ph * 0.7))
    norm += a
    a *= 0.55
  }
  return 0.5 + 0.5 * (s / norm)
}

function steelTint() {
  // uneven warm discolouration for the stainless: patches from neutral to a
  // faint straw/bronze heat tint, plus a little cool blue-grey; multiplies F0
  const S = 1024
  const { c, g } = canvas(S, S)
  const img = g.createImageData(S, S)
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S
      const v = y / S
      const warm = Math.max(0, Math.min(1, (periodicNoise(u, v, 0.37) - 0.35) * 2.2))
      const cool = Math.max(0, Math.min(1, (periodicNoise(u + 0.31, v + 0.17, 1.9) - 0.6) * 3))
      const o = (y * S + x) * 4
      img.data[o] = 255 * (1 - 0.02 * cool)
      img.data[o + 1] = 255 * (1 - 0.07 * warm - 0.01 * cool)
      img.data[o + 2] = 255 * (1 - 0.17 * warm + 0.02 * cool)
      img.data[o + 3] = 255
    }
  }
  g.putImageData(img, 0, 0)
  return toLayer(c)
}

function residue(rnd: () => number) {
  // dried espresso on the scale's black plastic base (the map is the albedo)
  const S = 1024
  const { c, g } = canvas(S, S)
  g.fillStyle = '#080808'
  g.fillRect(0, 0, S, S)
  for (let i = 0; i < 60; i++) {
    const x = rnd() * S
    const y = rnd() * S
    const r = S * (0.01 + 0.05 * rnd() ** 2)
    wrapped(S, x, y, r * 2, (ox, oy) => {
      const gr = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r)
      const a = 0.5 + 0.5 * rnd()
      gr.addColorStop(0, `rgba(120,55,20,${a})`)
      gr.addColorStop(0.7, `rgba(95,42,15,${a * 0.8})`)
      gr.addColorStop(1, 'rgba(95,42,15,0)')
      g.fillStyle = gr
      g.beginPath()
      g.ellipse(x + ox, y + oy, r * (1 + rnd()), r, rnd() * Math.PI, 0, Math.PI * 2)
      g.fill()
    })
  }
  return toLayer(c)
}

function cremaTop(rnd: () => number) {
  // espresso crema seen from above: hazelnut foam, tiger mottling, a dark rim
  const S = 1024
  const { c, g } = canvas(S, S)
  const img = g.createImageData(S, S)
  const N = 48
  const grid = new Float32Array(N * N).map(() => rnd())
  const vn = (x: number, y: number) => {
    const xi = Math.floor(x), yi = Math.floor(y)
    const fx = x - xi, fy = y - yi
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy)
    const at = (i: number, j: number) => grid[(((j % N) + N) % N) * N + (((i % N) + N) % N)]
    return (at(xi, yi) * (1 - ux) + at(xi + 1, yi) * ux) * (1 - uy) + (at(xi, yi + 1) * (1 - ux) + at(xi + 1, yi + 1) * ux) * uy
  }
  const fbm = (x: number, y: number) => 0.5 * vn(x, y) + 0.25 * vn(x * 2.1, y * 2.1) + 0.125 * vn(x * 4.3, y * 4.3) + 0.0625 * vn(x * 8.7, y * 8.7)
  const mix = (a: number, b: number, t: number) => a + (b - a) * t
  const ss = (a: number, b: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)
  }
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const qx = (x / S - 0.5) * 2
      const qy = (y / S - 0.5) * 2
      const r = Math.hypot(qx, qy)
      const a = Math.atan2(qy, qx)
      const n1 = fbm(qx * 4 + 3, qy * 4 + 1)
      // swirl: crema is dragged around by the pour
      const n2 = fbm(r * 9 + Math.sin(a * 3) * 0.6, a * 2.5 + r * 3)
      const n3 = vn(qx * 90, qy * 90)
      let t = ss(0.35, 0.72, n1)
      let R = mix(196, 150, t), G = mix(132, 92, t), B = mix(78, 46, t)
      const tig = ss(0.5, 0.78, n2) * 0.55
      R = mix(R, 105, tig); G = mix(G, 58, tig); B = mix(B, 28, tig)
      const rim = ss(0.78, 1.0, r) * 0.8
      R = mix(R, 110, rim); G = mix(G, 60, rim); B = mix(B, 30, rim)
      const k = 0.92 + 0.16 * n3
      const o = (y * S + x) * 4
      img.data[o] = R * k
      img.data[o + 1] = G * k
      img.data[o + 2] = B * k
      img.data[o + 3] = 255
    }
  }
  g.putImageData(img, 0, 0)
  // a few bubbles
  for (let i = 0; i < 120; i++) {
    const ang = rnd() * Math.PI * 2
    const rr = Math.sqrt(rnd()) * S * 0.45
    const bx = S / 2 + Math.cos(ang) * rr
    const by = S / 2 + Math.sin(ang) * rr
    const br = 1 + rnd() * 3
    g.fillStyle = `rgba(235,200,160,${0.3 + rnd() * 0.4})`
    g.beginPath()
    g.arc(bx, by, br, 0, Math.PI * 2)
    g.fill()
  }
  return toLayer(c)
}

export function makeLabels(seed = 3): { data: Uint8Array[]; size: number } {
  const rnd = mulberry32(seed)
  const layers: Uint8Array[] = new Array(LABEL_COUNT)
  layers[LABEL.logo] = logoPlate(rnd)
  layers[LABEL.gauge] = gaugeFace(rnd)
  layers[LABEL.rotary] = rotaryPlate(rnd)
  layers[LABEL.sticker] = sticker(rnd)
  layers[LABEL.knobCap] = knobCap(rnd)
  layers[LABEL.wood] = woodGrain(rnd, false)
  layers[LABEL.cupPrint] = cupPrint(rnd)
  layers[LABEL.endGrain] = woodGrain(rnd, true)
  layers[LABEL.crema] = cremaTop(rnd)
  layers[LABEL.steelTint] = steelTint()
  layers[LABEL.residue] = residue(rnd)
  return { data: layers, size: SIZE }
}
