import { readFile } from 'node:fs/promises'
import { extname, join, normalize, resolve } from 'node:path'
import { serve } from '@hono/node-server'
import postgres from 'postgres'
import type { Context } from 'hono'
import { createApp } from './app.ts'
import { insideDir } from './paths.ts'
import { DEFAULT_LIMITS, rehearse } from './rehearse.ts'

const url = process.env.SANDBOX_DATABASE_URL
if (!url) {
  console.error('SANDBOX_DATABASE_URL is not set. See docs/sandbox.sql for the role it should use.')
  process.exit(1)
}

const sql = postgres(url, { max: 2, idle_timeout: 30, connect_timeout: 15, prepare: false, onnotice: () => {} })

const webDir = process.env.WEB_DIR ? resolve(process.env.WEB_DIR) : undefined
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
}
const PAGE_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://generativelanguage.googleapis.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'"

/** Local mode: serve the built web app from WEB_DIR, falling back to
 * index.html. Paths cannot leave the directory. */
async function serveStatic(c: Context): Promise<Response | undefined> {
  if (!webDir) return undefined
  const rel = normalize(decodeURIComponent(new URL(c.req.url).pathname)).replace(/^([/\\])+/, '')
  let file = join(webDir, rel || 'index.html')
  if (!insideDir(webDir, file)) return undefined
  let body: Buffer
  try {
    body = await readFile(file)
  } catch {
    file = join(webDir, 'index.html')
    body = await readFile(file)
  }
  const type = TYPES[extname(file)] ?? 'application/octet-stream'
  const headers: Record<string, string> = { 'Content-Type': type }
  if (type.startsWith('text/html')) headers['Content-Security-Policy'] = PAGE_CSP
  if (file.includes('/assets/')) headers['Cache-Control'] = 'public, max-age=31536000, immutable'
  return new Response(new Uint8Array(body), { headers })
}

const app = createApp({
  rehearse: (input) => rehearse(sql, input, DEFAULT_LIMITS),
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  perClientPerHour: Number(process.env.REHEARSALS_PER_HOUR ?? 20),
  queueSize: 8,
  serveStatic: webDir ? serveStatic : undefined,
})

/** Removes private schemas left behind by a crash, after 15 minutes. */
async function janitor() {
  try {
    const rows = await sql<{ nspname: string }[]>`select nspname from pg_namespace where nspname ~ '^r_[0-9a-z]+_[0-9a-f]{12}$' and pg_get_userbyid(nspowner) = current_user`
    for (const { nspname } of rows) {
      const born = parseInt(nspname.split('_')[1]!, 36)
      if (Date.now() - born > 15 * 60_000) await sql.unsafe(`drop schema if exists ${nspname} cascade`)
    }
  } catch (e) {
    console.error(JSON.stringify({ level: 'warn', msg: 'janitor failed', err: (e as Error).message }))
  }
}
void janitor()
setInterval(janitor, 10 * 60_000).unref()

const port = Number(process.env.PORT ?? 8787)
const host = process.env.HOST ?? (process.env.PORT ? '0.0.0.0' : '127.0.0.1')
const server = serve({ fetch: app.fetch, port, hostname: host }, () => {
  console.log(JSON.stringify({ level: 'info', msg: 'listening', url: `http://${host}:${port}`, web: !!webDir }))
})

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    server.close()
    void sql.end({ timeout: 5 }).then(() => process.exit(0))
  })
}
