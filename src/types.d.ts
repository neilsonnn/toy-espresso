declare module 'three-gpu-pathtracer/src/objects/PhysicalCamera.js' {
  import { PerspectiveCamera } from 'three'
  export class PhysicalCamera extends PerspectiveCamera {
    fStop: number
    apertureBlades: number
    apertureRotation: number
    focusDistance: number
    anamorphicRatio: number
    bokehSize: number
  }
}
