import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { PhysicalCamera } from 'three-gpu-pathtracer/src/objects/PhysicalCamera.js'
import { TILE, bentPath, curve, finalize, lathe, rbox, sweep, v3 } from './geometry'
import { PRINTS } from './textures'

// The scene, in metres. x right, y up (counter top at 0), z toward the camera.
// The machine's lower front panel (the backsplash behind the cups) is z = 0
// and the brew group's axis is x = 0. Proportions are taken from the reference
// photo (≈ 3.7 px/mm at the cups): espresso cups Ø 58 mm, a group head
// Ø 100 mm, spouts 19 mm either side, ~94 mm between spout tips and grate.

// Heights and sizes were fitted by back-projecting points of the photo through
// the home camera onto their depths (see the camera at the end).
export const GRATE_Y = 0.105 // top of the drip tray grate
export const GROUP_Z = 0.06 // brew group axis: the group sits fully under the top panel
export const GROUP_BOTTOM = 0.247 // where the portafilter locks in
const BODY_TOP = 0.279 // top of the lower body front
const TOP_UNDER = 0.2855 // underside of the top panel (a dark slot with wires between)
const TOP_FRONT = 0.12 // front face of the top panel
const TOP_TOP = 0.45
const TRAY_FRONT = 0.15 // drip tray front face
const MX0 = -0.24 // machine's left edge
const MX1 = 0.13 // machine's right edge, just past the pressure gauge
const MW = MX1 - MX0
const MCX = (MX0 + MX1) / 2
const SPOUT_DX = -0.012 // the spout hangs a little left of the group axis

type Mats = Record<string, THREE.Material>

export interface EspressoScene {
  scene: THREE.Scene
  camera: PhysicalCamera
  /** the orbit target of the home view */
  target: THREE.Vector3
  rig: THREE.Group
  portafilter: THREE.Group
  cups: { left: THREE.Group; paper: THREE.Group; right: THREE.Group }
  streams: THREE.Group
}

