import type { Sql, ReservedSql } from 'postgres'
import type { LockMode } from '@lockstep/core'
import type { Phase, Planned } from './guard.ts'
import { plan, RejectedError } from './guard.ts'

export interface ObservedLock {
  table: string
  mode: LockMode
}

export interface Step {
  index: number
  status: 'ok' | 'error' | 'skipped' | 'not-run'
  label: string
  ms?: number
  /** Table locks this statement took that were not already held. */
  locks: ObservedLock[]
  /** Tables whose storage was replaced: Postgres wrote a new copy. */
  rewritten: string[]
  message?: string
}

export interface Rehearsal {
  postgres: string
  setup: Step[]
  migration: Step[]
  /** Total time the migration's statements took, in milliseconds. */
  ms: number
}

export interface Limits {
  statementTimeoutMs: number
  lockTimeoutMs: number
  /** Wall-clock budget for the whole rehearsal. Statements left when it
   * runs out are reported as not run. */
  budgetMs: number
}

export const DEFAULT_LIMITS: Limits = { statementTimeoutMs: 3000, lockTimeoutMs: 2000, budgetMs: 20_000 }

const MODE: Record<string, LockMode> = {
  AccessShareLock: 'ACCESS SHARE',
  RowShareLock: 'ROW SHARE',
  RowExclusiveLock: 'ROW EXCLUSIVE',
  ShareUpdateExclusiveLock: 'SHARE UPDATE EXCLUSIVE',
  ShareLock: 'SHARE',
  ShareRowExclusiveLock: 'SHARE ROW EXCLUSIVE',
  ExclusiveLock: 'EXCLUSIVE',
  AccessExclusiveLock: 'ACCESS EXCLUSIVE',
}

/** A private schema name that records when it was made, so a janitor can
 * remove any left behind by a crash. */
