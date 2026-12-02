import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { defineConfig, type Connect, type Plugin } from 'vite'
import desktop from '../desktop/package.json' with { type: 'json' }
import { ARTIFACT_CSP } from './src/artifact-csp'

// Served at the root of anydot.app (the old landing page moved to /about/); override with VITE_BASE when hosting elsewhere.
const base = process.env.VITE_BASE ?? '/'

/**
 * Dev server stand-ins for what nginx does in production (see README.md):
 * artifact.html gets its sandboxing CSP, and the service worker may control
 * the whole app although Vite serves it from src/.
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
  const headers: Connect.NextHandleFunction = (req, res, next) => {
    if (req.url?.startsWith(`${base}artifact.html`))
      res.setHeader('Content-Security-Policy', ARTIFACT_CSP)
    if (req.url?.startsWith(`${base}src/sw.ts`)) res.setHeader('Service-Worker-Allowed', base)
    next()
  }
  return {
    name: 'anydot-dev-headers',
    configureServer: (server) => {
      server.middlewares.use(about)
      server.middlewares.use(headers)
    },
    configurePreviewServer: (server) => void server.middlewares.use(headers),
  }
}

export default defineConfig({
  base,
  // The web app ships with the desktop version it was built from.
  define: { __APP_VERSION__: JSON.stringify(desktop.version) },
  plugins: [react(), tailwindcss(), devHeaders()],
  resolve: {
    // The renderer lives in apps/desktop; keep one copy of React for both sides.
    dedupe: ['react', 'react-dom'],
  },
  // SQLite WASM finds its .wasm next to its own module; pre-bundling would move it.
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  // Development: a local relay under /ctl, same origin as the app so the login cookie rides along
  // (run with VITE_DEFAULT_LLM_URL=http://localhost:5173/ctl/llm/v1).
  server: {
    proxy: {
      '/ctl': {
        target: process.env.RELAY_PROXY ?? 'http://127.0.0.1:8090',
        rewrite: (p) => p.replace(/^\/ctl/, ''),
        ws: true,
      },
    },
  },
  worker: { format: 'es' },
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
