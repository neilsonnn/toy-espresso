import * as THREE from 'three/webgpu'

// Physically based materials for the path tracer (MeshPhysicalMaterial only).
// Colours are linear. Metals share one procedurally baked micro-surface
// (scratches, swirl marks, smudges) as a normal map + roughness map, tiled
// over box-projected uvs (see geometry.ts).

export const LABEL = {
  logo: 0,
  gauge: 1,
  rotary: 2,
  sticker: 3,
  knobCap: 4,
  wood: 5,
  cupPrint: 6,
  endGrain: 7,
  crema: 8,
  steelTint: 9,
  residue: 10,
} as const
export const LABEL_COUNT = 11

export interface DetailMaps {
  normal: THREE.DataTexture
  rough: THREE.DataTexture
  /** brushed-grain direction (rg) and strength (b), for the stainless panels */
  aniso: THREE.DataTexture
}

function dataTexture(d: Uint8Array, size: number, name: string) {
  const t = new THREE.DataTexture(d, size, size, THREE.RGBAFormat, THREE.UnsignedByteType)
  t.name = name
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.magFilter = THREE.LinearFilter
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.generateMipmaps = true
  t.colorSpace = THREE.NoColorSpace
  t.needsUpdate = true
  return t
}

/**
 * Split the packed detail bake into a tangent-space normal map and a roughness
 * map. Pass `into` to rewrite existing maps in place (e.g. the scratch amount changed).
 */
export function detailMaps(detail: Uint8Array, size: number, aniso: { data: Uint8Array; size: number }, into?: DetailMaps): DetailMaps {
  const nrm = into ? (into.normal.image.data as Uint8Array) : new Uint8Array(size * size * 4)
  const rgh = into ? (into.rough.image.data as Uint8Array) : new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    const o = i * 4
    const sx = (detail[o] / 255) * 2 - 1
    const sy = (detail[o + 1] / 255) * 2 - 1
    // n = normalize(-dh/du, -dh/dv, 1)
    const inv = 1 / Math.sqrt(sx * sx + sy * sy + 1)
    nrm[o] = (-sx * inv * 0.5 + 0.5) * 255
    nrm[o + 1] = (-sy * inv * 0.5 + 0.5) * 255
    nrm[o + 2] = (inv * 0.5 + 0.5) * 255
    nrm[o + 3] = 255
    const scratch = detail[o + 2] / 255
    const smudge = detail[o + 3] / 255
    // three reads roughness from G; material.roughness scales it
    // oily prints scatter the flash: they need to be clearly rougher than the polish
    const r = Math.min(1, 0.12 + 0.5 * scratch + 1.15 * smudge)
    rgh[o] = rgh[o + 1] = rgh[o + 2] = r * 255
    rgh[o + 3] = 255
  }
  if (into) {
    into.normal.needsUpdate = true
    into.rough.needsUpdate = true
    return into
  }
  return {
    normal: dataTexture(nrm, size, 'detail-normal'),
    rough: dataTexture(rgh, size, 'detail-rough'),
    aniso: dataTexture(aniso.data, aniso.size, 'detail-aniso'),
  }
}

/** materials that get the brushed-grain anisotropy (polished chrome stays isotropic) */
export const ANISO_MATERIALS = ['steel', 'steelTop', 'steelSoft', 'steelGrate', 'steelDark']

export function labelTextures(layers: Uint8Array[], size: number): THREE.DataTexture[] {
  return layers.map((d, i) => {
    const t = new THREE.DataTexture(d, size, size, THREE.RGBAFormat, THREE.UnsignedByteType)
    t.name = `label-${i}`
    t.colorSpace = THREE.SRGBColorSpace
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.magFilter = THREE.LinearFilter
    t.minFilter = THREE.LinearMipmapLinearFilter
    t.generateMipmaps = true
    t.needsUpdate = true
    return t
  })
}

type Mats = Record<string, THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial>

const lin = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace)