export function schemaName(now = Date.now()): string {
  const rand = crypto.getRandomValues(new Uint8Array(6))
  return `r_${now.toString(36)}_${[...rand].map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

/**
 * Runs the setup in a fresh schema and commits it, then runs the migration
 * one statement at a time inside a transaction that is always rolled back.
 * After each statement it reads pg_locks for this session and compares each
 * table's relfilenode with the value before the statement.
 */
export async function rehearse(sql: Sql, input: { setup: string; migration: string }, limits: Limits = DEFAULT_LIMITS, schema = schemaName()): Promise<Rehearsal> {
  if (!/^r_[0-9a-z]+_[0-9a-f]{12}$/.test(schema)) throw new Error('bad schema name')
  const setupPlan = await plan('setup', input.setup)
  const migrationPlan = await plan('migration', input.migration)
  const db = await sql.reserve()
  try {
    const info = await db<{ version: string }[]>`select current_setting('server_version') as version`
    const version = info[0]?.version ?? 'unknown'
    await db.unsafe(`create schema ${schema}`)
    await db.unsafe(`create function ${schema}.lockstep_noop() returns trigger language plpgsql as 'begin return coalesce(new, old); end'`)

    const deadline = performance.now() + limits.budgetMs
    const setup = await runPhase(db, schema, 'setup', setupPlan, limits, true, deadline)
    if (setup.some((s) => s.status === 'error')) {
      return { postgres: version, setup, migration: notRun(migrationPlan), ms: 0 }
    }
    const migration = await runPhase(db, schema, 'migration', migrationPlan, limits, false, deadline)
    const ms = migration.reduce((a, s) => a + (s.ms ?? 0), 0)
    return { postgres: version, setup, migration, ms }
  } finally {
    await db.unsafe(`drop schema if exists ${schema} cascade`).catch(() => undefined)
    db.release()
  }
}

async function runPhase(db: ReservedSql, schema: string, phase: Phase, steps: Planned[], limits: Limits, commit: boolean, deadline: number): Promise<Step[]> {
  const out: Step[] = []
  await db.unsafe('begin')
  let failed = false
  try {
    await db.unsafe(`set local search_path = ${schema}`)
    await db.unsafe(`set local statement_timeout = ${limits.statementTimeoutMs}`)
    await db.unsafe(`set local lock_timeout = ${limits.lockTimeoutMs}`)
    let held = await locks(db, schema)
    for (const [index, p] of steps.entries()) {
      if (failed) {
        out.push({ index, status: 'not-run', label: p.label, locks: [], rewritten: [] })
        continue
      }
      if (performance.now() > deadline) {
        failed = true
        out.push({ index, status: 'not-run', label: p.label, locks: [], rewritten: [], message: 'The rehearsal ran out of time before this statement.' })
        continue
      }
      if (!p.run) {
        out.push({ index, status: 'skipped', label: p.label, locks: [], rewritten: [], message: p.skipReason })
        continue
      }
      const before = phase === 'migration' ? await files(db, schema) : new Map<number, { name: string; file: string }>()
      const t0 = performance.now()
      try {
        await db.unsafe(p.text)
      } catch (e) {
        failed = true
        out.push({ index, status: 'error', label: p.label, locks: [], rewritten: [], ms: performance.now() - t0, message: pgMessage(e) })
        continue
      }
      const ms = performance.now() - t0
      if (phase === 'setup') {
        out.push({ index, status: 'ok', label: p.label, ms, locks: [], rewritten: [] })
        continue
      }
      const now = await locks(db, schema)
      const fresh = now
        .filter((l) => !held.some((h) => h.oid === l.oid && h.mode === l.mode))
        // A rename changes relname: report the name the statement used.
        .map((l) => ({ table: before.get(l.oid)?.name ?? l.table, mode: l.mode }))
      held = now
      const after = await files(db, schema)
      const rewritten = [...before].filter(([oid, b]) => after.has(oid) && after.get(oid)!.file !== b.file).map(([, b]) => b.name)
      out.push({ index, status: 'ok', label: p.label, ms, locks: fresh, rewritten })
    }
  } finally {
    await db.unsafe(commit && !failed ? 'commit' : 'rollback')
  }
  return out
}

async function locks(db: ReservedSql, schema: string): Promise<(ObservedLock & { oid: number })[]> {
  const rows = await db<{ oid: number; table: string; mode: string }[]>`
    select c.oid::int as oid, c.relname as table, l.mode
    from pg_locks l join pg_class c on c.oid = l.relation
    where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
      and c.relkind in ('r', 'p', 'm') and c.relnamespace = ${schema}::regnamespace
    order by c.relname, l.mode`
  return rows.map((r) => ({ oid: r.oid, table: r.table, mode: MODE[r.mode] ?? 'ACCESS EXCLUSIVE' }))
}

async function files(db: ReservedSql, schema: string): Promise<Map<number, { name: string; file: string }>> {
  const rows = await db<{ oid: number; name: string; file: string }[]>`
    select c.oid::int as oid, c.relname as name, pg_relation_filenode(c.oid)::text as file
    from pg_class c
    where c.relkind in ('r', 'p', 'm') and c.relnamespace = ${schema}::regnamespace`
  return new Map(rows.map((r) => [r.oid, { name: r.name, file: r.file }]))
}

function notRun(steps: Planned[]): Step[] {
  return steps.map((p, index) => ({ index, status: 'not-run', label: p.label, locks: [], rewritten: [] }))
}

/** Postgres's own error text, which is about the visitor's SQL. Never the
 * stack or connection details. */
function pgMessage(e: unknown): string {
  const err = e as { message?: string; code?: string }
  if (err.code === '57014') return 'Cancelled: the statement ran past the rehearsal time limit.'
  if (err.code === '55P03') return 'Gave up waiting for a lock.'
  const m = (err.message ?? 'The statement failed.').replace(/\br_[0-9a-z]+_[0-9a-f]+\./g, '')
  return m.charAt(0).toUpperCase() + m.slice(1)
}

export { RejectedError }
