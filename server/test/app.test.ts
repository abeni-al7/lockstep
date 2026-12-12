import { describe, expect, it } from 'vitest'
import { createApp, SerialQueue, QueueFullError } from '../src/app.ts'
import { RejectedError } from '../src/guard.ts'
import type { Rehearsal } from '../src/rehearse.ts'

const OK: Rehearsal = { postgres: '17', setup: [], migration: [], ms: 1 }

function app(over: Partial<Parameters<typeof createApp>[0]> = {}) {
  return createApp({ rehearse: async () => OK, allowedOrigins: ['https://lockstep.example'], perClientPerHour: 3, queueSize: 2, ...over })
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('http://api.test/api/rehearsals', { method: 'POST', headers: { 'Content-Type': 'application/json', Host: 'api.test', ...headers }, body: JSON.stringify(body) })

describe('HTTP API', () => {
  it('runs a rehearsal and sets security headers', async () => {
    const res = await app().request(post({ setup: '', migration: 'select 1;' }, { Origin: 'https://lockstep.example' }))
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://lockstep.example')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'none'")
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('refuses other origins', async () => {
    const res = await app().request(post({ migration: 'x' }, { Origin: 'https://evil.example' }))
    expect(res.status).toBe(403)
    const pre = await app().request(new Request('http://api.test/api/rehearsals', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }))
    expect(pre.status).toBe(403)
  })

  it('answers preflight for the allowed origin', async () => {
    const pre = await app().request(new Request('http://api.test/api/rehearsals', { method: 'OPTIONS', headers: { Origin: 'https://lockstep.example' } }))
    expect(pre.status).toBe(204)
    expect(pre.headers.get('Access-Control-Allow-Methods')).toContain('POST')
  })

  it('validates the body', async () => {
    expect((await app().request(post({ setup: '' }))).status).toBe(400)
    expect((await app().request(post({ migration: 1 }))).status).toBe(400)
    expect((await app().request(post({ migration: 'x'.repeat(70_000) }))).status).toBe(400)
    const text = await app().request(new Request('http://api.test/api/rehearsals', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' }))
    expect(text.status).toBe(415)
    const huge = await app().request(new Request('http://api.test/api/rehearsals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(200_000) }))
    expect(huge.status).toBe(413)
  })

  it('rate limits by the address the proxy saw, not the one the client claims', async () => {
    const a = app()
    const from = (claimed: string) => post({ migration: 'x' }, { 'X-Forwarded-For': `${claimed}, 203.0.113.9` })
    for (let i = 0; i < 3; i++) expect((await a.request(from(`10.0.0.${i}`))).status).toBe(200)
    const res = await a.request(from('10.0.0.99'))
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBeTruthy()
  })

  it('maps rejections to 422 with the statement', async () => {
    const res = await app({ rehearse: async () => Promise.reject(new RejectedError('migration', 'Statement 2 is not allowed.', 1)) }).request(post({ migration: 'x' }))
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'Statement 2 is not allowed.', phase: 'migration', statement: 1 })
  })

  it('hides internal errors', async () => {
    const res = await app({ rehearse: async () => Promise.reject(new Error('password authentication failed for user "x" at 10.1.2.3')) }).request(post({ migration: 'x' }))
    expect(res.status).toBe(502)
    expect(await res.text()).not.toMatch(/password|10\.1/)
  })

  it('returns 404 JSON for unknown API paths', async () => {
    const res = await app().request(new Request('http://api.test/api/nope'))
    expect(res.status).toBe(404)
  })
})

describe('SerialQueue', () => {
  it('runs one job at a time and refuses when full', async () => {
    const q = new SerialQueue(2)
    let running = 0
    let peak = 0
    const job = () =>
      q.run(async () => {
        running++
        peak = Math.max(peak, running)
        await new Promise((r) => setTimeout(r, 20))
        running--
        return 1
      })
    const jobs = [job(), job()]
    await expect(job()).rejects.toBeInstanceOf(QueueFullError)
    await Promise.all(jobs)
    expect(peak).toBe(1)
  })
})
