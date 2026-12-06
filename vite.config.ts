import { defineConfig, type Plugin } from 'vite'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Dev-only: POST a PNG to /__snap?name=x and it lands in .snapshots/x.png
// (full-resolution stills for comparing against the reference photo).
function snapshots(): Plugin {
  return {
    name: 'espresso-snapshots',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__snap', (req, res) => {
        const url = new URL(req.url ?? '', 'http://x')
        const name = (url.searchParams.get('name') ?? 'snap').replace(/[^a-z0-9_-]/gi, '')
        const chunks: Buffer[] = []
        req.on('data', (c: Buffer) => chunks.push(c))
        req.on('end', () => {
          const dir = resolve(__dirname, '.snapshots')
          mkdirSync(dir, { recursive: true })
          writeFileSync(resolve(dir, `${name}.png`), Buffer.concat(chunks))
          res.end('ok')
        })
      })
    },
  }
}

// Dev-only: the panel's "save as defaults" POSTs the settings that differ from
// the built-ins here; they land in src/defaults.json, which settings.ts layers
// over the built-ins on every load.
function savedDefaults(): Plugin {
  const file = resolve(__dirname, 'src/defaults.json')
  const clean = (v: unknown, depth: number): unknown => {
    if (v && typeof v === 'object' && !Array.isArray(v) && depth < 2) {
      return Object.fromEntries(
        Object.entries(v)
          .filter(([k]) => /^[a-zA-Z]+$/.test(k))
          .map(([k, x]) => [k, clean(x, depth + 1)])
          .filter(([, x]) => x !== undefined),
      )
    }
    return ['number', 'boolean', 'string'].includes(typeof v) ? v : undefined
  }
  return {
    name: 'espresso-defaults',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__save-defaults', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.end()
          return
        }
        const chunks: Buffer[] = []
        req.on('data', (c: Buffer) => chunks.push(c))
        req.on('end', () => {
          try {
            const v: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('expected a settings object')
            writeFileSync(file, JSON.stringify(clean(v, 0), null, 2) + '\n')
            res.end('ok')
          } catch (e) {
            res.statusCode = 400
            res.end((e as Error).message)
          }
        })
      })
    },
    // saving must not reload the page (the render would restart); the next load picks it up
    handleHotUpdate(ctx) {
      if (ctx.file === file) return []
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [snapshots(), savedDefaults()],
  server: { port: 5311, strictPort: true, fs: { strict: true, deny: ['**/.env*', '**/.git/**'] } },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 4000 },
})
