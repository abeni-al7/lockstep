import type { Catalog } from './catalog.ts'
import { resolve } from './catalog.ts'
import type { Impact, LockMode } from './locks.ts'
import { impact, rank, strongest } from './locks.ts'
import type { Effect, Node, Risk, RuleId, Severity, Work, WorkKind } from './statements.ts'
import { classify } from './statements.ts'

export type TransactionMode = 'auto' | 'single' | 'none'

export interface Options {
  /** How the migration tool runs the file. "auto" follows explicit
   * BEGIN/COMMIT if present, otherwise wraps everything in one transaction
   * unless a statement cannot run inside one. */
  transaction?: TransactionMode
  catalog?: Catalog
  /** Target Postgres major version, 13 to 18. */
  version?: number
}

export interface Statement {
  index: number
  text: string
  /** 1-based line of the first character. */
  line: number
  label: string
  effect: Effect
  /** Transaction number, or null when the statement runs on its own. */
  txn: number | null
  /** Rough duration range in seconds, when table sizes are known. */
  estimate?: [number, number]
}

export interface Segment {
  from: number
  to: number
  mode: LockMode
  impact: Impact
  /** The lock was taken by this statement (as opposed to still held). */
  takenAt: number[]
}

export interface Lane {
  table: string
  /** Created by this migration: nobody else can be using it yet. */
  fresh: boolean
  rows?: number
  bytes?: number
  segments: Segment[]
}

export interface Finding extends Risk {
  statement: number
  /** Severity before table size was taken into account. */
  baseSeverity: Severity
  note?: string
}

export interface Analysis {
  statements: Statement[]
  lanes: Lane[]
  findings: Finding[]
  transactions: { id: number; from: number; to: number; implicit: boolean }[]
  transactionMode: Exclude<TransactionMode, 'auto'> | 'explicit'
  errors: string[]
  version: number
}

/** Rows below which a table counts as small: a scan or rewrite takes well
 * under a second on ordinary hardware. */
const SMALL_ROWS = 10_000
const SMALL_BYTES = 32 * 1024 * 1024

/** Throughput ranges in bytes per second, deliberately wide: they depend on
 * disks, row width, indexes and load. */
const RATE: Record<WorkKind, [number, number]> = {
  scan: [150e6, 800e6],
  rewrite: [25e6, 150e6],
  index: [20e6, 120e6],
  rows: [15e6, 80e6],
}

export interface Parsed {
  stmts: { stmt: Node; stmt_location?: number; stmt_len?: number }[]
}

/** Analyses an already-parsed migration. `sql` must be the text that was parsed. */
export function analyzeParsed(sql: string, parsed: Parsed, opts: Options = {}): Analysis {
  const version = opts.version ?? opts.catalog?.version ?? 17
  const bytes = new TextEncoder().encode(sql)
  const dec = new TextDecoder()
  const statements: Statement[] = []
  for (const [i, s] of parsed.stmts.entries()) {
    const start = s.stmt_location ?? 0
    const end = s.stmt_len ? start + s.stmt_len : bytes.length
    const raw = dec.decode(bytes.slice(start, end))
    const lead = raw.length - raw.trimStart().length
    const text = raw.trim()
    const before = dec.decode(bytes.slice(0, start)) + raw.slice(0, lead)
    const line = before.split('\n').length
    const effect = classify(s.stmt, { catalog: opts.catalog, text, version })
    statements.push({ index: i, text, line, label: effect.label, effect, txn: null })
  }

  const transactions = assignTransactions(statements, opts.transaction ?? 'auto')
  const mode: Analysis['transactionMode'] = statements.some((s) => s.effect.transaction)
    ? 'explicit'
    : transactions.length === 1 && transactions[0]!.implicit && statements.length > 0
      ? 'single'
      : 'none'

  // Tables created by this migration, and the statement that created them.
  const createdAt = new Map<string, number>()
  for (const s of statements) for (const t of s.effect.creates) if (!createdAt.has(t)) createdAt.set(t, s.index)
  const fresh = (t: string, at: number) => {
    const c = createdAt.get(t)
    return c !== undefined && c <= at
  }

  const info = (t: string) => (opts.catalog ? resolve(opts.catalog.tables, t)?.[1] : undefined)

  for (const s of statements) {
    const est = estimate(s.effect.work, info)
    if (est) s.estimate = est
  }

  const lanes = buildLanes(statements, transactions, fresh, info)
  const findings: Finding[] = []

  const errors: string[] = []
  for (const s of statements) {
    for (const r of s.effect.risks) {
      if (r.table && fresh(r.table, s.index - 1) && r.rule !== 'drop-table') continue
      findings.push(sized({ ...r, statement: s.index, baseSeverity: r.severity }, info))
    }
    if (s.effect.outsideTransaction && s.txn !== null) {
      errors.push(`Statement ${s.index + 1} (${s.label}) cannot run inside a transaction block. Postgres will reject the migration.`)
      findings.push({
        rule: 'concurrently-in-transaction',
        severity: 'high',
        baseSeverity: 'high',
        statement: s.index,
        title: `${s.label} fails inside a transaction`,
        detail: 'Postgres refuses to run this inside BEGIN ... COMMIT. Most migration tools wrap each file in a transaction: put this statement in its own migration and turn the wrapper off for it (for example disable_ddl_transaction! in Rails, atomic = False in Django, -- migrate:up transaction:false in dbmate).',
      })
    }
  }

  findings.push(...lockTimeoutFindings(statements, fresh))
  findings.push(...heldLockFindings(statements, transactions, fresh, info))

  const order: Record<Severity, number> = { high: 0, medium: 1, low: 2 }
  findings.sort((a, b) => order[a.severity] - order[b.severity] || a.statement - b.statement)
  return { statements, lanes, findings, transactions, transactionMode: mode, errors, version }
}

