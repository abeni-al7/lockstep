import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { parseCatalog, SqlSyntaxError, type Analysis, type Catalog, type TransactionMode } from '@lockstep/core'
import { Link2, Play } from 'lucide-react'
import { run, loadEngine, type Settings } from './lib/engine.ts'
import { EXAMPLES } from './lib/examples.ts'
import { encodeShare, decodeShare, MAX_SHARE } from './lib/share.ts'
import { requestRehearsal, RehearsalError } from './lib/api.ts'
import { compare, cueSheet, lineSpan, statementAt } from './lib/model.ts'
import { Script } from './components/Script.tsx'
import { Order } from './components/Order.tsx'
import { Findings } from './components/Findings.tsx'
import { Sizes } from './components/Sizes.tsx'
import { Plan } from './components/Plan.tsx'
import { RehearsalPanel, type RunState } from './components/RehearsalPanel.tsx'

const DRAFT = 'lockstep.draft'
const SETUP = 'lockstep.setup'
const SETTINGS = 'lockstep.settings'
const CATALOG = 'lockstep.catalog'
const VERSIONS = [18, 17, 16, 15, 14, 13]
const REHEARSAL_ON = import.meta.env.VITE_REHEARSAL !== 'off'

type Tab = 'findings' | 'rehearsal' | 'plan' | 'sizes'

function initialSettings(): Settings {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS) ?? '{}')
    return { version: VERSIONS.includes(s.version) ? s.version : 17, transaction: ['auto', 'single', 'none'].includes(s.transaction) ? s.transaction : 'auto' }
  } catch {
    return { version: 17, transaction: 'auto' }
  }
}

function initialCatalog(): Catalog | null {
  try {
    const text = localStorage.getItem(CATALOG)
    return text ? parseCatalog(text) : null
  } catch {
    return null
  }
}

