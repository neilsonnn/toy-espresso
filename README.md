# Toy Espresso

[![Linea Classic EE, first frame](public/radiance-portrait.webp)](public/radiance-portrait.webp)

An interactive WebGPU path trace of the La Marzocco Linea Classic EE from the Crema Blender scene. The espresso pours as soon as the preview fades. The camera follows the four-second Blender loop with the flash attached. Drag to orbit, scroll or pinch to zoom, and double-click to reframe.

## Run locally

Use Node 22.12 or newer and a hardware-accelerated WebGPU browser on localhost or HTTPS.

```sh
npm ci
npm run dev
```

To serve the production build, run `npm run build` and `npm run preview`. A static host can serve the contents of `dist/` at any subdirectory.

## Controls

The split circle in the bottom right compares raw and denoised output. The gear beside it opens lil-gui, which loads on first use. Press Escape or click outside to close it. The **Camera** menu switches between Detail, Pour and Wide.

## Framing and speed

- **Desktop** keeps the original 4:5 photo framing. In Render settings, **Viewport** changes the size of the centered canvas from 25% to 100% of the largest frame that fits. Picking a size returns to native rendering with one output pixel per CSS pixel. The camera framing stays fixed. Append `?viewport=50` to open at half width and height, tracing one quarter as many pixels.
- **Mobile** fills the page in either orientation. Touch devices with coarse pointers and no hover use an adjustable output limit. The desktop viewport setting has no effect here.
- **Play** or **Space** pauses and resumes both the pour and camera. Pausing lets the frame converge to 64 samples by default. Use `?still` to open paused. Turn off **Motion → Camera orbit** to hold the framing while the pour continues.
- **Samples per frame** controls the work submitted per update. **Paused samples** controls convergence. **Path bounces** sets the total depth. Lowering these settings can increase noise or remove reflections.
- **Upscaling** is optional and independent of the canvas dimensions. Compare Temporal, Spatial, Bilinear and Native. The pixel readout shows the traced and displayed sizes when they differ. The temporal mode uses a depth and motion pass.
- **Denoiser** or **D** toggles the current renderer’s filter. **Compare** shows the same frame raw on the left and filtered on the right. Turning denoising off exits the split view. Both renderers share these settings.
- **OIDN** has fast and balanced networks and a mix slider. Lighting and finish controls include flash size and energy, environment intensity, exposure, bump strength, grain and a clay study.

## Optional local Radiance renderer

Press **R** or use **Render settings → Radiance renderer**. The switch preserves the camera, playback position and denoiser settings. Radiance uses its own learned reconstruction. Enable **Refine when still** for progressive integration when denoising the full frame. **Live samples** sets the sample count for Radiance independently of the Three.js settings.

On localhost, the viewer starts in Radiance when the kit is installed. Other builds use Three.js and OIDN by default. Add `?radiance=0` to start in Three.js, or `?viewport=50` for a smaller moving frame. The first switch compiles the shaders and builds the scene hierarchy. Resizing rebuilds the kit at the new resolution. The original renderer remains available if the kit fails to start.

The optional script and learned weights stay outside the repository and production build. The local Vite dev and preview servers read `../.espresso-radiance/radiance-kit/radiance.js` or the file named by `RADIANCE_KIT`. With the server running, use `node tools/check-radiance.mjs` to exercise both directions of the switch in Chrome.

Radiance uses its own geometry, motion and lighting buffers. Visibility is full resolution and lighting runs on a grid with half the width and height. The adapter supplies the evaluated meshes, calibrated linear material factors, a subset of the scratch facets, moving streams, camera, flash, unlinked area lights and a reduced HDR environment. The local adapter extends the kit’s material lookup with a small WGSL sampler. Both renderers share the oak and walnut WebP images and the procedural crema texture. The shader samples the same images for primary visibility and reflected rays. The original kit on disk is unchanged. The kit has a different display transform and simpler material inputs for other surfaces. Three.js retains the full texture maps, object-linked lighting and AgX look.

## Rendering

[Three GPU Path Tracer](https://github.com/gkjohnson/three-gpu-pathtracer) traces the mesh in metres. The exporter keeps separate geometry for light receivers sharing one material and preserves the small scoring ribbons. The bundled maps sample Cycles materials in object space. The GGX conversion matches the two roughness axes at each finish's mean roughness. The display transform uses a 48³ LUT sampled from Blender's AgX Medium High Contrast look and custom curves.

The source settings include 64 samples, eight bounces, two diffuse, five glossy, three transmission, eight transparent, direct and indirect clamps of 34 and 12, and −1.328 EV. The web image approximates the Blender material graphs, texture filtering, lens scatter and grain. The pour is procedural. Both renderers animate tapered jets, pulses of lighter espresso, small bubbles and expanding ripples at the impact points. The coffee level stays constant across the loop. For the Pour close-up, flash energy scales with the squared camera distance inside one metre to preserve the crema highlights.

The rig has 116 area lights, including 30 restricted to particular objects. The tracer estimates direct lighting by sampling one source at a bounce. It still scans the light list to compute weights and test for hits. The Vite adapter in `tools/cycles-lights.mjs` adds light linking and per-lobe controls to version 0.0.30. Check the adapter and auxiliary texture packing before upgrading the tracer.

[pmndrs/denoiser](https://github.com/pmndrs/denoiser) filters accumulated HDR colour with albedo and normal guides on the same GPU. The Open Image Denoise weights under `public/oidn` come from [pmndrs/denoiser-weights](https://github.com/pmndrs/denoiser-weights/tree/models-v3) and include the Apache 2.0 license.

The viewer preloads one matching WebP for the starting renderer and screen shape. A white 1px line fills along the bottom of the screen and completes when the renderer submits its first frames. The poster fades into the live scene over 250 ms. The browser records `espresso-live` and `espresso-fade-complete` performance marks.

## Verification

```sh
npm test
npm run build
npm run preview
# In a second terminal
URL=http://127.0.0.1:4173/ npm run smoke
npm run benchmark
```

The Chrome tests use Playwright Core. Set `CHROME` to the browser executable if needed. The benchmark compares the full light rig with the 16 highest-power emitters and the flash alone. It keeps the environment, pose, four samples, eight-bounce limit and balanced OIDN fixed. Each reported median covers 20 completed frames after warmup, including the denoiser and display pass. This measures a fixed pose, excluding compilation and camera motion. Removing lights changes the image.

## Regenerating the scene

The web assets are checked in. Regeneration requires the original Crema file, Blender 5.3, Python with NumPy, OpenCV and Pillow, and cwebp.

```sh
BLEND="/path/to/Linea Classic EE - Crema.blend"
blender -b "$BLEND" --python-exit-code 1 -P tools/export.py
npm run pack
blender -b "$BLEND" --python-exit-code 1 -P tools/bake.py
python3 tools/maps.py
blender -b "$BLEND" --python-exit-code 1 -P tools/master.py
python3 tools/profile.py
# With npm run dev running
node tools/capture.mjs           # local Radiance kit
node tools/capture.mjs --three   # Three.js and OIDN
```

Temporary geometry and calibration passes are written to `work/`. The scripts leave the source Blender file unchanged.
