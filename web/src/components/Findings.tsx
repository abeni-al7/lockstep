import type { Analysis } from '@lockstep/core'
import { durationRange } from '../lib/format.ts'
import { cueSheet } from '../lib/model.ts'
import { CopyButton } from './Copy.tsx'

interface Props {
  analysis: Analysis | null
  /** The editor does not parse; what is shown is from the last version that did. */
  error: { message: string; line?: number } | null
  current: number | null
  onJump: (statement: number) => void
}

const SEVERITY = { high: 'High risk', medium: 'Medium risk', low: 'Low risk' }

/** The cue sheet: one ruled entry per finding, headed by the cue numbers it
 * is about, which match the boxed numbers in the editor's gutter. */
export function Findings({ analysis, error, current, onJump }: Props) {
  if (error) {
    return (
      <>
        <div className="paused" role="status">
          <strong>Analysis paused</strong>
          {error.line ? `Fix line ${error.line} to see findings again.` : 'Fix the SQL to see findings again.'}
          {analysis && analysis.findings.length > 0 && ' The list below is from the last version that parsed.'}
        </div>
        {analysis && analysis.findings.length > 0 && <Sheet analysis={analysis} current={null} onJump={onJump} stale />}
      </>
    )
  }
  if (!analysis) return null
  if (!analysis.statements.length) {
    return (
      <div className="empty">
        <strong>No migration yet</strong>
        Paste SQL into the editor, or pick an example from the menu.
      </div>
    )
  }
  return <Sheet analysis={analysis} current={current} onJump={onJump} />
}

/** Rendered separately so the stale list can follow the paused notice. */
export function Sheet({ analysis, current, onJump, stale = false }: { analysis: Analysis; current: number | null; onJump: (i: number) => void; stale?: boolean }) {
  const entries = cueSheet(analysis)
  return (
    <div className={stale ? 'is-stale' : undefined}>
      {analysis.errors.map((e) => (
        <p className="notice notice-error" key={e} role="alert" style={{ marginBottom: 12 }}>
          {e}
        </p>
      ))}
      {entries.length === 0 ? (
        <div className="empty">
          <strong>No findings</strong>
          Nothing here blocks reads or writes for longer than it takes to change the catalog.
        </div>
      ) : (
        <ol className="sheet">
          {entries.map((e) => (
            <li key={e.key} className={`sheet-row${current !== null && e.statements.includes(current) ? ' is-current' : ''}`}>
              <div className="sheet-cues">
                {e.statements.map((i) => (
                  <button
                    type="button"
                    key={i}
                    className={`cue-static${current === i ? ' is-current' : ''}`}
                    onClick={() => onJump(i)}
                    aria-label={`Go to statement ${i + 1}`}
                    disabled={stale}
                  >
                    {i + 1}
                  </button>
                ))}
              </div>
              <div className="sheet-body">
                <h2 className="sheet-title">{e.title}</h2>
                <p className="sheet-meta">
                  <span className={`sev sev-${e.severity}`}>{SEVERITY[e.severity]}</span>
                  {e.estimate && <span>, {durationRange(e.estimate)}</span>}
                </p>
                <p className="sheet-detail">{e.detail}</p>
                {e.note && <p className="sheet-detail sheet-note">{e.note}</p>}
                {e.fix && (
                  <div className="fix">
                    <p className="fix-label">Safer</p>
                    <pre>{e.fix}</pre>
                    {!stale && <CopyButton text={e.fix} />}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
