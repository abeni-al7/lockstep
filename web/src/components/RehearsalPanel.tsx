import type { Analysis } from '@lockstep/core'
import { Play, Square } from 'lucide-react'
import type { Rehearsal } from '../lib/api.ts'
import { MODE_SHORT } from '../lib/format.ts'
import type { StepCheck } from '../lib/model.ts'

export type RunState = { kind: 'idle' } | { kind: 'running'; started: number } | { kind: 'done'; result: Rehearsal } | { kind: 'error'; message: string; phase?: string; statement?: number }

interface Props {
  analysis: Analysis | null
  setup: string
  onSetup: (s: string) => void
  run: RunState
  checks: StepCheck[] | null
  /** The editor changed after this rehearsal ran. */
  changed: boolean
  onRun: () => void
  onCancel: () => void
  onJump: (i: number) => void
  available: boolean
}

export function RehearsalPanel({ analysis, setup, onSetup, run, checks, changed, onRun, onCancel, onJump, available }: Props) {
  const busy = run.kind === 'running'
  const result = run.kind === 'done' ? run.result : null
  const agree = checks ? checks.filter((c) => c.checks.every((x) => x.match) && c.rewriteMatch).length : 0

  return (
    <>
      <p className="panel-intro">
        Runs the migration one statement at a time against a throwaway copy of the setup below, on a real Postgres, then rolls everything back. After each
        statement it reads <code>pg_locks</code> and the table's file number, so you can see the locks and rewrites that actually happened.
      </p>

      <details className="disclosure" open={!result}>
        <summary>Setup: the tables before the migration</summary>
        <div className="field">
          <label htmlFor="setup" className="sr-only">
            Setup SQL
          </label>
          <textarea id="setup" className="textarea" value={setup} onChange={(e) => onSetup(e.target.value)} rows={9} spellCheck={false} />
          <p className="field-hint">CREATE TABLE, CREATE INDEX and INSERT ... SELECT generate_series work here. Up to 80 statements, 20 seconds in total.</p>
        </div>
      </details>

      <div className="actions" style={{ margin: '4px 0 16px' }}>
        {busy ? (
          <button type="button" className="button" onClick={onCancel}>
            <Square size={13} aria-hidden /> Stop waiting
          </button>
        ) : (
          <button type="button" className="button button-primary" onClick={onRun} disabled={!available || !analysis?.statements.length}>
            <Play size={13} aria-hidden /> Rehearse
          </button>
        )}
        <p className="status" role="status" aria-live="polite">
          {busy
            ? 'Running in the sandbox. The first run after a quiet spell can take a minute while the server wakes.'
            : result && changed
              ? 'The migration changed after this rehearsal. Rehearse again to compare.'
              : result
              ? `Postgres ${result.postgres}. The migration took ${Math.round(result.ms)} ms. ${checks?.length ?? 0} statements compared, ${agree} matched the prediction.`
              : !available
                ? 'Rehearsal needs the Lockstep server. Run it locally with SANDBOX_DATABASE_URL set.'
                : ''}
        </p>
      </div>

      {run.kind === 'error' && (
        <p className="notice notice-error" role="alert" style={{ marginBottom: 16 }}>
          {run.phase === 'setup' ? 'Setup: ' : run.statement !== undefined ? `Statement ${run.statement + 1}: ` : ''}
          {run.message}
        </p>
      )}

      {result && analysis && !changed && (
        <>
          {result.setup.some((s) => s.status === 'error') && (
            <p className="notice notice-error" role="alert" style={{ marginBottom: 16 }}>
              Setup failed: {result.setup.find((s) => s.status === 'error')?.message}
            </p>
          )}
          <div className="table-scroll">
          <table className="steps">
            <caption className="sr-only">Predicted and observed locks per statement</caption>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Predicted</th>
                <th scope="col">Observed</th>
                <th scope="col" className="num">
                  Time
                </th>
              </tr>
            </thead>
            <tbody>
              {result.migration.map((step) => {
                const check = checks?.find((c) => c.index === step.index)
                return (
                  <tr key={step.index}>
                    <td>
                      <button type="button" className="link" onClick={() => onJump(step.index)} aria-label={`Statement ${step.index + 1}`}>
                        {step.index + 1}
                      </button>
                    </td>
                    {step.status === 'ok' && check ? (
                      <>
                        <td>
                          {check.checks.map((c) => (
                            <span className="lockline" key={c.table}>
                              <code>{c.table}</code> {c.predicted ? MODE_SHORT[c.predicted] : 'no lock'}
                              {c.held && <span className="status">, held from earlier</span>}
                            </span>
                          ))}
                          {check.predictedRewrite.length > 0 && <span className="lockline">rewrites {check.predictedRewrite.join(', ')}</span>}
                          {!check.checks.length && !check.predictedRewrite.length && <span className="status">No table locks</span>}
                        </td>
                        <td>
                          {check.checks.map((c) => (
                            <span className="lockline" key={c.table}>
                              <code>{c.table}</code> {c.observed ? MODE_SHORT[c.observed] : c.held ? 'nothing new' : 'no lock'}{' '}
                              <span className={c.match ? 'verdict-ok' : 'verdict-miss'}>{c.held && c.match ? 'covered by the held lock' : c.match ? 'matches' : 'differs'}</span>
                            </span>
                          ))}
                          {check.observedRewrite.length > 0 && <span className="lockline">rewrote {check.observedRewrite.join(', ')}</span>}
                          {!check.rewriteMatch && <span className="lockline verdict-miss">rewrite differs</span>}
                        </td>
                      </>
                    ) : (
                      <td colSpan={2}>
                        <span className={step.status === 'error' ? 'step-error' : 'status'}>
                          {step.status === 'skipped'
                            ? `Not rehearsed. ${step.message ?? ''}`
                            : step.status === 'not-run'
                              ? `Not run. ${step.message ?? ''}`
                              : step.status === 'error'
                                ? `Failed: ${step.message ?? 'Postgres gave no reason.'}`
                                : 'Ran, with nothing to compare.'}
                        </span>
                      </td>
                    )}
                    <td className="num">{step.ms !== undefined ? `${Math.round(step.ms)} ms` : ''}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          </div>
          <p className="status" style={{ marginTop: 10 }}>
            In the margin, a filled diamond marks a statement where the sandbox took the lock Lockstep predicted; a hollow ink one marks a difference.
          </p>
        </>
      )}
    </>
  )
}
