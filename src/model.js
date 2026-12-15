import * as T from 'three'
import { cups } from './cups.js'
export const woodProjections = {
  oak: { layer: 0, axis: 2, center: [-126, -321], span: [150, 57] },
  walnut: { layer: 1, axis: 1, center: [0, 0], span: [960, 144] },
}
export function crema() {
  const n = 512,
    data = new Uint8Array(n * n * 4)
  let state = 37245
  const rand = () => ((state = (Math.imul(1664525, state) + 1013904223) | 0) >>> 0) / 4294967296
  const grid = Float32Array.from({ length: 65536 }, rand)
  function noise(x, y) {
    const u = Math.floor(x),
      v = Math.floor(y),
      a = x - u,
      b = y - v
    const g = (i, j) => grid[(i & 255) + ((j & 255) << 8)]
    return (
      (1 - a) * ((1 - b) * g(u, v) + b * g(u, v + 1)) +
      a * ((1 - b) * g(u + 1, v) + b * g(u + 1, v + 1))
    )
  }
  for (let i = 0; i < n * n; i++) {
    const x = (i % n) / n - 0.5,
      y = Math.floor(i / n) / n - 0.5,
      d = Math.hypot(x, y)
    const a = 2.8 * Math.exp(-3 * d) + 0.18 * noise(x * 12, y * 12)
    const u = x * Math.cos(a) + y * Math.sin(a),
      v = y * Math.cos(a) - x * Math.sin(a)
    let s = 0.52 * noise(u * 19, v * 13) + 0.3 * noise(u * 58, v * 53) + 0.18 * rand()
    if (d > 0.47 || rand() > 0.993) s *= rand() * 0.86
    data.set([26 + s * 129, 3 + s * s * 112, 1 + s * s * 25, 255], i * 4)
  }
  return { data, width: n, height: n }
}

// A shallow, slightly uneven capillary wave. Its edges sit below the crema,
// so a crest can emerge and subside without a visible cut at the loop seam.
function waveGeometry() {
  const wave = new T.RingGeometry(0.82, 1.18, 32, 6)
  const p = wave.attributes.position
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      y = p.getY(i)
    const a = Math.atan2(y, x)
    const warp = 1 + 0.045 * Math.sin(3 * a) + 0.022 * Math.cos(5 * a)
    const height = Math.cos(((Math.hypot(x, y) - 1) * Math.PI) / 0.36) ** 2
    p.setXYZ(i, x * warp, y * warp, height * (0.83 + 0.17 * Math.sin(4 * a)))
  }
  wave.computeVertexNormals()
  return wave
}

// Animate transforms only. Static geometry lives in the baked hierarchy.
// Distances are in the same millimetres as the spout and the two cup interiors.
export function extraction() {
  const root = new T.Group()
  const actions = []
  const dynamic = new Set()
  const liquid = (name, color, roughness) => ({ name, color, roughness })
  const coffee = liquid('Espresso ribbons', [0.225, 0.049, 0.006], 0.13)
  const caramel = liquid('Caramel streaks', [0.33, 0.088, 0.012], 0.15)
  const eddy = liquid('Espresso impact', [0.105, 0.024, 0.004], 0.19)
  const froth = liquid('Crema waves', [0.43, 0.142, 0.026], 0.28)
  const bead = new T.SphereGeometry(1, 12, 8)
  const bubble = new T.SphereGeometry(1, 7, 5)
  const wave = waveGeometry()
  function moving(geometry, material) {
    const mesh = Object.assign(new T.Object3D(), { geometry, material })
    root.add(mesh)
    dynamic.add(mesh)
    return mesh
  }

  for (const [, , z, , ox, hx, hy, side] of cups) {
    const top = -64,
      oy = -14.14,
      fall = z - top
    const jet = new T.CylinderGeometry(1, 1, 1, 16, 18, true).rotateX(Math.PI / 2)
    const p = jet.attributes.position
    for (let j = 0; j <= 18; j++) {
      const u = j / 18
      const rad = 0.76 - 0.19 * u + 1.05 * Math.exp(-20 * u) + 0.66 * Math.exp(-18 * (1 - u))
      for (let k = 0; k <= 16; k++) {
        const angle = (Math.PI * k) / 8
        p.setXYZ(j * 17 + k, rad * Math.sin(angle), -rad * Math.cos(angle), (fall - 1) * u)
      }
    }
    jet.computeVertexNormals()
    const stream = moving(jet, coffee)
    stream.matrixAutoUpdate = false
    const pulse = moving(bead, caramel)
    const impact = moving(bead, eddy)
    const waves = [moving(wave, froth), moving(wave, froth)]
    const bubbles = Array.from({ length: 6 }, () => moving(bubble, froth))
    actions.push((t) => {
      const a = t + side
      const width = 1 + 0.106 * Math.sin(7 * a) + 0.056 * Math.cos(13 * a)
      const dx = hx - ox + 0.73 * Math.sin(5 * a) + 0.27 * Math.cos(11 * a)
      const dy = hy - oy + 0.44 * Math.cos(6 * a)
      // Shear around the fixed spout. The lower end stays inside the pool.
      stream.matrix.set(width, 0, dx / fall, ox, 0, width, dy / fall, oy, 0, 0, 1, top, 0, 0, 0, 1)
      stream.matrixWorldNeedsUpdate = true

      // A thicker, lighter thread accelerates down each jet. At the wrap
      // it is entirely hidden inside the stream, as are the wave endpoints.
      const phase = ((t * (8 + side)) / (2 * Math.PI) + (side > 0 ? 0.34 : 0.72)) % 1
      const u = phase * (0.48 + 0.52 * phase)
      const swell = Math.sin(Math.PI * phase)
      const w = width * (0.32 + 0.68 * swell)
      pulse.position.set(ox + dx * u, oy + dy * u, top + fall * u)
      pulse.scale.set(w, w, 0.22 + 4.6 * swell)
      pulse.rotation.set(-dy / fall, dx / fall, 0)
      const px = ox + dx,
        py = oy + dy
      impact.position.set(px, py, z - 0.18)
      impact.scale.set(2.06 * width, 1.84 * width, 0.46)
      for (const [i, ring] of waves.entries()) {
        const age = (phase + 0.5 * i) % 1
        const radius = 1.25 + 7.1 * age
        ring.position.set(px, py, z - 0.055)
        ring.rotation.z = a + 1.7 * i
        ring.scale.set(radius, radius * 0.93, 0.025 + 0.35 * Math.sin(Math.PI * age) * (1 - age))
      }
      for (const [i, speck] of bubbles.entries()) {
        const angle = a * side + 2.4 * i
        const radius = 2.1 + 0.76 * i + 0.54 * Math.sin(3 * a + i)
        const size = 0.18 + 0.23 * (0.5 + 0.5 * Math.sin(i * 7 + 4 * a))
        speck.position.set(px + radius * Math.cos(angle), py + radius * Math.sin(angle), z)
        speck.scale.set(size, size, size * 0.61)
      }
    })
  }
  return {
    root,
    dynamic,
    update(t) {
      for (const fn of actions) fn(t)
    },
  }
}