export function makeMaterials(detail: DetailMaps, labels: THREE.Texture[], anisotropy = 0): Mats {
  const P = (o: THREE.MeshPhysicalMaterialParameters) => new THREE.MeshPhysicalMaterial(o)
  const scratched = (base: number, normal: number) => ({
    normalMap: detail.normal,
    normalScale: new THREE.Vector2(normal, normal),
    roughnessMap: detail.rough,
    roughness: base / 0.12,
  })
  // old stainless in a flash photo reads darker and warmer than a fresh F0:
  // a lower, straw-tinted reflectance, unevenly discoloured by the tint map
  const steelF0 = lin(0.5, 0.455, 0.4)
  const tint = labels[LABEL.steelTint]
  const m: Mats = {
    // polished stainless body panels: mirror-ish with a lifetime of wiping
    // + a faint, broad clear-coat lobe: the haze of micro-scratches that spreads the flash into a grey sheen
    steel: P({ color: steelF0, map: tint, metalness: 1, clearcoat: 0.7, clearcoatRoughness: 0.38, ...scratched(0.04, 1.0) }),
    steelTop: P({ color: steelF0, map: tint, metalness: 1, clearcoat: 0.7, clearcoatRoughness: 0.38, ...scratched(0.035, 1.15) }),
    steelSoft: P({ color: lin(0.42, 0.39, 0.35), map: tint, metalness: 1, ...scratched(0.16, 0.9) }),
    steelGrate: P({ color: lin(0.48, 0.44, 0.39), map: tint, metalness: 1, clearcoat: 0.5, clearcoatRoughness: 0.4, ...scratched(0.12, 1.0) }),
    steelDark: P({ color: lin(0.26, 0.24, 0.21), map: tint, metalness: 1, ...scratched(0.3, 0.6) }),
    chrome: P({ color: lin(0.6, 0.58, 0.54), metalness: 1, ...scratched(0.022, 0.4) }),
    chromeWorn: P({ color: lin(0.5, 0.47, 0.42), metalness: 1, ...scratched(0.1, 0.8) }),
    // the spout: brushed, duller, coffee-stained chrome
    chromeBrushed: P({ color: lin(0.52, 0.48, 0.42), metalness: 1, ...scratched(0.12, 0.6) }),
    spoon: P({ color: lin(0.55, 0.53, 0.5), metalness: 1, ...scratched(0.09, 0.6) }),

    // portafilter handle: old bakelite — satin, a broad soft highlight and a
    // dusty sheen at grazing angles, never a mirror
    // black plastics: near-zero albedo and a weak, tight specular (F0 ≈ 0.016) so they
    // read as true black under the flash, with one crisp highlight
    portafilterBlack: P({ color: lin(0.0012, 0.0012, 0.0012), ior: 1.5, specularIntensity: 0.4, ...scratched(0.14, 0.06) }),
    // the hot-water knob and rocker paddle: glossy black thermoset
    blackGloss: P({ color: lin(0.0012, 0.0012, 0.0012), ior: 1.5, specularIntensity: 0.45, ...scratched(0.08, 0.12) }),
    // light grey plastic bezels around the red button and rocker switch
    greyBezel: P({ color: lin(0.2, 0.2, 0.2), roughness: 0.3, ior: 1.5 }),
    // the illuminated red button: saturated translucent red, lit from inside
    // translucent red plastic: a frosted lens over a dense scattering volume
    // (mean free path ~1 mm) that only lets red through, lit faintly from behind
    redButton: Object.assign(
      P({ color: 0xffffff, transmission: 1, roughness: 0.1, ior: 1.5, thickness: 0.005, attenuationColor: lin(0.2, 0.2, 0.2), attenuationDistance: 0.0018 }),
      // three-gpu-pathtracer extensions (KHR_materials_scatter); the constructor would drop them
      { scatterStrength: 1, multiscatterColor: lin(0.85, 0.012, 0.008), scatterAnisotropy: 0 },
    ),
    lampGlow: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: lin(1, 0.55, 0.3), emissiveIntensity: 2.5 }),
    rubberGrip: P({ color: lin(0.0015, 0.0015, 0.0015), roughness: 0.25, specularIntensity: 0.4, ior: 1.45 }),
    wireGreen: P({ color: lin(0.05, 0.35, 0.08), roughness: 0.4, ior: 1.5 }),
    wireYellow: P({ color: lin(0.7, 0.55, 0.02), roughness: 0.4, ior: 1.5 }),
    // matte black plastic plates and housings: under an on-camera flash anything
    // glossier throws a broad grey highlight straight back at the lens
    blackSatin: P({ color: lin(0.0015, 0.0015, 0.0015), ior: 1.5, specularIntensity: 0.4, ...scratched(0.18, 0.08) }),
    rubber: P({ color: lin(0.0015, 0.0015, 0.0015), roughness: 0.3, specularIntensity: 0.4, ior: 1.45 }),
    scaleTray: P({ color: 0xffffff, map: labels[LABEL.residue], ior: 1.5, specularIntensity: 0.5, ...scratched(0.22, 0.12) }),
    gasket: P({ color: lin(0.018, 0.016, 0.015), roughness: 0.6, ior: 1.45 }),
    grinder: P({ color: lin(0.018, 0.018, 0.02), ior: 1.5, ...scratched(0.4, 0.2) }),
    cavity: P({ color: lin(0.03, 0.028, 0.026), roughness: 0.75 }),

    ceramic: P({ color: lin(0.8, 0.79, 0.76), roughness: 0.045, ior: 1.52 }),
    ceramicFoot: P({ color: lin(0.62, 0.6, 0.56), roughness: 0.7, ior: 1.5 }),
    paperCup: P({ color: 0xffffff, map: labels[LABEL.cupPrint], roughness: 0.5, ior: 1.45 }),
    paperInside: P({ color: lin(0.8, 0.77, 0.7), roughness: 0.55, ior: 1.45 }),

    // espresso: a refractive volume; 3 mm of it transmits amber, 2 cm is near black
    espresso: P({
      color: 0xffffff,
      transmission: 1,
      roughness: 0.03,
      ior: 1.34,
      thickness: 0.003,
      attenuationColor: lin(0.62, 0.27, 0.06),
      attenuationDistance: 0.003,
    }),
    crema: P({ color: 0xffffff, map: labels[LABEL.crema], roughness: 0.3, ior: 1.4 }),

    logoPlate: P({ color: 0xffffff, map: labels[LABEL.logo], ior: 1.5, ...scratched(0.55, 0.12) }),
    gaugeDial: P({ color: 0xffffff, map: labels[LABEL.gauge], roughness: 0.55, ior: 1.5 }),
    glass: P({ color: 0xffffff, transmission: 1, roughness: 0, ior: 1.5, thickness: 0.0015 }),
    redLens: P({ color: lin(0.5, 0.012, 0.008), roughness: 0.08, ior: 1.5, emissive: lin(1, 0.025, 0.006), emissiveIntensity: 0.6 }),
    rotaryPlate: P({ color: 0xffffff, map: labels[LABEL.rotary], roughness: 0.2, specularIntensity: 0.4, ior: 1.5 }),
    sticker: P({ color: 0xffffff, map: labels[LABEL.sticker], roughness: 0.45, ior: 1.5 }),
    knobCap: P({ color: 0xffffff, map: labels[LABEL.knobCap], roughness: 0.18, ior: 1.5 }),
    whitePointer: P({ color: lin(0.8, 0.8, 0.78), roughness: 0.3, ior: 1.5 }),

    wood: P({ color: 0xffffff, map: labels[LABEL.wood], roughness: 0.7, ior: 1.5 }),
    endGrain: P({ color: 0xffffff, map: labels[LABEL.endGrain], roughness: 0.85, ior: 1.5 }),
    counter: P({ color: lin(0.5, 0.4, 0.32), map: labels[LABEL.wood], roughness: 0.5, ior: 1.5 }),

    bottle: P({ color: lin(0.95, 0.97, 0.98), transmission: 1, roughness: 0.02, ior: 1.5, thickness: 0.001 }),
    bluePlastic: P({ color: lin(0.01, 0.12, 0.55), roughness: 0.3, ior: 1.5 }),
    redPlastic: P({ color: lin(0.6, 0.02, 0.02), roughness: 0.3, ior: 1.5 }),
    orange: P({ color: lin(0.95, 0.32, 0.015), roughness: 0.35, ior: 1.5 }),

    // the photographer and camera, behind the lens: dark shapes the steel reflects
    photographer: P({ color: lin(0.02, 0.018, 0.017), roughness: 0.85, ior: 1.5 }),
    cameraBody: P({ color: lin(0.012, 0.012, 0.012), roughness: 0.35, ior: 1.5 }),
    // the flash window: an emissive rectangle, sampled as an area light
    flash: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: lin(1, 0.97, 0.92), emissiveIntensity: 1400 }),
  }
  for (const [k, v] of Object.entries(m)) v.name = k
  for (const k of ANISO_MATERIALS) {
    const mat = m[k] as THREE.MeshPhysicalMaterial
    mat.anisotropy = anisotropy
    mat.anisotropyMap = detail.aniso
  }
  return m
}