export function buildScene(M: Mats): EspressoScene {
  const scene = new THREE.Scene()

  const mesh = (geo: THREE.BufferGeometry, mat: string, uv: 'box' | 'keep' = 'box', tile?: number, off?: [number, number]) => {
    if (!M[mat]) throw new Error(`unknown material ${mat}`)
    const m = new THREE.Mesh(finalize(geo, uv, tile, off), M[mat])
    m.name = mat
    return m
  }
  const at = <T extends THREE.Object3D>(o: T, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): T => {
    o.position.set(x, y, z)
    o.rotation.set(rx, ry, rz)
    return o
  }
  const group = (name: string, ...kids: THREE.Object3D[]) => {
    const g = new THREE.Group()
    g.name = name
    if (kids.length) g.add(...kids)
    return g
  }
  /** box-uv offset that puts fingerprint `i` at local (x, y) on a +z face */
  const printAt = (i: number, x: number, y: number): [number, number] => [PRINTS[i].u - x / TILE, PRINTS[i].v - y / TILE]
  const facingZ = (g: THREE.BufferGeometry) => g.rotateX(Math.PI / 2) // lathe axis +y → +z

  // ------------------------------------------------------------ room
  scene.add(at(mesh(new THREE.BoxGeometry(1.8, 0.04, 1.4), 'counter', 'box', 0.7), 0, -0.02, 0.1))

  // ------------------------------------------------------------ machine body
  const body = group('machine')
  scene.add(body)
  // lower body: its polished front is the backsplash behind the cups
  body.add(at(mesh(rbox(MW, BODY_TOP, 0.45, 0.003), 'steel', 'box', TILE, printAt(0, 0.145, 0.2 - BODY_TOP / 2)), MCX, BODY_TOP / 2, -0.225))
  // the slot under the top panel: dark insides and a loom of wires
  body.add(at(mesh(new THREE.BoxGeometry(MW - 0.01, TOP_UNDER - BODY_TOP + 0.004, 0.02), 'cavity'), MCX, (BODY_TOP + TOP_UNDER) / 2, -0.04))
  // only a few short bits of the loom catch the light in the gap above the group
  const wires: Array<[string, number, number, number]> = [['wireGreen', -0.06, 0.2815, -0.016], ['wireYellow', -0.045, 0.2832, -0.02], ['redPlastic', 0.03, 0.2818, -0.022], ['whitePointer', 0.012, 0.283, -0.018]]
  wires.forEach(([mat, x, y, z]) => body.add(at(mesh(new THREE.CylinderGeometry(0.0012, 0.0012, 0.03, 12).rotateZ(Math.PI / 2), mat), x, y, z)))
  // control column with the rotary selector and a sticker
  body.add(at(mesh(rbox(0.062, 0.144, 0.03, 0.003), 'steel', 'box', TILE, printAt(1, -0.008, 0.05)), -0.102, 0.207, 0))
  const rotary = plateShape(0.039, 0.046, 0.0012, 0.007)
  body.add(at(mesh(new THREE.ExtrudeGeometry(rotary, { depth: 0.0018, bevelEnabled: false }), 'blackSatin'), -0.102, 0.247, 0.0152))
  body.add(at(mesh(shapeDecal(rotary), 'rotaryPlate', 'keep'), -0.102, 0.247, 0.0171))
  // selector: a big round black dial with a lever bar across it, white index stripe, centre screw
  body.add(at(mesh(facingZ(lathe([[0, 0], [0.0158, 0], [0.0162, 0.002], [0.0158, 0.0075], [0.014, 0.0085], [0, 0.0086]], 96)), 'blackSatin'), -0.1055, 0.2435, 0.0171))
  body.add(at(mesh(rbox(0.036, 0.0085, 0.0095, 0.0025), 'blackGloss'), -0.1085, 0.2435, 0.0255))
  body.add(at(mesh(rbox(0.009, 0.0028, 0.0012, 0.0006), 'whitePointer'), -0.0965, 0.2435, 0.0303))
  body.add(at(mesh(new THREE.CylinderGeometry(0.0018, 0.0018, 0.0012, 24).rotateX(Math.PI / 2), 'chromeWorn'), -0.1065, 0.2435, 0.0304))
  body.add(at(mesh(new THREE.SphereGeometry(0.0028, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2), 'chromeWorn'), -0.126, 0.272, 0.015))
  body.add(at(mesh(new THREE.CircleGeometry(0.0095, 64), 'sticker', 'keep'), -0.105, 0.211, 0.0152))

  // top panel: folded sheet steel with a crisp lower edge
  body.add(at(mesh(rbox(MW, TOP_TOP - TOP_UNDER, 0.535, 0.0025), 'steelTop', 'box', TILE, printAt(0, 0.09 + 0.055, -0.02)), MCX, (TOP_UNDER + TOP_TOP) / 2, TOP_FRONT - 0.2675))
  // hot-water knob: a fluted black grip, a glossy bezel, a cream cap printed with drops
  const KX = -0.143, KY = 0.319
  body.add(at(mesh(flutedCylinder(0.03, 0.026, 8), 'blackGloss'), KX, KY, TOP_FRONT + 0.013))
  body.add(at(mesh(facingZ(lathe([[0.0178, 0], [0.0238, 0], [0.025, 0.0025], [0.0245, 0.0066], [0.0218, 0.008], [0.019, 0.0068]], 96)), 'blackGloss'), KX, KY, TOP_FRONT + 0.026))
  body.add(at(mesh(planarUV(facingZ(lathe([[0, 0], [0.019, 0], [0.019, 0.0042], [0.0115, 0.0055], [0, 0.0058]], 96, 24)), 0.019), 'knobCap', 'keep'), KX, KY, TOP_FRONT + 0.026))
  // illuminated red button in a pale grey bezel (its top runs out of the photo's frame)
  body.add(at(mesh(rbox(0.026, 0.036, 0.003, 0.0012), 'greyBezel'), -0.09, 0.346, TOP_FRONT + 0.0015))
  body.add(at(mesh(new THREE.PlaneGeometry(0.016, 0.025), 'lampGlow', 'keep'), -0.09, 0.346, TOP_FRONT + 0.0031))
  body.add(at(mesh(rbox(0.0195, 0.029, 0.005, 0.0012), 'redButton'), -0.09, 0.346, TOP_FRONT + 0.006))
  // rocker switch: light grey frame, black housing, satin rocker with a red window
  body.add(at(mesh(rbox(0.031, 0.049, 0.004, 0.0015), 'greyBezel'), -0.025, 0.337, TOP_FRONT + 0.002))
  body.add(at(mesh(rbox(0.029, 0.047, 0.007, 0.0015), 'blackSatin'), -0.0255, 0.337, TOP_FRONT + 0.0045))
  body.add(at(mesh(rbox(0.025, 0.043, 0.008, 0.003), 'blackSatin'), -0.0255, 0.3365, TOP_FRONT + 0.009))
  body.add(at(mesh(rbox(0.01, 0.007, 0.004, 0.0012), 'redLens'), -0.0255, 0.351, TOP_FRONT + 0.0135))
  // pressure gauge: thick polished chrome bezel, printed dial, domed glass
  const bezel: [number, number][] = [[0.0225, 0], [0.027, 0], [0.0282, 0.002], [0.0284, 0.0055], [0.0274, 0.0085], [0.025, 0.0098], [0.0234, 0.0092], [0.0229, 0.007]]
  body.add(at(mesh(facingZ(lathe(bezel, 128, 48)), 'chrome'), 0.086, 0.318, TOP_FRONT))
  body.add(at(mesh(new THREE.CircleGeometry(0.0232, 96), 'gaugeDial', 'keep'), 0.086, 0.318, TOP_FRONT + 0.004))
  body.add(at(mesh(facingZ(lathe([[0, 0.0068], [0.014, 0.0066], [0.0233, 0.0058], [0.0233, 0.0049], [0.014, 0.0057], [0, 0.0059]], 96, 24)), 'glass'), 0.086, 0.318, TOP_FRONT))

  // brew group: stacked machined chrome cylinders under a flat cap, hung on a neck
  body.add(at(mesh(new THREE.CylinderGeometry(0.02, 0.02, GROUP_Z, 48).rotateX(Math.PI / 2), 'chrome'), 0, 0.266, GROUP_Z / 2))
  const groupHead: [number, number][] = [
    [0, 0.254], [0.046, 0.254], [0.0475, 0.2545], [0.048, 0.256], [0.048, 0.2572], [0.0495, 0.2578], [0.0502, 0.2588],
    [0.0505, 0.26], [0.0505, 0.2685], [0.0498, 0.2695], [0.0535, 0.2702], [0.0548, 0.2712], [0.055, 0.2742], [0.054, 0.2755],
    [0.011, 0.2755], [0.009, 0.2765], [0.009, 0.284], [0, 0.284],
  ]
  body.add(at(mesh(lathe(groupHead, 192), 'chrome'), 0, 0, GROUP_Z))
  body.add(at(mesh(lathe([[0.04, 0.2465], [0.0445, 0.2465], [0.0455, 0.25], [0.0448, 0.2542], [0.041, 0.2545]], 128, 24), 'gasket'), 0, 0, GROUP_Z))

  // steam wand: chrome pipe out from under the top panel, a ribbed rubber grip at the bend
  // steam wand: a bent chrome pipe — straight down out of the panel, a soft bend
  // to level, a short level run, a tighter bend back down, then a long straight
  // diagonal (the ribbed rubber grip sits just after that bend)
  const W0 = v3(-0.138, 0.3, 0.05), W1 = v3(-0.138, 0.268, 0.05), W2 = v3(-0.172, 0.268, 0.058), W3 = v3(-0.225, 0.13, 0.08)
  body.add(mesh(sweep(bentPath([W0, W1, W2, W3], [0.018, 0.01]), () => 0.0048, 160, 24, false), 'chrome'))
  const grip = new THREE.LineCurve3(W2.clone().lerp(W3, 0.1), W2.clone().lerp(W3, 0.3))
  body.add(mesh(sweep(grip, (t) => 0.0078 + 0.0011 * Math.pow(0.5 + 0.5 * Math.cos(Math.PI * 2 * 5 * t), 2), 96, 32), 'rubberGrip'))

  // drip tray, slotted grate, and the enamelled name plate
  body.add(at(mesh(rbox(MW, 0.083, TRAY_FRONT, 0.005), 'steel', 'box', TILE, printAt(2, 0.15, 0.0)), MCX, 0.0615, TRAY_FRONT / 2))
  body.add(at(mesh(rbox(MW - 0.01, 0.022, 0.4, 0.004), 'steelDark'), MCX, 0.011, -0.15))
  body.add(at(mesh(new THREE.PlaneGeometry(MW - 0.02, TRAY_FRONT - 0.006).rotateX(-Math.PI / 2), 'cavity'), MCX, 0.1005, TRAY_FRONT / 2))
  body.add(mesh(grate(), 'steelGrate'))
  const nameplate = plateShape(0.148, 0.055, 0.004)
  body.add(at(mesh(new THREE.ExtrudeGeometry(nameplate, { depth: 0.0015, bevelEnabled: false }), 'steelDark'), -0.084, 0.0735, TRAY_FRONT))
  body.add(at(mesh(shapeDecal(nameplate), 'logoPlate', 'keep'), -0.084, 0.0735, TRAY_FRONT + 0.0016))

  // ------------------------------------------------------------ scale (on the tray, overhanging the front)
  // a thick black plastic base (coffee dried on it), a ribbed rubber pad, an orange button
  const ribs = mergeGeometries(Array.from({ length: 15 }, (_, i) => new THREE.BoxGeometry(0.11, 0.006, 0.0034).translate(0, 0.029, -0.0476 + i * 0.0068)))
  const scale = group(
    'scale',
    at(mesh(rbox(0.135, 0.02, 0.125, 0.005), 'scaleTray'), 0, 0.01, 0),
    at(mesh(rbox(0.118, 0.007, 0.106, 0.003), 'rubber'), 0, 0.0225, 0),
    mesh(ribs, 'rubber'),
    at(mesh(rbox(0.006, 0.009, 0.015, 0.002), 'orange'), 0.0685, 0.01, 0.035),
  )
  scene.add(at(scale, 0.055, GRATE_Y, 0.09, 0, -0.12))
  const SCALE_TOP = GRATE_Y + 0.032

  // ------------------------------------------------------------ cups
  const cup = (name: string, withCrema: boolean) => {
    const k = 0.8 // a 58 mm espresso cup
    const profile: [number, number][] = (
      [
        [0, 0], [0.017, 0], [0.0195, 0.0008], [0.0205, 0.004], [0.0225, 0.0065], [0.026, 0.013], [0.03, 0.024],
        [0.0335, 0.037], [0.0358, 0.049], [0.0368, 0.0565], [0.0366, 0.0592], [0.0356, 0.0602], [0.0345, 0.0595],
        [0.034, 0.0575], [0.0328, 0.049], [0.03, 0.037], [0.026, 0.025], [0.021, 0.016], [0.015, 0.0105], [0.008, 0.0092], [0, 0.009],
      ] as [number, number][]
    ).map(([r, y]) => [r * k, y * k])
    const handle = curve(v3(0.03, 0.045, 0), v3(0.045, 0.047, 0), v3(0.0515, 0.034, 0), v3(0.046, 0.021, 0), v3(0.028, 0.02, 0))
    const g = group(name, mesh(lathe(profile, 128, 160), 'ceramic'), mesh(sweep(handle, () => 0.0042, 64, 20).scale(k, k, k), 'ceramic'))
    if (withCrema) g.add(at(mesh(new THREE.CircleGeometry(0.0242, 96), 'crema', 'keep'), 0, 0.0248, 0, -Math.PI / 2))
    g.userData.dynamic = true
    return g
  }
  const CUP_H = 0.0602 * 0.8
  const right = at(cup('cup-right', true), 0.003, SCALE_TOP, 0.083, 0, 1.0)
  const left = at(cup('cup-left', false), -0.15, GRATE_Y + CUP_H, 0.07, 0, 0, Math.PI)

  // paper cup (6 oz): printed outer wall (uv v ∝ height), rolled rim, plain inside
  const wall: THREE.Vector2[] = []
  for (let i = 0; i <= 32; i++) {
    const t = i / 32
    wall.push(new THREE.Vector2(0.025 + 0.009 * t, 0.002 + 0.085 * t))
  }
  const paper = group(
    'cup-paper',
    at(mesh(lathe(wall, 128), 'paperCup', 'keep'), 0, 0, 0, 0, Math.PI - 0.15),
    mesh(lathe([[0, 0.0005], [0.024, 0.0005], [0.0251, 0.002]], 96), 'paperInside'),
    mesh(lathe([[0.034, 0.087], [0.0355, 0.0876], [0.036, 0.089], [0.0355, 0.0904], [0.034, 0.091], [0.0332, 0.0897], [0.0332, 0.0876]], 128, 24), 'paperInside'),
    mesh(lathe([[0.0332, 0.0876], [0.0288, 0.05], [0.0243, 0.012], [0, 0.0115]], 128), 'paperInside'),
    at(mesh(new THREE.CircleGeometry(0.0285, 96), 'crema', 'keep'), 0, 0.04, 0, -Math.PI / 2),
  )
  paper.userData.dynamic = true
  at(paper, -0.055, GRATE_Y, 0.048)
  scene.add(left, paper, right)

  // ------------------------------------------------------------ portafilter (locked in, handle swung left)
  // the handle points mostly at the camera (fitted: tip near the photo's (255, 700) px)
  const yaw = -0.43
  const tilt = 0.22
  // long bakelite handle: a collar at the neck, then swelling to a rounded end
  const handleGeo = lathe(
    [
      [0, 0], [0.0105, 0], [0.0125, 0.003], [0.0128, 0.009], [0.0118, 0.014], [0.0117, 0.022], [0.0125, 0.045], [0.0142, 0.08],
      [0.0158, 0.11], [0.0168, 0.13], [0.0168, 0.142], [0.0155, 0.152], [0.0122, 0.159], [0.0065, 0.1625], [0, 0.163],
    ],
    72,
    96,
  ).rotateX(Math.PI / 2 + tilt)
  // double spout: a wide flattened chrome arch, the outlets at its ends
  const arch = curve(v3(-0.017, -0.017, 0), v3(-0.0155, -0.009, 0), v3(-0.0095, -0.0035, 0), v3(0, -0.0015, 0), v3(0.0095, -0.0035, 0), v3(0.0155, -0.009, 0), v3(0.017, -0.017, 0))
  const spout = group(
    'spout',
    at(mesh(new THREE.CylinderGeometry(0.0072, 0.0082, 0.008, 48), 'chromeBrushed'), 0, 0.002, 0),
    mesh(sweep(arch, () => 0.003, 96, 28, true, [0.8, 2.1]), 'chromeBrushed'),
  )
  // the spout hangs ~12 mm left of the group axis in the photo; keep its outlets over the two cups
  spout.position.copy(new THREE.Vector3(SPOUT_DX, -0.03, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), -yaw))
  spout.rotation.y = -yaw
  const portafilter = group(
    'portafilter',
    mesh(lathe([[0, -0.024], [0.018, -0.0238], [0.026, -0.0225], [0.031, -0.0205], [0.0335, -0.0175], [0.0342, -0.013], [0.0342, -0.004], [0.0358, -0.0034], [0.0364, -0.001], [0.033, 0]], 128), 'chrome'),
    at(mesh(rbox(0.014, 0.006, 0.01, 0.002), 'chromeWorn'), 0.04, -0.003, 0),
    at(mesh(rbox(0.014, 0.006, 0.01, 0.002), 'chromeWorn'), -0.04, -0.003, 0),
    mesh(sweep(curve(v3(0, -0.01, 0.024), v3(0, -0.0108, 0.034), v3(0, -0.0118, 0.043)), () => 0.0082, 24, 24), 'chrome'),
    at(mesh(handleGeo, 'portafilterBlack'), 0, -0.0118, 0.041),
    spout,
  )
  portafilter.userData.dynamic = true
  scene.add(at(portafilter, 0, GROUP_BOTTOM, GROUP_Z, 0, yaw))

  // ------------------------------------------------------------ espresso streams
  const streamGeo = (x: number, y0: number, y1: number, seed: number) => {
    const pts: THREE.Vector3[] = []
    for (let i = 0; i <= 8; i++) {
      const t = i / 8
      pts.push(v3(x + 0.0004 * Math.sin(seed + t * 9) * t, y0 + (y1 - y0) * t, GROUP_Z + 0.0003 * Math.cos(seed * 2 + t * 7) * t))
    }
    return sweep(curve(...pts), (t) => 0.0016 - 0.0006 * Math.sqrt(t), 96, 20)
  }
  const tipY = GROUP_BOTTOM - 0.03 - 0.017 - 0.002
  const streams = group(
    'streams',
    mesh(streamGeo(SPOUT_DX + 0.017, tipY, SCALE_TOP + 0.0248, 1.3), 'espresso'),
    mesh(streamGeo(SPOUT_DX - 0.017, tipY, GRATE_Y + 0.04, 4.1), 'espresso'),
  )
  streams.userData.dynamic = true
  scene.add(streams)

  // ------------------------------------------------------------ camera, flash, photographer
  // ~42 cm from the group, at 25 cm, tilted ~10° down, as in the reference
  const camera = new PhysicalCamera(49, 4 / 5, 0.01, 20)
  const target = new THREE.Vector3(-0.045, 0.168, 0)
  camera.position.set(-0.045, 0.25, 0.47)
  camera.lookAt(target)
  camera.fStop = 5.6
  camera.apertureBlades = 6
  camera.focusDistance = 0.45
  camera.updateMatrixWorld()

  // the rig follows the camera; its local −z is the view direction
  const flash = mesh(new THREE.PlaneGeometry(0.032, 0.016).rotateY(Math.PI), 'flash', 'keep')
  const rig = group(
    'camera-rig',
    at(mesh(rbox(0.13, 0.08, 0.045, 0.01), 'cameraBody'), 0.01, 0, 0.0475),
    at(mesh(new THREE.CylinderGeometry(0.02, 0.021, 0.02, 48).rotateX(Math.PI / 2), 'cameraBody'), 0, 0, 0.016),
    at(mesh(rbox(0.045, 0.026, 0.03, 0.004), 'cameraBody'), -0.035, 0.055, 0.0158),
    at(flash, -0.035, 0.055, 0),
    at(mesh(new THREE.SphereGeometry(0.1, 48, 24), 'photographer'), 0.03, 0.03, 0.16),
    at(mesh(new THREE.SphereGeometry(0.28, 48, 24).scale(1.1, 1.3, 0.6), 'photographer'), 0.02, -0.33, 0.3),
  )
  rig.userData.dynamic = true
  rig.matrixAutoUpdate = false
  rig.matrix.copy(camera.matrixWorld)
  scene.add(rig)

  return { scene, camera, target, rig, portafilter, cups: { left, paper, right }, streams }
}

