import * as THREE from 'three/webgpu'

// A procedural HDR café interior (equirectangular, linear float radiance),
// ray-cast from the machine: plaster walls, dark wood floor, a daylight window
// behind the photographer, warm pendant lamps and a dim back bar.
// The flash dominates the image; this is what the polished steel reflects.

function hash(x: number, y: number) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
  return s - Math.floor(s)
}
function vnoise(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y)
  const fx = x - xi, fy = y - yi
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy)
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1)
  return (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy
}

const ROOM = { x0: -2.6, x1: 2.6, y0: -0.95, y1: 1.85, z0: -2.4, z1: 3.2 }
const LAMPS = [
  { p: [-0.7, ROOM.y1, 1.3], r: 0.2, c: [16, 11, 6.5] },
  { p: [1.1, ROOM.y1, 1.6], r: 0.2, c: [16, 11, 6.5] },
  { p: [0.3, ROOM.y1, -1.4], r: 0.16, c: [12, 8.5, 5] },
  { p: [-1.8, ROOM.y1, -0.4], r: 0.16, c: [10, 7, 4] },
]

function radiance(dx: number, dy: number, dz: number, out: number[]) {
  // nearest box face along the ray
  let t = Infinity
  let face = -1
  const test = (tt: number, f: number) => {
    if (tt > 0 && tt < t) {
      t = tt
      face = f
    }
  }
  if (dx > 0) test(ROOM.x1 / dx, 0)
  if (dx < 0) test(ROOM.x0 / dx, 1)
  if (dy > 0) test(ROOM.y1 / dy, 2)
  if (dy < 0) test(ROOM.y0 / dy, 3)
  if (dz > 0) test(ROOM.z1 / dz, 4)
  if (dz < 0) test(ROOM.z0 / dz, 5)
  const x = dx * t, y = dy * t, z = dz * t
  let r: number, g: number, b: number

  if (face === 3) {
    // floor: dark oiled boards
    const plank = Math.floor(x * 7)
    const k = 0.7 + 0.3 * hash(plank, 3) + 0.15 * (vnoise(x * 7, z * 0.8 + plank * 3) - 0.5)
    r = 0.028 * k
    g = 0.018 * k
    b = 0.011 * k
    // window light pool on the floor
    const pool = Math.exp(-((x - 0.8) ** 2) / 0.8 - ((z - 2.2) ** 2) / 0.6)
    r += 0.12 * pool
    g += 0.12 * pool
    b += 0.13 * pool
  } else if (face === 2) {
    // ceiling with pendant lamps
    r = 0.03
    g = 0.026
    b = 0.022
    for (const L of LAMPS) {
      const d = Math.hypot(x - L.p[0], z - L.p[2])
      if (d < L.r) {
        const e = 1 - (d / L.r) ** 6
        r += L.c[0] * e
        g += L.c[1] * e
        b += L.c[2] * e
      } else {
        const glow = 0.25 * Math.exp(-((d - L.r) ** 2) / 0.08)
        r += glow * 0.6
        g += glow * 0.42
        b += glow * 0.25
      }
    }
  } else {
    // plaster walls with a soft grime gradient
    const u = face <= 1 ? z : x
    const n = vnoise(u * 3, y * 3) * 0.6 + vnoise(u * 13, y * 13) * 0.4
    const k = 0.75 + 0.5 * n
    r = 0.06 * k
    g = 0.047 * k
    b = 0.034 * k
    // wainscot below the counter line
    if (y < -0.1) {
      r *= 0.45
      g *= 0.4
      b *= 0.38
    }
    // lamp wash on the upper walls
    const wash = Math.max(0, (y - 0.6) / 1.3)
    r *= 1 + 2.4 * wash
    g *= 1 + 2.0 * wash
    b *= 1 + 1.5 * wash

    if (face === 4) {
      // the big shop window behind the photographer
      // a small high window: the steel mostly reflects a dark room and the photographer
      if (x > 0.7 && x < 1.9 && y > 0.85 && y < 1.55) {
        const mull = Math.abs(((x + 0.6) % 0.7) - 0.35) > 0.33 || Math.abs(y - 0.8) < 0.025
        if (!mull) {
          const sky = 1 - Math.max(0, Math.min(1, (y - 0.05) / 1.5))
          // street outside: bright overcast sky above, darker facades below
          const facade = y < 0.55 ? 0.35 + 0.2 * vnoise(x * 4, y * 9) : 1
          r = (1.9 - 0.5 * sky) * facade
          g = (2.05 - 0.5 * sky) * facade
          b = (2.3 - 0.4 * sky) * facade
        } else {
          r = g = b = 0.02
        }
      }
    } else if (face === 0) {
      // side window, smaller and cooler
      if (z > -0.6 && z < 1.4 && y > 0.3 && y < 1.4) {
        const mull = Math.abs(((z + 0.6) % 0.5) - 0.25) > 0.235
        r = mull ? 0.02 : 1.1
        g = mull ? 0.02 : 1.25
        b = mull ? 0.02 : 1.5
      }
    } else if (face === 5) {
      // back bar shelves: bottles and tins catching the lamps
      if (y > 0.1 && y < 1.3 && x > -1.8 && x < 1.8) {
        const shelf = Math.abs(((y - 0.1) % 0.4) - 0.02) < 0.02
        if (shelf) {
          r = 0.12
          g = 0.09
          b = 0.06
        } else {
          const col = Math.floor(x * 9)
          const row = Math.floor((y - 0.1) / 0.4)
          const h = hash(col, row)
          const tall = ((y - 0.1) % 0.4) < 0.12 + 0.22 * hash(col, row + 7)
          if (tall && h > 0.35) {
            const hue = hash(col + 3, row)
            const v = 0.06 + 0.12 * hash(col, row + 3)
            r = v * (0.6 + 0.8 * hue)
            g = v * (0.5 + 0.4 * (1 - hue))
            b = v * (0.3 + 0.4 * hash(col + 9, row))
          }
        }
      }
    }
  }
  out[0] = r
  out[1] = g
  out[2] = b
}

