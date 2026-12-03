import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { defineConfig, type Connect, type Plugin } from 'vite'

// Served at the root of anydot.app (the old landing page moved to /about/); override with VITE_BASE when hosting elsewhere.
const base = process.env.VITE_BASE ?? '/'

/**
 * Dev server stand-in for what nginx does in production (see README.md):
 * the old landing page (apps/site) is served at /about/.
 */
function devHeaders(): Plugin {
  const site = join(import.meta.dirname, '../site')
  const types: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.mp4': 'video/mp4',
  }
  // nginx serves the old landing page (apps/site) at /about/; without this Vite would answer with the app.
  const about: Connect.NextHandleFunction = (req, res, next) => {
    const path = decodeURIComponent((req.url ?? '/').split('?')[0]!)
    if (path === `${base}about`) return void res.writeHead(301, { Location: `${base}about/` }).end()
    if (!path.startsWith(`${base}about/`)) return next()
    let rel = normalize(path.slice(`${base}about`.length)).replace(/^(\.\.[/\\])+/, '')
    if (rel.endsWith('/')) rel += 'index.html'
    const file = join(site, rel)
    stat(file)
      .then(async (st) => {
        if (!st.isFile()) throw new Error()
        res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' })
        res.end(await readFile(file))
      })
      .catch(() => res.writeHead(404).end('not found'))
  }
  return {
    name: 'anydot-dev-about',
    configureServer: (server) => void server.middlewares.use(about),
  }
}

export default defineConfig({
  base,
  worker: { format: 'es' },
  plugins: [react(), tailwindcss(), devHeaders()],
  // Development: a local relay under /ctl, same origin as the app so the login cookie rides along
  server: {
    proxy: {
      '/ctl': {
        target: process.env.RELAY_PROXY ?? 'http://127.0.0.1:8090',
        rewrite: (p) => p.replace(/^\/ctl/, ''),
        ws: true,
      },
    },
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: { index: 'index.html', sw: 'src/sw.ts' },
      output: {
        // The service worker needs a fixed URL at the app root to control the whole app.
        entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
})
