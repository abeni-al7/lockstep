import { useLayoutEffect, useMemo, useRef } from 'react'
import { IMPACT_TEXT, impact, type Analysis, type Lane } from '@lockstep/core'
import { MODE_SHORT, count, bytes as fmtBytes, range, short } from '../lib/format.ts'
import { lineSpan, predictedAt, runs, type StepCheck } from '../lib/model.ts'

const LINE = 22
const PAD = 12
const COL = 60

interface Props {
  sql: string
  onChange: (sql: string) => void
  analysis: Analysis | null
  stale: boolean
  current: number | null
  errorLine?: number
  checks: StepCheck[] | null
  onCursor: (line: number) => void
  editorRef: React.RefObject<HTMLTextAreaElement | null>
}

/** The prompt book: SQL on the left, one margin column per table on the
 * right, where each lock is drawn as a bracket from the statement that takes
 * it to the one that releases it. */
export function Script({ sql, onChange, analysis, stale, current, errorLine, checks, onCursor, editorRef }: Props) {
  const lines = useMemo(() => sql.split('\n').length, [sql])
  const height = PAD + lines * LINE + 48
  const lanes = analysis?.lanes ?? []
  const cols = Math.max(lanes.length, 1)
  const local = useRef<HTMLTextAreaElement | null>(null)

  useLayoutEffect(() => {
    if (local.current) local.current.style.height = `${height}px`
  }, [height])

  const y = (line: number) => PAD + (line - 1) * LINE

  const cursor = (el: HTMLTextAreaElement) => {
    onCursor(el.value.slice(0, el.selectionStart).split('\n').length)
  }

  const spans = analysis?.statements.map(lineSpan) ?? []
  const currentSpan = current !== null ? spans[current] : undefined

  const jump = (i: number) => {
    const el = local.current
    const s = analysis?.statements[i]
    if (!el || !s) return
    const first = spans[i]!.first
    const offset = sql.split('\n').slice(0, first - 1).join('\n').length + (first > 1 ? 1 : 0)
    el.focus()
    el.setSelectionRange(offset, offset)
    onCursor(first)
  }

  return (
    <section className="script" aria-label="Migration" style={{ '--cols': cols, '--col-w': `${COL}px`, '--margin-w': `${cols * COL}px` } as React.CSSProperties}>
      <div className="script-head">
        <p className="script-title">
          {analysis ? `${analysis.statements.length} ${analysis.statements.length === 1 ? 'statement' : 'statements'}` : 'Migration'}
        </p>
        <div className="margin-heads" role="list" aria-label="Tables">
          {lanes.length ? (
            lanes.map((lane) => (
              <div className="margin-head" role="listitem" key={lane.table} title={laneTitle(lane)}>
                <span>{short(lane.table)}</span>
                <small>{lane.fresh ? 'new' : lane.rows !== undefined ? `${count(lane.rows)} rows` : ' '}</small>
              </div>
            ))
          ) : (
            <div className="margin-head" role="listitem">
              <small>Tables</small>
            </div>
          )}
        </div>
      </div>

      <div className="script-body">
        <div className="gutter" aria-hidden="true" style={{ minHeight: height }}>
          {Array.from({ length: lines }, (_, i) => (
            <span className="gutter-line" key={i} style={{ top: y(i + 1) }}>
              {i + 1}
            </span>
          ))}
        </div>

        <div className="code">
          <div className="code-bands" aria-hidden="true">
            {currentSpan && <div className="band band-current" style={{ top: y(currentSpan.first), height: (currentSpan.last - currentSpan.first + 1) * LINE }} />}
            {errorLine && <div className="band band-error" style={{ top: y(errorLine), height: LINE }} />}
          </div>
          <label htmlFor="sql" className="sr-only">
            Migration SQL
          </label>
          <textarea
            id="sql"
            ref={(el) => {
              local.current = el
              editorRef.current = el
            }}
            value={sql}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            wrap="off"
            placeholder="Paste a migration, or pick an example above."
            onChange={(e) => {
              onChange(e.target.value)
              cursor(e.target)
            }}
            onSelect={(e) => cursor(e.currentTarget)}
            onClick={(e) => cursor(e.currentTarget)}
          />
          {/* Cue numbers ride over the gutter, one per statement. */}
        </div>

        <div className="margin" style={{ minHeight: height }} aria-hidden={lanes.length ? undefined : true}>
          {lanes.length ? (
            <Brackets lanes={lanes} analysis={analysis!} spans={spans} stale={stale} checks={checks} current={current} y={y} />
          ) : (
            <p className="margin-empty">Locks appear here as you type.</p>
          )}
        </div>

        {analysis && (
          <div className="cues" style={{ position: 'absolute', left: 0, top: 0, width: 56 }}>
            {analysis.statements.map((s, i) => {
              const sev = analysis.findings.find((f) => f.statement === i)?.severity
              const hits = s.effect.locks.filter((l) => !lanes.find((x) => x.table === l.table)?.fresh).map((l) => impact(l.mode))
              const cueImpact = hits.includes('reads') ? 'reads' : hits.includes('writes') ? 'writes' : null
              return (
                <button
                  type="button"
                  key={i}
                  className={`cue${cueImpact ? ` cue-${cueImpact}` : ''}${current === i ? ' is-current' : ''}`}
                  style={{ top: y(spans[i]!.first) + 2 }}
                  onClick={() => jump(i)}
                  aria-label={`Statement ${i + 1}: ${s.label}${cueImpact ? `, blocks ${cueImpact === 'reads' ? 'reads and writes' : 'writes'}` : ''}${sev ? `, ${sev} risk` : ''}`}
                  title={s.label}
                >
                  {i + 1}
                </button>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}

function laneTitle(lane: Lane): string {
  const size = lane.rows !== undefined ? ` (${count(lane.rows)} rows, ${fmtBytes(lane.bytes ?? 0)})` : ''
  if (lane.fresh) return `${lane.table}: created by this migration`
  return `${lane.table}${size}\n` + lane.segments.map((s) => `${IMPACT_TEXT[s.impact]}: ${range(s.from, s.to)} (${s.mode})`).join('\n')
}

interface BracketProps {
  lanes: Lane[]
  analysis: Analysis
  spans: { first: number; last: number }[]
  stale: boolean
  checks: StepCheck[] | null
  current: number | null
  y: (line: number) => number
}

function Brackets({ lanes, analysis, spans, stale, checks, current, y }: BracketProps) {
  const top = (i: number) => y(spans[i]!.first)
  const bottom = (i: number) => y(spans[i]!.last + 1)
  const byStep = new Map(checks?.map((c) => [c.index, c]) ?? [])
  return (
    <svg width={lanes.length * COL} height="100%" style={{ opacity: stale ? 0.35 : 1 }}>
      <defs>
        <pattern id="hatch-writes" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="5" height="5" fill="var(--cue-amber-tint)" />
          <rect width="2" height="5" fill="var(--cue-amber)" />
        </pattern>
      </defs>
      {lanes.map((lane, c) => {
        const x0 = c * COL
        return (
          <g key={lane.table} className={lane.fresh ? 'bracket-fresh' : undefined}>
            <line className="margin-col-rule" x1={x0 + COL - 0.5} x2={x0 + COL - 0.5} y1={0} y2="100%" />
            {runs(lane).map((run, k, all) => {
              const t = top(run.from)
              const next = all[k + 1]
              const b = run.continues && next ? top(next.from) : bottom(run.to) - 4
              const h = Math.max(b - t, 6)
              const bx = x0 + 10
              const w = run.impact === 'reads' || run.impact === 'writes' ? 10 : run.impact === 'ddl' ? 4 : 1
              return (
                <g key={k}>
                  <title>{`${short(lane.table)}: ${IMPACT_TEXT[run.impact].toLowerCase()}, ${range(run.from, run.to)}`}</title>
                  {run.impact === 'none' ? (
                    <line className="bracket-none" x1={bx + 0.5} x2={bx + 0.5} y1={t} y2={t + h} />
                  ) : (
                    <rect className={`bracket-${run.impact}`} x={bx} y={t} width={w} height={h} rx={1} strokeWidth={run.impact === 'writes' ? 1 : 0} />
                  )}
                  {!run.continues && <line className="bracket-tick" stroke="var(--ink-3)" x1={bx - 2} x2={bx + Math.max(w, 8) + 2} y1={t + h + 0.5} y2={t + h + 0.5} />}
                  {run.taken.map(({ at, mode }) => (
                    <g key={at}>
                      <line className="bracket-tick" stroke={current === at ? 'var(--go)' : 'var(--ink-2)'} strokeWidth={current === at ? 2.5 : 1.5} x1={x0 + 2} x2={bx} y1={top(at) + 0.5} y2={top(at) + 0.5} />
                      <text className="go-label" x={bx + Math.max(w, 2) + 4} y={top(at) + 11}>
                        {MODE_SHORT[predictedAt(analysis.statements[at]!).get(short(lane.table)) ?? mode]}
                      </text>
                    </g>
                  ))}
                </g>
              )
            })}
            {[...byStep.values()].map((step) => {
              const check = step.checks.find((ch) => ch.table === short(lane.table))
              if (!check) return null
              const cy = top(step.index) + 15
              const cx = x0 + COL - 10
              return check.match ? (
                <rect key={`r${step.index}`} className="seen-ok" x={cx - 3.5} y={cy - 3.5} width={7} height={7} transform={`rotate(45 ${cx} ${cy})`} />
              ) : (
                <rect key={`r${step.index}`} className="seen-miss" x={cx - 3.5} y={cy - 3.5} width={7} height={7} transform={`rotate(45 ${cx} ${cy})`} />
              )
            })}
          </g>
        )
      })}
    </svg>
  )
}
