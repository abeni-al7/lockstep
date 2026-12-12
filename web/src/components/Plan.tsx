import { useMemo, useRef, useState } from 'react'
import type { Analysis } from '@lockstep/core'
import { Sparkles } from 'lucide-react'
import { GeminiError, generate, loadKey, saveKey, sqlBlock } from '../lib/gemini.ts'
import { planPrompt } from '../lib/prompt.ts'
import { run, type Settings } from '../lib/engine.ts'
import { headline } from '../lib/model.ts'
import { CopyButton } from './Copy.tsx'

interface Props {
  sql: string
  analysis: Analysis | null
  settings: Settings
  onUse: (sql: string) => void
}

type State = { kind: 'idle' } | { kind: 'streaming'; text: string } | { kind: 'done'; text: string; check?: Analysis } | { kind: 'error'; message: string }

export function Plan({ sql, analysis, settings, onUse }: Props) {
  const initial = useMemo(loadKey, [])
  const [key, setKey] = useState(initial.key)
  const [remember, setRemember] = useState(initial.remembered)
  const [state, setState] = useState<State>({ kind: 'idle' })
  const abort = useRef<AbortController | null>(null)

  const start = async () => {
    if (!analysis) return
    saveKey(key.trim(), remember)
    abort.current?.abort()
    const ctl = new AbortController()
    abort.current = ctl
    setState({ kind: 'streaming', text: '' })
    try {
      const text = await generate(key.trim(), planPrompt(sql, analysis), (t) => setState({ kind: 'streaming', text: t }), ctl.signal)
      const block = sqlBlock(text)
      let check: Analysis | undefined
      if (block) check = await run(block, settings).catch(() => undefined)
      setState({ kind: 'done', text, check })
    } catch (e) {
      if ((e as Error).name === 'AbortError') return setState({ kind: 'idle' })
      setState({ kind: 'error', message: e instanceof GeminiError ? e.message : 'Something went wrong while reading the answer. Try again.' })
    }
  }

  const text = state.kind === 'streaming' || state.kind === 'done' ? state.text : ''
  const block = state.kind === 'done' ? sqlBlock(state.text) : null
  const prose = text.replace(/```[\s\S]*?(```|$)/g, '').trim()

  return (
    <>
      <p className="panel-intro">
        Gemini rewrites the migration to reach the same schema with shorter locks. Lockstep then checks the rewrite with the same analysis, so you can see
        whether it really is safer. Your key goes from this browser to Google only.
      </p>
      <div className="field">
        <label htmlFor="gemini-key">Gemini API key</label>
        <input id="gemini-key" className="input" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="AIza..." />
        <p className="field-hint">
          Free from{' '}
          <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
            Google AI Studio
          </a>
          .
        </p>
      </div>
      <div className="actions" style={{ marginBottom: 16 }}>
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember on this device
        </label>
        {state.kind === 'streaming' ? (
          <button type="button" className="button" onClick={() => abort.current?.abort()}>
            Stop
          </button>
        ) : (
          <button type="button" className="button button-primary" disabled={!key.trim() || !analysis?.statements.length} onClick={start}>
            <Sparkles size={13} aria-hidden /> Write a safer plan
          </button>
        )}
      </div>

      {state.kind === 'error' && (
        <p className="notice notice-error" role="alert">
          {state.message}
        </p>
      )}

      {text && (
        <div aria-live="polite">
          <div className="prose">
            {prose.split(/\n{2,}/).map((para, i) =>
              /^\s*([-*]|\d+\.)\s/m.test(para) ? (
                <ul key={i}>
                  {para
                    .split('\n')
                    .filter((l) => l.trim())
                    .map((l, j) => (
                      <li key={j}>{l.replace(/^\s*([-*]|\d+\.)\s+/, '').replace(/\*\*/g, '')}</li>
                    ))}
                </ul>
              ) : (
                <p key={i}>{para.replace(/\*\*/g, '')}</p>
              ),
            )}
          </div>
          {state.kind === 'streaming' && !block && <p className="status">Writing...</p>}
        </div>
      )}

      {block && state.kind === 'done' && (
        <>
          <h3>The rewritten migration</h3>
          {state.check ? <Verdict before={analysis} after={state.check} /> : <p className="status">Lockstep could not parse the rewrite. Read it carefully before using it.</p>}
          <div className="fix">
            <pre>{block}</pre>
            <CopyButton text={block} />
          </div>
          <div className="actions" style={{ marginTop: 12 }}>
            <button type="button" className="button" onClick={() => onUse(block)}>
              Open in the editor
            </button>
            <span className="status">Your current migration is kept: switch back from the bar above the editor.</span>
          </div>
        </>
      )}
    </>
  )
}

function Verdict({ before, after }: { before: Analysis | null; after: Analysis }) {
  const a = before ? headline(before) : null
  const b = headline(after)
  const highBefore = before?.findings.filter((f) => f.severity === 'high').length ?? 0
  const highAfter = after.findings.filter((f) => f.severity === 'high').length
  return (
    <p className="notice" style={{ marginBottom: 12 }}>
      Checked by Lockstep: {b.sentence.toLowerCase().replace(/^./, (c) => c.toUpperCase())}, with {highAfter} high-risk {highAfter === 1 ? 'finding' : 'findings'}
      {a ? ` (the original: ${a.sentence.toLowerCase()}, ${highBefore} high-risk)` : ''}.
    </p>
  )
}
