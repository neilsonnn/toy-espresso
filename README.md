# Espresso — path traced

A one-group espresso machine mid-pour, path traced in the browser with
[three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer)'s WebGPU backend, built to match a flash photograph (`reference/espresso.webp`).

- Everything is modelled and textured in code: scratched, fingerprinted, warm-tinted stainless; true-black bakelite and thermoset plastics; a translucent (subsurface) red indicator; glazed cups, a printed paper cup, refractive espresso streams and crema.
- An on-camera flash (an emissive window above the lens), studio or café HDRI lighting, autofocus on the portafilter, film-style contrast, and HDR output on HDR/EDR screens.
- A panel for exposure, flash, lighting, lens and render settings, with **save as defaults** (dev server) into `src/defaults.json`.

```bash
npm install
npm run dev        # http://127.0.0.1:5311
```

Needs a browser with WebGPU. Press **R** to overlay the reference photo, **F** to reset the view.

## Credits

HDRIs (CC0) from [Poly Haven](https://polyhaven.com): *Comfy Café* by Sergej Majboroda, and *Ferndale Studio 04* and *Monochrome Studio 02* as shipped in the three.js examples.