/** Slotted drip-tray grate: long slots running side to side, in three blocks between solid dividers. */
function grate(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const y = GRATE_Y - 0.001
  const x0 = MX0 + 0.005
  const x1 = MX1 - 0.005
  const z0 = 0.003
  const z1 = TRAY_FRONT - 0.003
  const box = (xa: number, xb: number, za: number, zb: number) =>
    parts.push(new THREE.BoxGeometry(xb - xa, 0.002, zb - za).translate((xa + xb) / 2, y, (za + zb) / 2))
  const rim = 0.012
  box(x0, x1, z0, z0 + rim)
  box(x0, x1, z1 - rim, z1)
  // solid end strips and two dividers split the grate into three blocks
  const cols = [x0, -0.11, 0.0, x1]
  box(x0, x0 + rim, z0 + rim, z1 - rim)
  box(x1 - rim, x1, z0 + rim, z1 - rim)
  for (const xd of [-0.11, 0.0]) box(xd - rim / 2, xd + rim / 2, z0 + rim, z1 - rim)
  // bars running along x, 4 mm wide with 3.5 mm slots between them
  for (let z = z0 + rim + 0.0035; z < z1 - rim - 0.004; z += 0.0075) {
    for (let c = 0; c < 3; c++) {
      const xa = cols[c] + (c === 0 ? rim : rim / 2)
      const xb = cols[c + 1] - (c === 2 ? rim : rim / 2)
      box(xa, xb, z, z + 0.004)
    }
  }
  return mergeGeometries(parts)
}

