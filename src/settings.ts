import saved from './defaults.json'

// Every tunable in the panel. BUILTIN are the code defaults; src/defaults.json
// (written by "save as defaults" on the dev server) holds only what differs
// from them and is layered on top at load.

export const BUILTIN = {
  exposure: 1.0,
  /** what the scene is lit by and the steel reflects */
  envMap: 'dark studio' as 'dark studio' | 'b&w studio' | 'studio cards' | 'café' | 'room',
  environment: 1,
  /** turns the HDRI around the machine (degrees) to move windows and lamps in the reflections */
  envRotation: 0,
  /** flash power in stops over FLASH_BASE (+1 = twice the light) */
  flash: 2,
  fStop: 5.6,
  focus: 0.55,
  /** keep the portafilter in focus as the camera moves */
  autofocus: true,
  bounces: 10,
  /** amount of scratches, swirl marks and dings on the metal (1 = default, 0 = none) */
  scratches: 1,
  /** brushed-grain anisotropy on the stainless panels: stretches highlights across the grain */
  anisotropy: 0,
  /** reference photo overlay opacity (a viewing aid, never saved) */
  reference: 0,
  /** film-like S-curve after tone mapping: crushes the blacks, as in the photo (0 = plain AgX) */
  contrast: 0.4,
  /** auto follows the screen the window is on */
  display: 'auto' as 'auto' | 'hdr' | 'sdr',
  /** HDR peak as a multiple of SDR white; macOS clips at what the panel has spare */
  headroom: 4,
  render: {
    /** GPU time per frame the path step budget adapts to: more = faster cleanup, lower fps */
    frameMs: 24,
    /** average samples per pixel before the full-res render replaces the blocky preview */
    revealSamples: 4,
    /** cross-fade from preview to full-res (0 = hard cut) */
    revealFadeMs: 120,
    /** stop refining here and let the GPU rest (0 = never stop) */
    maxSamples: 2048,
    noise: 'sobol' as 'sobol' | 'blue noise' | 'pcg',
    /** render resolution as a fraction of the canvas */
    resolution: 1,
    /** while the camera moves, show a low-res frame sized to fit one frame's budget */
    lowResWhileMoving: true,
    /** blurs glossy reflections seen through rough surfaces to kill fireflies */
    fireflyFilter: 1,
  },
}

export type Settings = typeof BUILTIN
type Obj = Record<string, unknown>

const NOT_SAVED = new Set(['reference'])

/** Copy known keys from `src` into `dst` (same shape, same primitive types); unknown or mistyped keys are ignored. */
export function assignKnown(dst: Obj, src: Obj) {
  for (const [k, v] of Object.entries(src ?? {})) {
    if (!(k in dst)) continue
    const cur = dst[k]
    if (cur && typeof cur === 'object') {
      if (v && typeof v === 'object') assignKnown(cur as Obj, v as Obj)
    } else if (typeof v === typeof cur) {
      dst[k] = v
    }
  }
}

/** What differs from BUILTIN (nested), minus view-only keys. */
export function diffFromBuiltin(s: Obj, base: Obj = BUILTIN): Obj {
  const out: Obj = {}
  for (const [k, v] of Object.entries(s)) {
    if (NOT_SAVED.has(k)) continue
    const b = base[k]
    if (v && typeof v === 'object') {
      const d = diffFromBuiltin(v as Obj, b as Obj)
      if (Object.keys(d).length) out[k] = d
    } else if (v !== b) {
      out[k] = v
    }
  }
  return out
}

/** BUILTIN with the saved defaults on top. */
export function loadDefaults(): Settings {
  const d = structuredClone(BUILTIN)
  assignKnown(d as unknown as Obj, saved as Obj)
  return d
}
