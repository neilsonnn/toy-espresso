import { Matrix4, Quaternion, Vector3, MathUtils } from 'three/webgpu'
import orbit from './orbit.json'

const Z = new Vector3(0, 0, 1)
const detail = new Vector3(-36, -40, -85)
const wide = new Vector3(113, 85, -43)
const shot = new Vector3(4, -24, -84)
const views = {
  detail: { target: detail, aspect: 0.68 },
  whole: { target: wide, aspect: 1.46, fov: 24.6, eye: new Vector3(802, -1420, 386) },
  pour: { target: shot, aspect: 0.89, fov: 19, eye: new Vector3(230, -291, 41) },
}
const { clamp, lerp, degToRad, radToDeg } = MathUtils

export function rig(camera, canvas) {
  const eye = new Vector3(),
    tmp = new Vector3()
  const ori = new Quaternion(),
    q = new Quaternion(),
    tilt = new Quaternion(),
    heading = new Quaternion()
  const transition = { eye: new Vector3(), ori: new Quaternion(), fov: 0, t: 1 }
  let view = 'detail',
    pitch = 0,
    yaw = 0,
    zoom = 1
  const points = new Map()
  let span = 0
  function select(key) {
    transition.eye.copy(camera.position)
    transition.ori.copy(camera.quaternion)
    transition.fov = camera.fov
    transition.t = 0
    view = key
    yaw = pitch = 0
    zoom = 1
  }
  function update(t, dt) {
    const base = views[view]
    const target = base.target
    let fov = base.fov
    if (view === 'detail') {
      // The eighty samples include the original roll, arm length and hand sway.
      const frame = t * orbit.length
      const i = Math.floor(frame) % orbit.length
      const a = orbit[i],
        b = orbit[(i + 1) % orbit.length]
      eye.fromArray(a).lerp(tmp.fromArray(b), frame - i)
      ori.fromArray(a, 3).slerp(q.fromArray(b, 3), frame - i)
      fov = a[7]
    } else {
      eye
        .copy(base.eye)
        .sub(target)
        .applyAxisAngle(Z, 0.112 * Math.sin(t * 2 * Math.PI))
      eye.z += eye.length() * 0.025 * Math.sin(t * 4 * Math.PI)
      eye.add(target)
      ori.setFromRotationMatrix(new Matrix4().lookAt(eye, target, Z))
    }
    heading.setFromAxisAngle(Z, yaw)
    const side = tmp.set(1, 0, 0).applyQuaternion(ori)
    tilt.setFromAxisAngle(side, pitch)
    q.multiplyQuaternions(heading, tilt)
    eye.sub(target).applyQuaternion(q).add(target)
    ori.premultiply(q)
    const fit = Math.max(1, base.aspect / camera.aspect)
    fov = radToDeg(Math.atan(Math.tan(degToRad(fov / 2)) * fit * zoom)) * 2
    transition.t = Math.min(1, transition.t + dt * 2.25)
    const f = transition.t ** 2 * (3 - 2 * transition.t)
    camera.fov = lerp(transition.fov, fov, f)
    camera.position.lerpVectors(transition.eye, eye, f)
    camera.quaternion.slerpQuaternions(transition.ori, ori, f)
    camera.updateProjectionMatrix()
  }
  function distance() {
    const [a, b] = [...points.values()]
    return Math.hypot(a.x - b.x, a.y - b.y)
  }
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId)
    points.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (points.size === 2) span = distance()
  })
  canvas.addEventListener('pointermove', (e) => {
    const prev = points.get(e.pointerId)
    if (!prev) return
    points.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (points.size === 1) {
      yaw = clamp(yaw - (e.clientX - prev.x) * 0.0037, -1.34, 0.91)
      pitch = clamp(pitch - (e.clientY - prev.y) * 0.0031, -0.66, 0.19)
    } else {
      const gap = distance()
      if (gap && span) zoom = clamp((zoom * span) / gap, 0.47, 1.96)
      span = gap
    }
  })
  canvas.addEventListener('lostpointercapture', (e) => points.delete(e.pointerId))
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      zoom = clamp(zoom * Math.exp(clamp(e.deltaY, -100, 100) * 0.0018), 0.47, 1.96)
    },
    { passive: false },
  )
  canvas.addEventListener('dblclick', () => select(view))
  return { select, update }
}
