import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Extend just the embedded material lookup in the served copy of kit 3adeb4ec.
// Both visibility and later path vertices call paint(). The kit on disk,
// tracing algorithms and learned filter stay unchanged.
function withWood(source) {
  const paint = 'fn paint('
  const kind = 'let kind = i32(s.style.x);'
  if (source.split(paint).length !== 2 || source.split(kind).length !== 2)
    throw Error('Radiance material interface changed')
  const wood = readFileSync(new URL('./radiance-wood.wgsl', import.meta.url), 'utf8')
  const branch = ' if(kind==100 || kind==101){return vec4f(cremaWood(u32(kind-100),p),mat.w);}'
  return source
    .replace(paint, () => JSON.stringify(wood).slice(1, -1) + paint)
    .replace(kind, kind + branch)
}

// The optional kit includes private weights. Never put it in public/,
// an optimized dependency, the production build, or a Git commit.
export function localKit() {
  const file = resolve(process.env.RADIANCE_KIT || '../.espresso-radiance/radiance-kit/radiance.js')
  function attach(server) {
    server.middlewares.use('/radiance.js', (req, res) => {
      const local = ['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
      const host = req.headers.host?.split(':')[0]
      if (
        !local ||
        !['localhost', '127.0.0.1'].includes(host) ||
        !existsSync(file) ||
        !['GET', 'HEAD'].includes(req.method) ||
        req.headers['sec-fetch-site'] === 'cross-site'
      ) {
        res.statusCode = 404
        res.end()
        return
      }
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
      res.setHeader('Cache-Control', 'private, no-store')
      res.end(req.method === 'GET' ? withWood(readFileSync(file, 'utf8')) : undefined)
    })
  }
  return {
    name: 'local-radiance',
    configureServer: attach,
    configurePreviewServer: attach,
    // Advertise availability in the HTML so startup can choose a matching
    // poster synchronously. The kit itself stays outside the build.
    transformIndexHtml() {
      return existsSync(file)
        ? [
            {
              tag: 'meta',
              attrs: { name: 'espresso-local-kit', content: 'available' },
              injectTo: 'head-prepend',
            },
          ]
        : []
    },
  }
}
