import * as T from 'three/webgpu'
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js'
import {
  vec3,
  mix,
  convertToTexture,
  wgslFn,
  texture3D,
  screenCoordinate,
  screenUV,
  vec4,
} from 'three/tsl'
import master from './master.json' with { type: 'json' }

export const cycles = master.settings
// A 48³ display LUT includes Blender's AgX contrast look and the scene's
// custom RGB curves. Index in linear exposure space, using log spacing.
export async function displayLUT() {
  const img = await createImageBitmap(await (await fetch('./pbr/agx.png')).blob(), {
    colorSpaceConversion: 'none',
  })
  const ctx = new OffscreenCanvas(48 * 48, 48).getContext('2d')
  ctx.drawImage(img, 0, 0)
  img.close()
  const lut = new T.Data3DTexture(
    new Uint8Array(ctx.getImageData(0, 0, 48 * 48, 48).data.buffer),
    48,
    48,
    48,
  )
  lut.magFilter = lut.minFilter = T.LinearFilter
  lut.needsUpdate = true
  return lut
}
const negative = wgslFn(`
fn printCoordinate(rgb:vec3f,xy:vec2f,at:vec2f,controls:vec2f)->vec3f{
 let d=vec2f(at.x,1.-at.y)-vec2f(.508,.526);
 let field=1.-.442*.92*dot(d,d);
 var c=max(rgb,vec3f(0.))*field*vec3f(1.008,.994,.974)+vec3f(.0168,.0118,.021);
 let luma=vec3f(.2126,.7152,.0722);
 let m=dot(c,luma);
 c*=1.+.156/(1.+5.41*m*m);
 let grain=fract(52.982*fract(dot(xy,vec2f(.06711056,.00583715))))-.5;
 c*=1.+controls.y*grain*.213/(1.+3.21*dot(c,luma));
 c=mix(vec3f(dot(c,luma)),c,1.055);
 return (clamp(log2(1.+max(c,vec3f(0.))*controls.x*1024.)/19.,vec3f(0.),vec3f(1.))*47.+.5)/48.;
}`)
const linear = wgslFn(`fn displayLinear(c:vec3f)->vec3f{
 return select(c/12.92,pow((c+.055)/1.055,vec3f(2.4)),c>vec3f(.04045));
}`)
export function print(color, film, profile) {
  // Restrict lens scatter to the exposed portion above the print shoulder.
  const source = convertToTexture(vec4(color, 1))
  const radius = screenUV.sub(0.5)
  const r2 = radius.dot(radius).mul(4)
  const warped = screenUV.add(radius.mul(r2).mul(0.00063))
  const shift = radius.mul(r2).mul(0.00041)
  const lens = vec3(
    source.sample(warped.add(shift)).r,
    source.sample(warped).g,
    source.sample(warped.sub(shift)).b,
  )
  const frame = convertToTexture(vec4(lens, 1))
  const silver = convertToTexture(vec4(frame.rgb.sub(1.36).clamp(0, 46), 1))
  const local = gaussianBlur(silver, 1, 1, { resolutionScale: 0.5 })
  const glow = gaussianBlur(silver, 1, 2, { resolutionScale: 0.2 })
  const base = mix(frame.rgb, gaussianBlur(frame, 0.56, 1).rgb, 0.084)
  const exposed = base.add(local.rgb.mul(vec3(1, 0.454, 0.229)).mul(0.103)).add(glow.rgb.mul(0.068))
  const uvw = negative(exposed, screenCoordinate.xy, screenUV, film)
  return vec4(linear(texture3D(profile, uvw).rgb), 1)
}

export function fixtures(scene, lens, root, options) {
  const lights = []
  // Blender's normalized rectangles use watts and mm². The web path
  // tracer takes emitted radiance and metre-scale area.
  for (const spec of cycles.lights) {
    const isFlash = spec.name === 'On-camera • daylight flash'

    const [w, h] = spec.size.map((x) => x * 0.001)
    const light = new T.RectAreaLight(new T.Color(...spec.rgb), 1, w, h)
    light.isCircular = ['DISK', 'ELLIPSE'].includes(spec.shape)
    light.name = spec.name
    light.userData.receiver = spec.mask
    light.userData.exclude = spec.diffuse ? (spec.glossy ? 0 : 2) : 1
    const p = new T.Vector3(...spec.position).multiplyScalar(0.001)
    const q = new T.Quaternion(...spec.rotation)
    const physicalPower = (spec.watts * 1e-6) / Math.PI
    scene.add(light)
    lights.push({ light, p, q, spec, isFlash, physicalPower })
  }
  const cups = new T.Vector3(0, -0.09, 0.02)
  return () => {
    // Match the flash exposure as the Pour camera moves inside one metre.
    // Keep the original energy for the reference orbit and the wide view.
    const flashPower = options.flash * Math.min(1, lens.position.distanceToSquared(cups))
    for (const { light, p, q, spec, isFlash, physicalPower } of lights) {
      const frame = spec.tracked ? lens : root
      light.position.copy(p).applyQuaternion(frame.quaternion).add(frame.position)
      light.quaternion.copy(frame.quaternion).multiply(q)
      if (isFlash) {
        light.width = options.softness * 0.001
        light.height = (light.width * spec.size[1]) / spec.size[0]
      }
      light.intensity =
        (physicalPower * (isFlash ? flashPower : 1)) /
        (light.width * light.height * (light.isCircular ? Math.PI / 4 : 1))
      light.updateMatrixWorld()
    }
  }
}
