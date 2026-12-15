import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const root = fileURLToPath(new URL('../radiance/', import.meta.url))

export function bundleRadiance() {
  const graph = JSON.parse(readFileSync(root + 'web/model/weights.json', 'utf8'))
  const weights = readFileSync(root + 'web/model/weights.bin')
  if (createHash('sha256').update(weights).digest('hex') !== graph.sha256)
    throw Error('Unexpected Radiance model weights')
  const result = buildSync({
    absWorkingDir: root,
    entryPoints: ['index.ts'],
    bundle: true,
    write: false,
    globalName: 'Radiance',
    format: 'iife',
    target: 'es2022',
    loader: { '.wgsl': 'text', '.bin': 'binary' },
    define: { TRAINED_GRAPH: JSON.stringify(graph) },
  })
  return result.outputFiles[0].text
}

// Use the identical self-contained script on Vite and static hosts.
export function radianceKit() {
  return {
    name: 'radiance',
    buildStart() {
      if (this.meta.watchMode) return
      this.emitFile({ type: 'asset', fileName: 'radiance.js', source: bundleRadiance() })
    },
    configureServer(server) {
      let script
      server.watcher.on('change', (path) => {
        if (path.startsWith(root)) script = undefined
      })
      server.middlewares.use('/radiance.js', (_req, res) => {
        script ??= bundleRadiance()
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
        res.setHeader('Cache-Control', 'no-cache')
        res.end(script)
      })
    },
  }
}
