import { Hono } from 'hono'
import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Rehearsal } from './rehearse.ts'
import { RejectedError } from './guard.ts'

export interface Config {
  rehearse: (input: { setup: string; migration: string }) => Promise<Rehearsal>
  /** Origins allowed to call the API from a browser. Same-origin always works. */
  allowedOrigins: string[]
  perClientPerHour: number
  /** Rehearsals waiting for the single worker; more get 503. */
  queueSize: number
  /** Serve the web app from here (local mode). */
  serveStatic?: (c: Context) => Promise<Response | undefined>
  now?: () => number
}

const MAX_FIELD = 64 * 1024

export function createApp(cfg: Config) {
  const app = new Hono()
  const limiter = new WindowLimiter(cfg.perClientPerHour, 3600_000, cfg.now ?? Date.now)
  const queue = new SerialQueue(cfg.queueSize)

  app.use('*', async (c, next) => {
    await next()
    const h = c.res.headers
    h.set('X-Content-Type-Options', 'nosniff')
    h.set('Referrer-Policy', 'no-referrer')
    h.set('X-Frame-Options', 'DENY')
    h.set('Cross-Origin-Opener-Policy', 'same-origin')
    if (!h.has('Content-Security-Policy')) h.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
  })

  // CORS for the hosted web app. Requests from other origins get no CORS
  // headers, and preflights from them are refused outright.
  app.use('/api/*', async (c, next) => {
    const origin = c.req.header('Origin')
    const allowed = origin !== undefined && cfg.allowedOrigins.includes(origin)
    if (c.req.method === 'OPTIONS') {
      if (!allowed) return c.body(null, 403)
      return c.body(null, 204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'POST, GET',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      })
    }
    await next()
    if (allowed) {
      c.res.headers.set('Access-Control-Allow-Origin', origin)
      c.res.headers.append('Vary', 'Origin')
    }
  })

  app.get('/api/health', (c) => c.json({ ok: true }))

  app.post(
    '/api/rehearsals',
    bodyLimit({ maxSize: 2 * MAX_FIELD + 1024, onError: (c) => c.json({ error: 'Each box takes up to 64 KB.' }, 413) }),
    async (c) => {
      if (!c.req.header('Content-Type')?.startsWith('application/json')) return c.json({ error: 'Send JSON.' }, 415)
      const origin = c.req.header('Origin')
      if (origin && !cfg.allowedOrigins.includes(origin) && !sameOrigin(c, origin)) return c.json({ error: 'This origin may not run rehearsals.' }, 403)

      let body: unknown
      try {
        body = await c.req.json()
      } catch {
        return c.json({ error: 'The request body is not valid JSON.' }, 400)
      }
      const input = parseInput(body)
      if (typeof input === 'string') return c.json({ error: input }, 400)

      const ip = clientIp(c)
      const left = limiter.take(ip)
      if (left < 0) return c.json({ error: `Rehearsals are limited to ${cfg.perClientPerHour} an hour. Try again later, or run Lockstep locally.` }, 429, { 'Retry-After': '600' })

      try {
        const result = await queue.run(() => cfg.rehearse(input))
        return c.json(result, 200, { 'Cache-Control': 'no-store' })
      } catch (e) {
        if (e instanceof QueueFullError) return c.json({ error: 'The sandbox is busy. Try again in a minute.' }, 503, { 'Retry-After': '30' })
        if (e instanceof RejectedError) return c.json({ error: e.message, phase: e.phase, statement: e.statement }, 422)
        console.error(JSON.stringify({ level: 'error', msg: 'rehearsal failed', err: (e as Error).message }))
        return c.json({ error: 'The rehearsal could not run. The sandbox database may be waking up: try again shortly.' }, 502)
      }
    },
  )

  app.all('/api/*', (c) => c.json({ error: 'Not found.' }, 404))

  if (cfg.serveStatic) {
    const serve = cfg.serveStatic
    app.get('*', async (c) => (await serve(c)) ?? c.text('Not found', 404))
  }
  return app
}

function parseInput(body: unknown): { setup: string; migration: string } | string {
  if (!body || typeof body !== 'object') return 'Send an object with "setup" and "migration".'
  const { setup, migration } = body as Record<string, unknown>
  if (typeof migration !== 'string' || !migration.trim()) return 'The migration is empty.'
  if (setup !== undefined && typeof setup !== 'string') return '"setup" must be text.'
  if (migration.length > MAX_FIELD || (setup?.length ?? 0) > MAX_FIELD) return 'Each box takes up to 64 KB.'
  return { setup: setup ?? '', migration }
}

function sameOrigin(c: Context, origin: string) {
  try {
    return new URL(origin).host === c.req.header('Host')
  } catch {
    return false
  }
}

/** The address the platform's proxy saw. The first X-Forwarded-For entry is
 * whatever the client claims, so it is never trusted: True-Client-IP is set
 * by Render's edge, and otherwise the last hop was added by the proxy. */
export function clientIp(c: Context): string {
  const tci = c.req.header('True-Client-IP')
  if (tci) return tci.trim()
  const xff = c.req.header('X-Forwarded-For')
  if (xff) return xff.split(',').at(-1)!.trim()
  return (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ?? 'local'
}

export class WindowLimiter {
  private readonly hits = new Map<string, { start: number; n: number }>()
  private readonly max: number
  private readonly windowMs: number
  private readonly now: () => number
  constructor(max: number, windowMs: number, now: () => number) {
    this.max = max
    this.windowMs = windowMs
    this.now = now
  }

  /** Records a hit; returns how many are left, negative when over. */
  take(key: string): number {
    const t = this.now()
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (t - v.start >= this.windowMs) this.hits.delete(k)
    const h = this.hits.get(key)
    if (!h || t - h.start >= this.windowMs) {
      this.hits.set(key, { start: t, n: 1 })
      return this.max - 1
    }
    h.n++
    return this.max - h.n
  }
}

export class QueueFullError extends Error {}

/** Runs one job at a time; at most `size` wait. */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()
  private waiting = 0
  private readonly size: number
  constructor(size: number) {
    this.size = size
  }

  run<T>(job: () => Promise<T>): Promise<T> {
    if (this.waiting >= this.size) return Promise.reject(new QueueFullError())
    this.waiting++
    const p = this.tail.then(
      () => {
        this.waiting--
        return job()
      },
      () => {
        this.waiting--
        return job()
      },
    )
    this.tail = p.catch(() => undefined)
    return p
  }
}
