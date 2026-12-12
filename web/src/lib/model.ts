import { rank, impact, type Analysis, type Impact, type Lane, type LockMode, type Statement } from '@lockstep/core'
import type { Rehearsal } from './api.ts'
import { short } from './format.ts'

/** First and last editor line of a statement, skipping the comments and blank
 * lines Postgres counts as part of the statement's leading whitespace. */
export function lineSpan(s: Statement): { first: number; last: number } {
  const lines = s.text.split('\n')
  let skip = 0
  while (skip < lines.length - 1 && /^\s*(--.*)?$/.test(lines[skip]!)) skip++
  return { first: s.line + skip, last: s.line + lines.length - 1 }
}

/** The statement on a given editor line, or the nearest one before it. */
export function statementAt(a: Analysis, line: number): number | null {
  let found: number | null = null
  for (const s of a.statements) {
    if (s.line > line) break
    found = s.index
    if (lineSpan(s).last >= line) break
  }
  return found
}

export function worstImpact(lane: Lane): Impact {
  const order: Impact[] = ['reads', 'writes', 'ddl', 'none']
  for (const i of order) if (lane.segments.some((s) => s.impact === i)) return i
  return 'none'
}

/** True when some statement in the stretch does real work (rewrite, scan,
 * index build, row changes): the lock is then held for as long as that work
 * takes, not just for a catalog update. */
export function busy(a: Analysis, from: number, to: number): boolean {
  return a.statements.slice(from, to + 1).some((s) => s.effect.work.length > 0)
}

/** How a lane hurts traffic at its worst, counting a stretch that does no
 * work as a brief blip. */
export function severityOf(a: Analysis, lane: Lane): 'offline' | 'read-only' | 'brief' | 'none' {
  const rs = runs(lane)
  if (rs.some((r) => r.impact === 'reads' && busy(a, r.from, r.to))) return 'offline'
  if (rs.some((r) => r.impact === 'writes' && busy(a, r.from, r.to))) return 'read-only'
  if (rs.some((r) => r.impact === 'reads' || r.impact === 'writes')) return 'brief'
  return 'none'
}

export interface Headline {
  offline: Lane[]
  readOnly: Lane[]
  brief: Lane[]
  sentence: string
}

export function headline(a: Analysis): Headline {
  const live = a.lanes.filter((l) => !l.fresh)
  const offline = live.filter((l) => severityOf(a, l) === 'offline')
  const readOnly = live.filter((l) => severityOf(a, l) === 'read-only')
  const brief = live.filter((l) => severityOf(a, l) === 'brief')
  const tables = (n: number) => `${n} ${n === 1 ? 'table' : 'tables'}`
  const parts: string[] = []
  if (offline.length) parts.push(`takes ${tables(offline.length)} offline while work runs`)
  if (readOnly.length) parts.push(`makes ${parts.length ? readOnly.length : tables(readOnly.length)} read-only`)
  let sentence: string
  if (!a.statements.length) sentence = 'Nothing to analyse yet'
  else if (parts.length) sentence = cap(parts.join(' and '))
  else if (brief.length) sentence = `Blocks ${tables(brief.length)} only for catalog updates`
  else if (live.length) sentence = 'Every table stays readable and writable'
  else sentence = 'Touches no existing tables'
  return { offline, readOnly, brief, sentence }
}