export function App() {
  const [sql, setSql] = useState(() => localStorage.getItem(DRAFT) ?? EXAMPLES[0]!.sql)
  const [setup, setSetup] = useState(() => localStorage.getItem(SETUP) ?? EXAMPLES[0]!.setup)
  const [settings, setSettings] = useState(initialSettings)
  const [catalog, setCatalog] = useState(initialCatalog)
  const [analysis, setAnalysis] = useState<Analysis | null>(null)
  const [error, setError] = useState<{ message: string; line?: number } | null>(null)
  const [line, setLine] = useState(1)
  const [tab, setTab] = useState<Tab>('findings')
  const [rehearsal, setRehearsal] = useState<RunState>({ kind: 'idle' })
  const [rehearsedSql, setRehearsedSql] = useState<string | null>(null)
  const [previous, setPrevious] = useState<string | null>(null)
  const [exampleId, setExampleId] = useState<string | null>(() => (localStorage.getItem(DRAFT) === null ? EXAMPLES[0]!.id : null))
  const [toast, setToast] = useState('')
  const editor = useRef<HTMLTextAreaElement | null>(null)
  const abort = useRef<AbortController | null>(null)

  // A shared link wins over the saved draft.
  useEffect(() => {
    decodeShare(location.hash).then((shared) => {
      if (shared !== null) setSql(shared)
      if (location.hash) history.replaceState(null, '', location.pathname)
    })
    loadEngine().catch(() => setError({ message: 'The Postgres parser failed to load. Reload the page to try again.' }))
  }, [])

  useEffect(() => {
    localStorage.setItem(DRAFT, sql)
  }, [sql])
  useEffect(() => {
    localStorage.setItem(SETUP, setup)
  }, [setup])
  useEffect(() => {
    localStorage.setItem(SETTINGS, JSON.stringify(settings))
  }, [settings])

  // Analyse as you type. Parsing a few hundred lines takes a few milliseconds,
  // so the delay only exists to skip intermediate keystrokes.
  useEffect(() => {
    let live = true
    const t = setTimeout(() => {
      run(sql, settings, catalog ?? undefined).then(
        (a) => {
          if (!live) return
          setAnalysis(a)
          setError(null)
        },
        (e) => {
          if (!live) return
          setError(e instanceof SqlSyntaxError ? { message: e.message, line: e.line } : { message: 'Lockstep could not analyse this. Check the SQL is a Postgres migration.' })
        },
      )
    }, 120)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [sql, settings, catalog])

  const current = analysis && !error ? statementAt(analysis, line) : null
  const checks = useMemo(
    () => (analysis && rehearsal.kind === 'done' && rehearsedSql === sql ? compare(analysis, rehearsal.result) : null),
    [analysis, rehearsal, rehearsedSql, sql],
  )

  const jump = useCallback(
    (i: number) => {
      const el = editor.current
      const s = analysis?.statements[i]
      if (!el || !s) return
      const first = lineSpan(s).first
      const lines = sql.split('\n')
      const offset = lines.slice(0, first - 1).reduce((n, l) => n + l.length + 1, 0)
      el.focus({ preventScroll: true })
      el.setSelectionRange(offset, offset)
      setLine(first)
      const scroller = el.closest('.script')
      const top = 12 + (first - 1) * 22
      if (scroller && (top < scroller.scrollTop + 60 || top > scroller.scrollTop + scroller.clientHeight - 60)) {
        scroller.scrollTo({ top: Math.max(top - 120, 0), behavior: 'smooth' })
      }
    },
    [analysis, sql],
  )

  const rehearse = async () => {
    setTab('rehearsal')
    abort.current?.abort()
    const ctl = new AbortController()
    abort.current = ctl
    setRehearsal({ kind: 'running', started: Date.now() })
    const snapshot = sql
    try {
      const result = await requestRehearsal(setup, snapshot, ctl.signal)
      setRehearsedSql(snapshot)
      setRehearsal({ kind: 'done', result })
    } catch (e) {
      if ((e as Error).name === 'AbortError') return setRehearsal({ kind: 'idle' })
      const err = e instanceof RehearsalError ? e : new RehearsalError('The rehearsal failed unexpectedly.')
      setRehearsal({ kind: 'error', message: err.message, phase: err.phase, statement: err.statement })
    }
  }

  const share = async () => {
    if (sql.length > MAX_SHARE) return flash('This migration is too long to fit in a link.')
    const url = location.origin + location.pathname + (await encodeShare(sql))
    await navigator.clipboard.writeText(url)
    flash('Link copied. The SQL is inside the link, not stored anywhere.')
  }

  const flash = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2600)
  }

  const pickExample = (id: string) => {
    const ex = EXAMPLES.find((e) => e.id === id)
    if (!ex) return
    setSql(ex.sql)
    setSetup(ex.setup)
    setExampleId(ex.id)
    setPrevious(null)
    setLine(1)
  }

  const sheet = useMemo(() => (analysis && !error ? cueSheet(analysis) : []), [analysis, error])
  const findingCount = sheet.length
  const highCount = sheet.filter((e) => e.severity === 'high').length

  return (
    <div className="app">
      <header className="rail">
        <span className="brand">
          <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden>
            <path d="M10 7h5v2h-3v14h3v2h-5z" fill="var(--cue-red)" />
            <path d="M19 11h3v14h-3z" fill="var(--cue-amber)" />
          </svg>
          Lockstep
        </span>
        <div className="rail-controls">
          <label className="field-inline">
            <span>Example</span>
            <select value={exampleId ?? ''} onChange={(e) => pickExample(e.target.value)} aria-label="Example migration">
              <option value="" disabled>
                Your migration
              </option>
              {EXAMPLES.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field-inline">
            <span>Postgres</span>
            <select value={settings.version} onChange={(e) => setSettings({ ...settings, version: Number(e.target.value) })}>
              {VERSIONS.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="field-inline">
            <span>Runs</span>
            <select value={settings.transaction} onChange={(e) => setSettings({ ...settings, transaction: e.target.value as TransactionMode })}>
              <option value="auto">As written</option>
              <option value="single">In one transaction</option>
              <option value="none">Statement by statement</option>
            </select>
          </label>
          <button type="button" className="button button-quiet" onClick={share}>
            <Link2 size={14} aria-hidden /> Copy link
          </button>
          {REHEARSAL_ON && (
            <button type="button" className="button button-primary" onClick={rehearse} disabled={rehearsal.kind === 'running' || !analysis?.statements.length || !!error}>
              <Play size={13} aria-hidden /> Rehearse
            </button>
          )}
        </div>
      </header>

      <Order
        stale={!!error}
        analysis={analysis}
        error={error?.message ?? null}
        previous={previous}
        onRestore={() => {
          if (previous !== null) setSql(previous)
          setPrevious(null)
        }}
      />

      <main className="workspace">
        <Script
          sql={sql}
          onChange={(v) => {
            setSql(v)
            setExampleId(null)
          }}
          analysis={analysis}
          stale={!!error}
          current={current}
          errorLine={error?.line}
          checks={checks}
          onCursor={setLine}
          editorRef={editor}
        />

        <aside className="side" aria-label="Review">
          <div className="tabs" role="tablist">
            {(
              [
                ['findings', 'Findings'],
                ['rehearsal', 'Rehearsal'],
                ['plan', 'Safer plan'],
                ['sizes', 'Table sizes'],
              ] as const
            ).map(([id, name]) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`tab-${id}`}
                aria-selected={tab === id}
                aria-controls={`panel-${id}`}
                tabIndex={tab === id ? 0 : -1}
                className="tab"
                onClick={() => setTab(id)}
                onKeyDown={(e) => {
                  const ids: Tab[] = ['findings', 'rehearsal', 'plan', 'sizes']
                  const at = ids.indexOf(tab)
                  const next = e.key === 'ArrowRight' ? ids[(at + 1) % ids.length] : e.key === 'ArrowLeft' ? ids[(at + ids.length - 1) % ids.length] : null
                  if (next) {
                    setTab(next)
                    document.getElementById(`tab-${next}`)?.focus()
                  }
                }}
              >
                {name}
                {id === 'findings' && findingCount > 0 && <span className={`tab-count${highCount ? ' tab-count-high' : ''}`}>{findingCount}</span>}
                {id === 'sizes' && catalog && <span className="tab-count">{catalog.tables.size}</span>}
              </button>
            ))}
          </div>
          <div className="panel" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
            {tab === 'findings' && <Findings analysis={analysis} error={error} current={current} onJump={jump} />}
            {tab === 'rehearsal' && (
              <RehearsalPanel
                analysis={analysis}
                setup={setup}
                onSetup={setSetup}
                run={rehearsal}
                checks={checks}
                changed={rehearsal.kind === 'done' && rehearsedSql !== sql}
                onRun={rehearse}
                onCancel={() => abort.current?.abort()}
                onJump={jump}
                available={REHEARSAL_ON}
              />
            )}
            {tab === 'plan' && (
              <Plan
                sql={sql}
                analysis={analysis}
                settings={settings}
                onUse={(planned) => {
                  setPrevious(sql)
                  setSql(planned)
                  setExampleId(null)
                  setLine(1)
                }}
              />
            )}
            {tab === 'sizes' && (
              <Sizes
                catalog={catalog}
                onCatalog={(c, text) => {
                  setCatalog(c)
                  try {
                    if (c && text.length < 2_000_000) localStorage.setItem(CATALOG, text)
                    else localStorage.removeItem(CATALOG)
                  } catch {
                    localStorage.removeItem(CATALOG)
                  }
                }}
              />
            )}
          </div>
        </aside>
      </main>
      {toast && (
        <p className="toast" role="status">
          {toast}
        </p>
      )}
    </div>
  )
}
