import * as THREE from 'three/webgpu'
import { Fn, agxToneMapping, dot, exp, float, max, mix, screenUV, texture, uniform, vec3, vec4 } from 'three/tsl'

/**
 * The final display transform, HDR-aware.
 *
 * The path tracer writes linear radiance into `target` (half float). This pass
 * tone-maps it with AgX — the SDR look — and, on an HDR (EDR) screen, lets
 * highlights above diffuse white rise further toward `headroom` × SDR white, so
 * the flash glints in the chrome and the window reflections really glow. The
 * midtones are the same in both modes.
 *
 * The renderer must be created with `outputType: HalfFloatType`: the canvas is
 * then rgba16float with WebGPU's "extended" tone mapping, so values above 1.0
 * reach the display instead of being clipped. On an SDR screen `headroom` is 1
 * and this is plain AgX.
 */
export class Display {
  readonly target = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false })
  readonly exposure = uniform(1)
  /** peak brightness as a multiple of SDR white (1 = SDR) */
  readonly headroom = uniform(1)
  /** film-like S-curve strength applied to the SDR image (0 = none) */
  readonly contrast = uniform(0.4)
  private quad: THREE.QuadMesh

  constructor() {
    const mat = new THREE.MeshBasicNodeMaterial()
    const tex = texture(this.target.texture, screenUV)
    mat.colorNode = Fn(() => {
      const hdr = tex.rgb.mul(this.exposure).max(0)
      // (the TSL typings return an untyped Node here)
      const sdr = vec3(agxToneMapping(hdr, float(1)) as any).toVar()
      // print contrast: an S-curve in display space that crushes the blacks like the film scan
      const p = sdr.pow(1 / 2.2)
      sdr.assign(mix(p, p.mul(p).mul(p.mul(-2).add(3)), this.contrast).pow(2.2))
      // AgX reaches white only at ~16× diffuse white; above ~1× the extra
      // headroom is handed out on an exponential shoulder
      const lum = dot(hdr, vec3(0.2126, 0.7152, 0.0722))
      const over = lum.sub(1).max(0)
      const extra = this.headroom.sub(1).mul(float(1).sub(exp(over.div(-2.5))))
      // keep some of the highlight's hue, drift toward white as it brightens
      const peak = max(sdr.x, max(sdr.y, sdr.z)).max(1e-4)
      return vec4(sdr.add(mix(sdr.div(peak), vec3(1), 0.5).mul(extra)), 1)
    })()
    this.quad = new THREE.QuadMesh(mat)
  }

  render(renderer: THREE.WebGPURenderer) {
    this.quad.render(renderer)
  }
}

const hdrQuery = typeof matchMedia === 'function' ? matchMedia('(dynamic-range: high)') : null

/** Whether the screen the window is on can show HDR; `onChange` fires when the window moves screens. */
export function watchHDR(onChange: (hdr: boolean) => void): boolean {
  hdrQuery?.addEventListener('change', (e) => onChange(e.matches))
  return hdrQuery?.matches ?? false
}