function assignTransactions(statements: Statement[], mode: TransactionMode): Analysis['transactions'] {
  const out: Analysis['transactions'] = []
  const explicit = statements.some((s) => s.effect.transaction)
  if (explicit) {
    let open: { id: number; from: number } | null = null
    for (const s of statements) {
      const t = s.effect.transaction
      if (t === 'begin' && !open) {
        open = { id: out.length, from: s.index }
        s.txn = open.id
      } else if ((t === 'commit' || t === 'rollback') && open) {
        s.txn = open.id
        out.push({ id: open.id, from: open.from, to: s.index, implicit: false })
        open = null
      } else if (open) {
        s.txn = open.id
      }
    }
    if (open) out.push({ id: open.id, from: open.from, to: statements.length - 1, implicit: false })
    return out
  }
  const single = mode === 'single' || (mode === 'auto' && !statements.some((s) => s.effect.outsideTransaction))
  if (single && statements.length) {
    for (const s of statements) s.txn = 0
    out.push({ id: 0, from: 0, to: statements.length - 1, implicit: true })
  }
  return out
}

/** Locks are released only at the end of the transaction that took them. */
function heldUntil(s: Statement, transactions: Analysis['transactions']): number {
  return s.txn === null ? s.index : (transactions[s.txn]?.to ?? s.index)
}

function buildLanes(
  statements: Statement[],
  transactions: Analysis['transactions'],
  fresh: (t: string, at: number) => boolean,
  info: (t: string) => { rows: number; bytes: number } | undefined,
): Lane[] {
  const order: string[] = []
  const held = new Map<string, { mode: LockMode; at: number[] }[]>()
  for (const s of statements) {
    for (const l of s.effect.locks) {
      if (!held.has(l.table)) {
        held.set(l.table, [])
        order.push(l.table)
      }
    }
  }
  const lanes: Lane[] = []
  for (const table of order) {
    // The mode in force on this table at each statement.
    const at: ({ mode: LockMode; takenAt: number[] } | null)[] = statements.map(() => null)
    for (const s of statements) {
      for (const l of s.effect.locks) {
        if (l.table !== table) continue
        const until = heldUntil(s, transactions)
        for (let i = s.index; i <= until; i++) {
          const cur = at[i]
          if (!cur) at[i] = { mode: l.mode, takenAt: i === s.index ? [s.index] : [] }
          else {
            cur.mode = strongest(cur.mode, l.mode)
            if (i === s.index && !cur.takenAt.includes(s.index)) cur.takenAt.push(s.index)
          }
        }
      }
    }
    const segments: Segment[] = []
    for (const [i, cur] of at.entries()) {
      if (!cur) continue
      const last = segments.at(-1)
      if (last && last.to === i - 1 && last.mode === cur.mode && cur.takenAt.length === 0) {
        last.to = i
      } else {
        segments.push({ from: i, to: i, mode: cur.mode, impact: impact(cur.mode), takenAt: cur.takenAt })
      }
    }
    const firstUse = segments[0]?.from ?? 0
    const t = info(table)
    lanes.push({ table, fresh: fresh(table, firstUse), rows: t?.rows, bytes: t?.bytes, segments })
  }
  return lanes
}

function estimate(work: Work[], info: (t: string) => { rows: number; bytes: number } | undefined): [number, number] | undefined {
  let lo = 0
  let hi = 0
  let known = false
  for (const w of work) {
    const t = info(w.table)
    if (!t) continue
    known = true
    const [fast, slow] = RATE[w.kind]
    lo += t.bytes / slow
    hi += t.bytes / fast
  }
  return known ? [lo, hi] : undefined
}

