import type { Analysis } from '@lockstep/core'
import { durationRange } from '../lib/format.ts'
import { CopyButton } from './Copy.tsx'

interface Props {
  analysis: Analysis | null
  current: number | null
  onJump: (statement: number) => void
}

const SEVERITY = { high: 'High risk', medium: 'Medium risk', low: 'Low risk' }

export function Findings({ analysis, current, onJump }: Props) {
  if (!analysis) return null
  if (!analysis.statements.length) {
    return (
      <div className="empty">
        <strong>No migration yet</strong>
        Paste SQL into the editor, or pick an example from the menu.
      </div>
    )
  }
  return (
    <>
      {analysis.errors.map((e) => (
        <p className="notice notice-error" key={e} role="alert" style={{ marginBottom: 12 }}>
          {e}
        </p>
      ))}
      {analysis.findings.length === 0 ? (
        <div className="empty">
          <strong>No findings</strong>
          Nothing here blocks reads or writes for longer than it takes to change the catalog.
        </div>
      ) : (
        <ol className="findings">
          {analysis.findings.map((f, i) => {
            const s = analysis.statements[f.statement]
            return (
              <li key={`${f.rule}-${f.statement}-${i}`} className={`finding${current === f.statement ? ' is-current' : ''}`}>
                <div className="finding-head">
                  <span className={`severity severity-${f.severity}`}>{SEVERITY[f.severity]}</span>
                  {s?.estimate && <span className="status">{durationRange(s.estimate)}</span>}
                  <button type="button" className="link finding-at" onClick={() => onJump(f.statement)}>
                    Statement {f.statement + 1}
                  </button>
                </div>
                <h4>{f.title}</h4>
                <p>{f.detail}</p>
                {f.note && <p className="finding-note">{f.note}</p>}
                {f.fix && (
                  <div className="fix">
                    <p className="fix-label">Safer</p>
                    <pre>{f.fix}</pre>
                    <CopyButton text={f.fix} />
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </>
  )
}
