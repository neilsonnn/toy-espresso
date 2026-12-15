# Toy Espresso

[![Flash orbit, first frame](public/wide.webp)](public/wide.webp)

A La Marzocco Linea Classic EE in Three.js and WebGPU. The viewer opens on the four-second Blender camera move, with a flash attached to the camera. Two espresso streams fall into a ceramic demitasse and a paper cup.

## Run it

Use Node 22.12+ and a WebGPU-capable browser with hardware acceleration enabled. WebGPU requires localhost or HTTPS.

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. For a static host, run `npm run build` and serve `dist/`. Asset URLs are relative, so a subdirectory works. The project includes all runtime assets. It needs no Blender installation, CDN, model download, server API or credentials.

## Explore

- Drag to orbit, pinch or scroll to zoom, and double-click to restore the current framing. Select **Detail**, **Pour** or **Wide**. Pause with the transport button or Space. Reduced-motion preferences start paused.
- Open the sliders for render and output resolution, FPS, reconstruction, shadows, occlusion, flash, environment, exposure, grain, wear, clay and orbit speed. Reset returns to the opening view and defaults.
- To inspect temporal reconstruction, compare **Temporal** and **Bilinear** at 50% render scale. **Spatial** runs edge-adaptive upscaling on each frame. **Native** uses the selected output dimensions directly. The output limit caps display pixels independently of render scale.
- To isolate shadow denoising, select Native, set a larger shadow radius, then toggle **FFX shadow denoiser** while watching the cup shadow. Disabling it removes the compute pass. The control affects the stochastic flash shadow, leaving the coffee, steel grain and printed markings intact.

## How it works

The offline exporter reads evaluated meshes and split normals from the Crema Blender master. Geometry stays in millimetres with Z up. The engraved gauge, logo, cup artwork, drain slots and portafilter are geometry. Meshoptimizer simplifies each surface with an error budget, quantizes coordinates per batch, and compresses the indexed buffers. The 220 wall tiles share a single mesh. The camera interpolates 80 poses from the original 240-frame orbit and wraps back to the first one.

The renderer is a real-time raster port. WGSL evaluates the material response from linear base colour, metalness and roughness, a log-encoded shopfront panorama, curved scuffs, wipe residue and the flash. A second camera renders the cup reflections across the polished splashback. The two tapered jets, contact depressions and surface ripples deform on the same cycle as the orbit. The crema uses procedural swirl and bubble shading. The fill height stays constant so the loop closes.

A Three.js render pass supplies colour, depth, world normals, motion vectors and jittered shadow visibility. [pmndrs/denoiser](https://github.com/pmndrs/denoiser) runs FidelityFX shadow reconstruction on the same GPU device. GTAO provides contact shading. [pmndrs/upscaler](https://github.com/pmndrs/upscaler) handles temporal and spatial upscale options before the print curve and grain. This pipeline uses no neural weights. The material and liquid approximations differ from Cycles and a physical liquid solver.

## Startup

The HTML preloads one matching WebP for wide, portrait or tall phone screens. The mesh and lighting assets load alongside the renderer. The app holds the opening camera pose until the GPU queue has finished the first live frames. It then crossfades over 195 ms, removes the poster and begins moving. Without WebGPU, the still remains visible with an explanation.

Use the `espresso-live` and `espresso-fade-complete` performance marks to measure the handoff. Serve JavaScript and CSS with Brotli or gzip. The mesh payload is already gzip packed and is unpacked by the app. Serve it as binary data without labeling its internal encoding as HTTP Content-Encoding. Revalidate the unversioned public assets across releases.

## Verification

```sh
npm test
npm run build
npm run preview
# In another terminal, with the preview listening on 4173
URL=http://127.0.0.1:4173/ npm run smoke
```

The smoke test uses Playwright Core with installed Chrome on macOS. Set `CHROME` to the executable path elsewhere. It checks the active GPU passes, settings, resize, camera views and a cold phone-sized viewport throttled to 10 Mbps with 65 ms latency. Screenshots go to the ignored `work/` folder.

## Regenerating the assets

The packed web scene is checked in. Only regeneration requires the separate original `Linea Classic EE - Crema.blend`, Blender 5.3, Python with NumPy and Pillow, and the WebP CLI.

```sh
blender -b "/path/to/Linea Classic EE - Crema.blend" --python-exit-code 1 -P tools/export.py
npm run pack
python3 tools/finish.py
# With npm run dev on port 5173
node tools/capture.mjs
```

The exporter writes transient geometry and radiance to `work/`. The poster capture uses the actual rendered first frame at three aspect ratios. Add `?still` to the viewer URL to inspect that pose.