/** A cylinder along +z whose radius ripples with `lobes` rounded flutes (a knob grip). */
function flutedCylinder(R: number, length: number, lobes: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(R, R, length, 192, 1, false)
  const p = g.attributes.position
  const v = new THREE.Vector3()
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i)
    const r = Math.hypot(v.x, v.z)
    if (r < 1e-6) continue
    const a = Math.atan2(v.x, v.z)
    // rounded lobes with narrow valleys between them
    const f = 0.8 + 0.2 * Math.pow(0.5 + 0.5 * Math.cos(lobes * a), 0.6)
    p.setXYZ(i, (v.x / r) * r * f, v.y, (v.z / r) * r * f)
  }
  g.computeVertexNormals()
  return g.rotateX(Math.PI / 2)
}

/** Replace uvs with a planar xy projection over a disc of radius R (for printed caps). */
function planarUV(g: THREE.BufferGeometry, R: number): THREE.BufferGeometry {
  const p = g.attributes.position
  const uv = new Float32Array(p.count * 2)
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = p.getX(i) / (2 * R) + 0.5
    uv[i * 2 + 1] = p.getY(i) / (2 * R) + 0.5
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  return g
}

/** A rounded rectangle centred on the origin, optionally with its top-right corner chamfered. */
function plateShape(w: number, h: number, r: number, chamfer = 0): THREE.Shape {
  const s = new THREE.Shape()
  const x0 = -w / 2, x1 = w / 2, y0 = -h / 2, y1 = h / 2
  s.moveTo(x0 + r, y0)
  s.lineTo(x1 - r, y0)
  s.quadraticCurveTo(x1, y0, x1, y0 + r)
  if (chamfer > 0) {
    s.lineTo(x1, y1 - chamfer)
    s.lineTo(x1 - chamfer, y1)
  } else {
    s.lineTo(x1, y1 - r)
    s.quadraticCurveTo(x1, y1, x1 - r, y1)
  }
  s.lineTo(x0 + r, y1)
  s.quadraticCurveTo(x0, y1, x0, y1 - r)
  s.lineTo(x0, y0 + r)
  s.quadraticCurveTo(x0, y0, x0 + r, y0)
  return s
}

/** The front face of a plate shape, with uvs spanning its bounds 0..1 (for printed artwork). */
function shapeDecal(shape: THREE.Shape): THREE.BufferGeometry {
  const g = new THREE.ShapeGeometry(shape, 12)
  g.computeBoundingBox()
  const bb = g.boundingBox!
  const p = g.attributes.position
  const uv = new Float32Array(p.count * 2)
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = (p.getX(i) - bb.min.x) / (bb.max.x - bb.min.x)
    uv[i * 2 + 1] = (p.getY(i) - bb.min.y) / (bb.max.y - bb.min.y)
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  return g
}