export function makeEnvironment(width = 2048, height = 1024): THREE.DataTexture {
  const data = new Float32Array(width * height * 4)
  const c = [0, 0, 0]
  for (let j = 0; j < height; j++) {
    // three.js equirect: v = 0 at the bottom (−y)
    const theta = Math.PI * (1 - (j + 0.5) / height)
    const st = Math.sin(theta)
    const dy = Math.cos(theta)
    for (let i = 0; i < width; i++) {
      const phi = 2 * Math.PI * ((i + 0.5) / width) - Math.PI
      // matches three's equirectUv: u = atan(d.z, d.x) / 2π + 0.5
      const dx = st * Math.cos(phi)
      const dz = st * Math.sin(phi)
      radiance(dx, dy, dz, c)
      const o = (j * width + i) * 4
      data[o] = c[0]
      data[o + 1] = c[1]
      data[o + 2] = c[2]
      data[o + 3] = 1
    }
  }
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType)
  tex.mapping = THREE.EquirectangularReflectionMapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearFilter
  tex.wrapS = THREE.RepeatWrapping
  tex.colorSpace = THREE.LinearSRGBColorSpace
  tex.needsUpdate = true
  return tex
}

// ---------------------------------------------------------------- studio cards

interface Card {
  /** direction from the subject to the card's centre */
  dir: [number, number, number]
  /** half extents on the card plane, in tangent units (≈ radians for small cards) */
  w: number
  h: number
  radiance: [number, number, number]
}

/**
 * A product-photography lighting HDRI: pure black with a few white rectangular
 * light cards — two tall strips either side of the camera, an overhead
 * softbox, a long low strip in front, and a rim card behind. On polished steel
 * that reads as crisp light shapes on black. The camera looks down −z, so
 * "behind the camera" is +z.
 */