/** Lowers the severity of size-dependent risks on tables the catalog says
 * are small, and says so. */
function sized(f: Finding, info: (t: string) => { rows: number; bytes: number } | undefined): Finding {
  if (!f.dependsOnSize || !f.table) return f
  const t = info(f.table)
  if (!t) return f
  if (t.rows < SMALL_ROWS && t.bytes < SMALL_BYTES) {
    return { ...f, severity: 'low', note: `${f.table} is small (about ${Math.round(t.rows).toLocaleString('en')} rows), so this finishes quickly.` }
  }
  return f
}

function lockTimeoutFindings(statements: Statement[], fresh: (t: string, at: number) => boolean): Finding[] {
  let timeout = false
  for (const s of statements) {
    if (s.effect.setsLockTimeout) timeout = true
    if (timeout) continue
    const strong = s.effect.locks.find((l) => !fresh(l.table, s.index - 1) && (impact(l.mode) === 'reads' || impact(l.mode) === 'writes'))
    if (!strong) continue
    return [
      {
        rule: 'no-lock-timeout' as RuleId,
        severity: 'medium',
        baseSeverity: 'medium',
        statement: s.index,
        table: strong.table,
        title: 'No lock_timeout: one slow query can stall every request',
        detail: `Statement ${s.index + 1} needs ${strong.mode} on ${strong.table}. If any query is running on it, the migration waits, and every new query on ${strong.table} queues behind the migration, even plain SELECTs. A short lock_timeout makes the migration give up instead, so you can retry it.`,
        fix: `SET lock_timeout = '3s';\n-- at the top of the migration (SET LOCAL inside an explicit transaction),\n-- and retry the migration if it times out.`,
      },
    ]
  }
  return []
}

function heldLockFindings(
  statements: Statement[],
  transactions: Analysis['transactions'],
  fresh: (t: string, at: number) => boolean,
  info: (t: string) => { rows: number; bytes: number } | undefined,
): Finding[] {
  const out: Finding[] = []
  for (const tx of transactions) {
    const inTx = statements.filter((s) => s.txn === tx.id)
    for (const s of inTx) {
      const slow = s.effect.work.filter((w) => !fresh(w.table, s.index - 1))
      if (!slow.length) continue
      const targets = new Set(slow.map((w) => w.table))
      // Strong locks taken earlier in this transaction on other tables.
      const held = new Map<string, LockMode>()
      for (const p of inTx) {
        if (p.index >= s.index) break
        for (const l of p.effect.locks) {
          if (targets.has(l.table) || fresh(l.table, s.index)) continue
          const i = impact(l.mode)
          if (i !== 'reads' && i !== 'writes') continue
          held.set(l.table, held.has(l.table) ? strongest(held.get(l.table)!, l.mode) : l.mode)
        }
      }
      if (!held.size) continue
      const worst = [...held.values()].reduce((a, b) => (rank(a) >= rank(b) ? a : b))
      const offline = [...held].filter(([, m]) => impact(m) === 'reads').map(([t]) => t)
      const readonly = [...held].filter(([, m]) => impact(m) === 'writes').map(([t]) => t)
      const parts = [offline.length ? `${list(offline)} cannot be read or written` : '', readonly.length ? `${list(readonly)} cannot be written` : ''].filter(Boolean)
      const target = [...targets][0]!
      const small = slow.every((w) => {
        const t = info(w.table)
        return t && t.rows < SMALL_ROWS && t.bytes < SMALL_BYTES
      })
      const sev: Severity = small ? 'low' : impact(worst) === 'reads' ? 'high' : 'medium'
      out.push({
        rule: 'lock-held-during-work',
        severity: sev,
        baseSeverity: impact(worst) === 'reads' ? 'high' : 'medium',
        statement: s.index,
        table: [...held.keys()][0],
        title: `${parts.join(', and ')} while statement ${s.index + 1} ${verb(slow[0]!.kind)} ${target}`,
        detail: `Locks last until the transaction commits. ${list([...held.keys()])} ${held.size === 1 ? 'was' : 'were'} locked by an earlier statement in this transaction, and stay${held.size === 1 ? 's' : ''} locked for as long as statement ${s.index + 1} takes. Move the slow step into its own transaction, or run it first.`,
        note: small ? 'The slow step is on a small table, so the wait is short.' : undefined,
      })
    }
  }
  return out
}

function verb(k: WorkKind) {
  return { rewrite: 'rewrites', scan: 'scans', index: 'builds an index on', rows: 'updates rows in' }[k]
}

function list(xs: string[]) {
  if (xs.length <= 1) return xs[0] ?? ''
  return `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`
}
