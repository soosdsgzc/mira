import { defineConfig, type PreviewServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { request } from 'node:http'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Both development surfaces keep the short-lived backend credential outside the WebView.
async function bridge(server: ViteDevServer | PreviewServer) {
  if (process.env.STUDIO_DESKTOP || process.env.VITEST) return
  const qa = process.env.STUDIO_QA === '1'
  const cloud = !qa && process.env.STUDIO_CLOUD === '1'
  const socket = createServer()
  await new Promise<void>((ok, fail) => socket.on('error', fail).listen(0, '127.0.0.1', ok))
  const bound = socket.address()
  if (!bound || typeof bound === 'string') throw Error('本机端口不可用')
  const port = bound.port
  await new Promise<void>((done) => socket.close(() => done()))
  const secret = randomBytes(32).toString('hex')
  const backend = resolve('../backend')
  const child = spawn(
    resolve(backend, '.venv/bin/python'),
    [
      resolve('../scripts/studio_backend.py'),
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--data-dir',
      resolve(qa ? '../data/qa-4-0' : cloud ? '../data/browser-cloud' : '../data/browser-preview'),
    ],
    {
      cwd: backend,
      stdio: 'ignore',
      env: {
        ...process.env,
        APP_MODEL_MODE: cloud ? 'api' : 'mock',
        APP_AUTH_TOKEN: secret,
        APP_MOCK_STEP_DELAY_MS: '850',
      },
    },
  )
  child.on('error', () => console.error('请检查本地 Python 环境'))
  const close = () => {
    if (child.exitCode === null) child.kill()
  }
  process.once('exit', close)
  server.httpServer?.once('close', () => {
    close()
    process.off('exit', close)
  })
  // Wait for migrations and route registration before handing the browser
  // a URL. A first launch used to race the local service and show an offline page.
  const deadline = Date.now() + 12000
  while (child.exitCode === null && child.pid && Date.now() < deadline) {
    try {
      const health = await fetch('http://127.0.0.1:' + port + '/api/v1/health', {
        signal: AbortSignal.timeout(800),
        redirect: 'error',
      })
      if (health.ok && (await health.json()).status === 'ok') break
    } catch {
      // The socket opens after the service has initialized its database.
    }
    await delay(100)
  }
  server.middlewares.use((req, res, next) => {
    const problem = (status: number, code: string, message: string) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(JSON.stringify({ error: { code, message } }))
    }
    const path = req.url || ''
    if (!path.startsWith('/api/v1/')) return next()
    const addr = server.httpServer?.address()
    const host = req.headers.host
    if (
      !addr ||
      typeof addr !== 'object' ||
      (host !== '127.0.0.1:' + addr.port && host !== 'localhost:' + addr.port) ||
      (req.headers.origin && req.headers.origin !== 'http://' + host) ||
      req.headers['x-studio'] !== '1' ||
      (!['GET', 'POST', 'PUT', 'PATCH'].includes(req.method || '') &&
        !(
          req.method === 'DELETE' &&
          (path === '/api/v1/brand-kit/logo' ||
            /^\/api\/v1\/batch-recipes\/[a-zA-Z0-9_-]+$/.test(path) ||
            /^\/api\/v1\/projects\/[a-f0-9]{32}\/repairs\/previews\/[a-f0-9]{32}$/.test(path))
        )) ||
      path.includes('..')
    ) {
      problem(403, 'FORBIDDEN', '请从本机工作台访问')
      return
    }
    const headers: Record<string, string> = { Authorization: 'Bearer ' + secret }
    for (const name of ['content-type', 'content-length'])
      if (req.headers[name]) headers[name] = String(req.headers[name])
    const upstream = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: req.method,
        headers,
        timeout: path.includes('batch') || path.includes('/repairs') ? 120000 : 35000,
      },
      (reply) => {
        res.writeHead(reply.statusCode || 502, {
          'Content-Type': reply.headers['content-type'] || 'application/json',
          'Cache-Control': 'no-store',
        })
        reply.on('error', () => res.destroy())
        reply.pipe(res)
      },
    )
    upstream.on('timeout', () => upstream.destroy())
    upstream.on('error', () => {
      if (!res.headersSent) problem(503, 'OFFLINE', '本机服务暂时无法连接')
      else res.destroy()
    })
    req.on('aborted', () => upstream.destroy())
    req.pipe(upstream)
  })
}

const local = { host: '127.0.0.1', strictPort: true, cors: false }
export default defineConfig({
  plugins: [
    react(),
    tailwind(),
    { name: 'studio-local', configureServer: bridge, configurePreviewServer: bridge },
  ],
  cacheDir: process.env.STUDIO_DESKTOP ? 'node_modules/.vite-desktop' : 'node_modules/.vite',
  server: { ...local, port: 5173, fs: { allow: [process.cwd()] } },
  preview: { ...local, port: 4173 },
  build: {
    target: 'safari17',
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Cache the shared runtime across releases. Workspaces stay lazy.
            { name: 'react-runtime', test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
          ],
        },
      },
    },
  },
})