export function makeStudioCards(width = 2048, height = 1024): THREE.DataTexture {
  const cards: Card[] = (
  [
    { dir: [-0.72, 0.22, 0.66], w: 0.11, h: 0.75, radiance: [9, 8.6, 8] }, // key strip, left of camera
    { dir: [0.78, 0.18, 0.6], w: 0.08, h: 0.7, radiance: [6, 6, 6] }, // fill strip, right of camera
    { dir: [0.05, 1, 0.25], w: 0.55, h: 0.35, radiance: [7, 7, 7] }, // overhead softbox
    { dir: [0, -0.12, 1], w: 0.9, h: 0.035, radiance: [5, 5, 5] }, // long low strip in front
    { dir: [0.62, 0.32, -0.72], w: 0.16, h: 0.5, radiance: [7, 7, 7] }, // rim card behind right
    { dir: [-0.6, 0.45, -0.66], w: 0.1, h: 0.35, radiance: [4, 4, 4] }, // small kicker behind left
  ] as Card[]).map((c) => {
    const l = Math.hypot(...c.dir)
    return { ...c, dir: c.dir.map((v) => v / l) as [number, number, number] }
  })
  // card plane axes
  const frames = cards.map((c) => {
    const [cx, cy, cz] = c.dir
    // right = normalize(cross(refUp, c)); use z as the reference when the card is overhead
    const ref = Math.abs(cy) > 0.9 ? [0, 0, 1] : [0, 1, 0]
    let rx = ref[1] * cz - ref[2] * cy
    let ry = ref[2] * cx - ref[0] * cz
    let rz = ref[0] * cy - ref[1] * cx
    const rl = Math.hypot(rx, ry, rz)
    rx /= rl
    ry /= rl
    rz /= rl
    // up = cross(c, right)
    const ux = cy * rz - cz * ry
    const uy = cz * rx - cx * rz
    const uz = cx * ry - cy * rx
    return { r: [rx, ry, rz], u: [ux, uy, uz] }
  })
  const soft = (x: number, half: number, edge: number) => {
    const t = Math.max(0, Math.min(1, (half - Math.abs(x)) / edge))
    return t * t * (3 - 2 * t)
  }
  const data = new Float32Array(width * height * 4)
  for (let j = 0; j < height; j++) {
    const theta = Math.PI * (1 - (j + 0.5) / height)
    const st = Math.sin(theta)
    const dy = Math.cos(theta)
    for (let i = 0; i < width; i++) {
      const phi = 2 * Math.PI * ((i + 0.5) / width) - Math.PI
      const dx = st * Math.cos(phi)
      const dz = st * Math.sin(phi)
      let r = 0.0015, g = 0.0015, b = 0.0016
      cards.forEach((c, k) => {
        const along = dx * c.dir[0] + dy * c.dir[1] + dz * c.dir[2]
        if (along <= 0.2) return
        const f = frames[k]
        const x = (dx * f.r[0] + dy * f.r[1] + dz * f.r[2]) / along
        const y = (dx * f.u[0] + dy * f.u[1] + dz * f.u[2]) / along
        const m = soft(x, c.w, c.w * 0.12) * soft(y, c.h, c.h * 0.06)
        if (m > 0) {
          // softboxes are a touch hotter in the middle
          const falloff = 0.85 + 0.15 * (1 - Math.min(1, (x / c.w) ** 2))
          r += c.radiance[0] * m * falloff
          g += c.radiance[1] * m * falloff
          b += c.radiance[2] * m * falloff
        }
      })
      const o = (j * width + i) * 4
      data[o] = r
      data[o + 1] = g
      data[o + 2] = b
      data[o + 3] = 1
    }
  }
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType)
  tex.mapping = THREE.EquirectangularReflectionMapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearFilter
  tex.wrapS = THREE.RepeatWrapping
  tex.colorSpace = THREE.LinearSRGBColorSpace
  tex.needsUpdate = true
  return tex
}
