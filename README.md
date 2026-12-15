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

- **Desktop** keeps the original 4:5 photo framing. In Render settings, **Viewport** changes the size of the centered canvas from 25% to 100% of the largest frame that fits. The default is 90% on a black background. Picking a size returns to native rendering with one output pixel per CSS pixel. The camera framing stays fixed. Append `?viewport=50` to open at half width and height, tracing one quarter as many pixels.
- **Mobile** fills the page in either orientation. Touch devices with coarse pointers and no hover use an adjustable output limit. The desktop viewport setting has no effect here.
- **Play** or **Space** pauses and resumes both the pour and camera. Pausing lets the frame converge to 64 samples by default. Use `?still` to open paused. Turn off **Motion → Camera orbit** to hold the framing while the pour continues.
- Press **D** to toggle the Radiance denoiser.

## First frame

Radiance is the only renderer. The browser selects a single poster for the viewport, then loads the scene, environment and two wood textures alongside the shaders and learned weights. WebGPU pipeline compilation overlaps geometry decoding. The scene contains the static triangle order and hierarchy topology. A worker reconstructs bounds and storage buffers, transfers them to the main thread and exits. Only moving coffee surfaces need a new hierarchy each frame. Three.js supplies camera math and procedural geometry. Meshoptimizer decodes the indexed surfaces.

Run `npm test` for scene and loop checks. With the dev server running, `npm run smoke` checks startup, raw comparison and deferred settings in Chrome. Set `CHROME` to override the executable or `URL` to target the local preview server.

## Regenerating the scene

The web assets are checked in. Regeneration requires the original Crema file, Blender 5.3, Python with NumPy, OpenCV and Pillow, and cwebp/dwebp.

```sh
BLEND="/path/to/Linea Classic EE - Crema.blend"
blender -b "$BLEND" --python-exit-code 1 -P tools/export.py
npm run pack
blender -b "$BLEND" --python-exit-code 1 -P tools/bake.py
python3 tools/maps.py
blender -b "$BLEND" --python-exit-code 1 -P tools/master.py
python3 tools/profile.py
npm run bake:scene
# With npm run dev running
node tools/capture.mjs
```

Intermediate geometry and material passes stay in `work/`. Only the packed scene, runtime maps and posters ship.