function cap(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** Predicted locks taken by one statement, strongest per table. */
export function predictedAt(s: Statement): Map<string, LockMode> {
  const out = new Map<string, LockMode>()
  for (const l of s.effect.locks) {
    if (l.viaIndex && l.table === l.viaIndex) continue // index whose table is unknown
    const t = short(l.table)
    const prev = out.get(t)
    if (!prev || rank(l.mode) > rank(prev)) out.set(t, l.mode)
  }
  return out
}

export interface Check {
  table: string
  predicted?: LockMode
  observed?: LockMode
  /** The predicted mode was already held from an earlier statement. */
  held?: boolean
  match: boolean
}

export interface StepCheck {
  index: number
  checks: Check[]
  predictedRewrite: string[]
  observedRewrite: string[]
  rewriteMatch: boolean
}

/** Lines up the rehearsal with the prediction, statement by statement. Only
 * statements the sandbox ran are compared, and only for tables that existed
 * before the migration. Agreement means the same strongest mode, or at least
 * the same effect on traffic. */
export function compare(a: Analysis, r: Rehearsal): StepCheck[] {
  const fresh = new Set(a.lanes.filter((l) => l.fresh).map((l) => short(l.table)))
  const out: StepCheck[] = []
  // The sandbox runs everything in one transaction and reports only locks a
  // statement adds. A mode already held from an earlier statement adds no
  // row to pg_locks, so it cannot be observed again.
  const held = new Map<string, Set<LockMode>>()
  for (const step of r.migration) {
    const s = a.statements[step.index]
    if (!s || step.status !== 'ok') continue
    const predicted = predictedAt(s)
    const observed = new Map<string, LockMode>()
    for (const l of step.locks) {
      const t = short(l.table)
      const prev = observed.get(t)
      if (!prev || rank(l.mode) > rank(prev)) observed.set(t, l.mode)
    }
    const tables = new Set([...predicted.keys(), ...observed.keys()])
    const checks: Check[] = []
    for (const table of tables) {
      if (fresh.has(table)) continue
      const p = predicted.get(table)
      const o = observed.get(table)
      const already = !!p && !!held.get(table)?.has(p)
      const match = already ? !o || rank(o) <= rank(p!) : !!p && !!o && (p === o || impact(p) === impact(o))
      checks.push({ table, predicted: p, observed: o, held: already || undefined, match })
    }
    for (const [t, m] of [...predicted, ...observed]) {
      if (!held.has(t)) held.set(t, new Set())
      held.get(t)!.add(m)
    }
    const predictedRewrite = s.effect.work.filter((w) => w.kind === 'rewrite').map((w) => short(w.table))
    const observedRewrite = step.rewritten.map(short)
    const truncate = s.label.startsWith('TRUNCATE')
    out.push({
      index: step.index,
      checks,
      predictedRewrite,
      observedRewrite,
      rewriteMatch: truncate || sameSet(predictedRewrite.filter((t) => !fresh.has(t)), observedRewrite.filter((t) => !fresh.has(t))),
    })
  }
  return out
}

function sameSet(a: string[], b: string[]) {
  const x = new Set(a)
  const y = new Set(b)
  return x.size === y.size && [...x].every((v) => y.has(v))
}

export interface Run {
  impact: Impact
  from: number
  to: number
  /** Each statement that took a lock in this run, with the mode it took. */
  taken: { at: number; mode: LockMode }[]
  /** The lock carries straight on into the next run (a different impact). */
  continues: boolean
}

/** Joins back-to-back segments with the same effect on traffic: a table held
 * under ACCESS EXCLUSIVE across five statements is one stretch offline,
 * whichever statement re-took the lock. */
export function runs(lane: Lane): Run[] {
  const out: Run[] = []
  for (const seg of lane.segments) {
    const last = out[out.length - 1]
    const taken = seg.takenAt.map((at) => ({ at, mode: seg.mode }))
    if (last && last.impact === seg.impact && seg.from <= last.to + 1) {
      last.to = Math.max(last.to, seg.to)
      last.taken.push(...taken.filter((t) => !last.taken.some((x) => x.at === t.at)))
    } else {
      if (last && seg.from <= last.to + 1) last.continues = true
      out.push({ impact: seg.impact, from: seg.from, to: seg.to, taken, continues: false })
    }
  }
  return out
}

/** "Offline for statement 6, read-only for statements 2–5". A stretch with
 * no real work in it is called brief. */
export function laneSummary(a: Analysis, lane: Lane): string {
  const parts: string[] = []
  for (const impact of ['reads', 'writes'] as const) {
    const rs = runs(lane).filter((r) => r.impact === impact)
    if (!rs.length) continue
    const word = impact === 'reads' ? 'offline' : 'read-only'
    const where = rs.map((r) => (r.from === r.to ? `statement ${r.from + 1}` : `statements ${r.from + 1}–${r.to + 1}`)).join(' and ')
    const quick = rs.every((r) => !busy(a, r.from, r.to))
    parts.push(`${quick ? `briefly ${word}` : word} for ${where}`)
  }
  return cap(parts.join(', '))
}

export interface Entry {
  key: string
  /** Statement indexes this entry is about, in order. */
  statements: number[]
  severity: 'high' | 'medium' | 'low'
  title: string
  detail: string
  note?: string
  fix?: string
  estimate?: [number, number]
}

const ORDER = { high: 0, medium: 1, low: 2 } as const

/** Findings as the cue sheet lists them. "Table stays locked while statement
 * N works" repeats for every slow statement in a transaction; those become
 * one entry per table that names all the statements. */
export function cueSheet(a: Analysis): Entry[] {
  const out: Entry[] = []
  const held = new Map<string, Entry>()
  for (const f of a.findings) {
    const s = a.statements[f.statement]
    if (f.rule === 'lock-held-during-work' && f.table) {
      const key = `held:${f.table}`
      const prev = held.get(key)
      if (prev) {
        prev.statements.push(f.statement)
        if (ORDER[f.severity] < ORDER[prev.severity]) prev.severity = f.severity
        if (!f.note) prev.note = undefined
        continue
      }
      const e: Entry = { key, statements: [f.statement], severity: f.severity, title: f.title, detail: f.detail, note: f.note, estimate: s?.estimate }
      held.set(key, e)
      out.push(e)
      continue
    }
    out.push({ key: `${f.rule}:${f.statement}:${out.length}`, statements: [f.statement], severity: f.severity, title: f.title, detail: f.detail, note: f.note, fix: f.fix, estimate: s?.estimate })
  }
  for (const e of held.values()) {
    if (e.statements.length < 2) continue
    const t = short(e.key.slice(5))
    const list = e.statements.map((i) => i + 1)
    const names = `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`
    e.title = `${t} stays locked while statements ${names} do slow work`
    e.detail = `Locks last until the transaction commits. ${t} was locked by an earlier statement in this transaction, so it stays locked for as long as each of these statements takes. Move the slow steps into their own transactions, or run them first.`
    e.estimate = undefined
  }
  return out.sort((x, y) => ORDER[x.severity] - ORDER[y.severity] || x.statements[0]! - y.statements[0]!)
}
