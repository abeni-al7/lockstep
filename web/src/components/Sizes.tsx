import { useState } from 'react'
import { CATALOG_QUERY, parseCatalog, type Catalog } from '@lockstep/core'
import { bytes, count } from '../lib/format.ts'
import { CopyButton } from './Copy.tsx'

interface Props {
  catalog: Catalog | null
  onCatalog: (c: Catalog | null, text: string) => void
}

export function Sizes({ catalog, onCatalog }: Props) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')

  const load = () => {
    try {
      onCatalog(parseCatalog(text), text)
      setText('')
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const tables = catalog ? [...catalog.tables.values()].sort((a, b) => b.bytes - a.bytes) : []
  return (
    <>
      <p className="panel-intro">
        Without sizes, every table is treated as large. Run this query against the database the migration targets: it reads only names, sizes and column types,
        never your data. Paste the JSON it prints. It stays in this browser.
      </p>
      {catalog ? (
        <>
          <div className="actions" style={{ marginBottom: 12 }}>
            <p>
              <strong>{catalog.tables.size} tables</strong>
              {catalog.version ? ` from Postgres ${Math.floor(catalog.version / 10000)}` : ''}
            </p>
            <button type="button" className="button" onClick={() => onCatalog(null, '')}>
              Remove sizes
            </button>
          </div>
          <table className="steps">
            <thead>
              <tr>
                <th scope="col">Table</th>
                <th scope="col" className="num">
                  Rows
                </th>
                <th scope="col" className="num">
                  Size
                </th>
              </tr>
            </thead>
            <tbody>
              {tables.slice(0, 40).map((t) => (
                <tr key={t.name}>
                  <td>
                    <code style={{ fontFamily: 'var(--script)' }}>{t.name}</code>
                  </td>
                  <td className="num">{count(t.rows)}</td>
                  <td className="num">{bytes(t.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {tables.length > 40 && <p className="status" style={{ marginTop: 8 }}>And {tables.length - 40} smaller tables.</p>}
        </>
      ) : (
        <>
          <div className="fix" style={{ marginBottom: 16 }}>
            <p className="fix-label">Run with psql -XAtq and copy the output</p>
            <pre style={{ maxHeight: 180 }}>{CATALOG_QUERY}</pre>
            <CopyButton text={CATALOG_QUERY} label="Copy query" />
          </div>
          <div className="field">
            <label htmlFor="catalog">Query output</label>
            <textarea id="catalog" className="textarea" value={text} onChange={(e) => setText(e.target.value)} placeholder='{"version": 170004, "tables": [...]}' />
          </div>
          {error && (
            <p className="notice notice-error" role="alert" style={{ marginBottom: 12 }}>
              {error}
            </p>
          )}
          <button type="button" className="button" disabled={!text.trim()} onClick={load}>
            Use these sizes
          </button>
        </>
      )}
    </>
  )
}
