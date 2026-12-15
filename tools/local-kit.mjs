import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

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
      res.end(req.method === 'GET' ? readFileSync(file) : undefined)
    })
  }
  return { name: 'local-radiance', configureServer: attach, configurePreviewServer: attach }
}
