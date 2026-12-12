import { AlertTriangle } from 'lucide-react'
import type { Analysis } from '@lockstep/core'
import { short } from '../lib/format.ts'
import { headline, laneSummary, severityOf, worstImpact } from '../lib/model.ts'

interface Props {
  stale: boolean
  analysis: Analysis | null
  error: string | null
  previous: string | null
  onRestore: () => void
}

/** The running order: one line saying what the migration does to traffic,
 * then each table and the stretch of statements it is blocked for. */
export function Order({ stale, analysis, error, previous, onRestore }: Props) {
  const h = analysis ? headline(analysis) : null
  const live = analysis?.lanes.filter((l) => !l.fresh && ['reads', 'writes'].includes(worstImpact(l))) ?? []
  const mode = analysis
    ? analysis.transactionMode === 'explicit'
      ? 'Transactions as written'
      : analysis.transactionMode === 'single'
        ? 'Runs as one transaction'
        : 'Each statement commits on its own'
    : ''
  return (
    <section className="order" aria-label="What this migration does to traffic">
      {error ? (
        <p className="order-verdict order-error" role="alert">
          <AlertTriangle size={18} aria-hidden className="order-error-icon" />
          {error}
        </p>
      ) : (
        <h1 className="order-verdict">{h?.sentence ?? 'Loading the Postgres parser'}</h1>
      )}
      {live.length > 0 && (
        <ul className={`order-tables${stale ? ' is-stale' : ''}`} aria-label={stale ? 'From the last version that parsed' : undefined}>
          {live.map((lane) => {
            const worst = worstImpact(lane)
            const quick = severityOf(analysis!, lane) === 'brief'
            return (
              <li className="order-table" key={lane.table}>
                <span className={`key key-${worst}${quick ? ' key-brief' : ''}`} aria-hidden />
                <strong>{short(lane.table)}</strong>
                <span>{laneSummary(analysis!, lane)}</span>
              </li>
            )
          })}
        </ul>
      )}
      <p className="order-note">
        {previous ? (
          <>
            Showing Gemini's plan.{' '}
            <button type="button" className="link" onClick={onRestore}>
              Back to your migration
            </button>
          </>
        ) : (
          analysis && `${mode}, Postgres ${analysis.version}`
        )}
      </p>
    </section>
  )
}
