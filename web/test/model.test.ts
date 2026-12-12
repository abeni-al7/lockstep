import { describe, expect, it } from 'vitest'
import { analyze } from '@lockstep/core'
import { compare, headline, laneSummary, lineSpan, runs, statementAt } from '../src/lib/model.ts'
import { sqlBlock, chunkText } from '../src/lib/gemini.ts'
import { decodeShare, encodeShare } from '../src/lib/share.ts'
import type { Rehearsal } from '../src/lib/api.ts'

const SQL = `-- add a column
ALTER TABLE users ADD COLUMN status text;

CREATE INDEX orders_created_idx ON orders (created_at);

ALTER TABLE orders ALTER COLUMN note TYPE varchar(500);
`

describe('model', () => {
  it('maps editor lines to statements, skipping leading comments', async () => {
    const a = await analyze(SQL)
    expect(lineSpan(a.statements[0]!)).toEqual({ first: 2, last: 2 })
    expect(statementAt(a, 1)).toBeNull()
    expect(statementAt(a, 2)).toBe(0)
    expect(statementAt(a, 4)).toBe(1)
    expect(statementAt(a, 5)).toBe(1)
    expect(statementAt(a, 6)).toBe(2)
  })

  it('joins back-to-back segments with the same impact into one run', async () => {
    const a = await analyze(SQL, { transaction: 'single' })
    const orders = a.lanes.find((l) => l.table.endsWith('orders'))!
    const rs = runs(orders)
    expect(rs.map((r) => [r.impact, r.from, r.to])).toEqual([
      ['writes', 1, 1],
      ['reads', 2, 2],
    ])
    expect(rs[0]!.continues).toBe(true)
    expect(laneSummary(a, orders)).toBe('Briefly offline for statement 3, read-only for statement 2')
    // users is locked by a catalog-only ADD COLUMN, but the transaction keeps
    // it locked while the index builds and orders is rewritten.
    expect(headline(a).sentence).toBe('Takes 1 table offline while work runs and makes 1 read-only')
  })

  it('calls a lock with no work behind it brief', async () => {
    const a = await analyze("SET lock_timeout = '3s';\nALTER TABLE users ADD COLUMN status text NOT NULL DEFAULT 'active';", { transaction: 'none' })
    expect(headline(a).sentence).toBe('Blocks 1 table only for catalog updates')
    expect(laneSummary(a, a.lanes[0]!)).toBe('Briefly offline for statement 2')
  })

  it('agrees when the sandbox took the predicted lock', async () => {
    const a = await analyze(SQL, { transaction: 'single' })
    const r: Rehearsal = {
      postgres: '17.6',
      ms: 40,
      setup: [],
      migration: [
        { index: 0, status: 'ok', label: 'AlterTable', locks: [{ table: 'users', mode: 'ACCESS EXCLUSIVE' }], rewritten: [] },
        { index: 1, status: 'ok', label: 'Index', locks: [{ table: 'orders', mode: 'SHARE' }], rewritten: [] },
        { index: 2, status: 'ok', label: 'AlterTable', locks: [{ table: 'orders', mode: 'ACCESS EXCLUSIVE' }], rewritten: [] },
      ],
    }
    const checks = compare(a, r)
    expect(checks[0]!.checks).toEqual([{ table: 'users', predicted: 'ACCESS EXCLUSIVE', observed: 'ACCESS EXCLUSIVE', match: true }])
    expect(checks[1]!.checks[0]!.match).toBe(true)
    // Without a catalog Lockstep does not claim the type change rewrites.
    expect(checks[2]!.predictedRewrite).toEqual([])
    expect(checks[2]!.rewriteMatch).toBe(true)
    expect(compare(a, { ...r, migration: [{ ...r.migration[2]!, rewritten: ['orders'] }] })[0]!.rewriteMatch).toBe(false)
  })

  it('flags a lock the prediction missed', async () => {
    const a = await analyze('ALTER TABLE users ADD COLUMN x int;')
    const r: Rehearsal = {
      postgres: '17.6',
      ms: 5,
      setup: [],
      migration: [{ index: 0, status: 'ok', label: 'AlterTable', locks: [{ table: 'users', mode: 'ACCESS EXCLUSIVE' }, { table: 'audit', mode: 'ROW EXCLUSIVE' }], rewritten: [] }],
    }
    const audit = compare(a, r)[0]!.checks.find((c) => c.table === 'audit')!
    expect(audit).toEqual({ table: 'audit', predicted: undefined, observed: 'ROW EXCLUSIVE', match: false })
  })
})

it('does not expect a lock the transaction already holds to show up again', async () => {
  const a = await analyze('ALTER TABLE users ADD COLUMN a int;\nALTER TABLE users ADD COLUMN b uuid DEFAULT gen_random_uuid();', { transaction: 'single' })
  const r: Rehearsal = {
    postgres: '17.6',
    ms: 5,
    setup: [],
    migration: [
      { index: 0, status: 'ok', label: 'AlterTable', locks: [{ table: 'users', mode: 'ACCESS EXCLUSIVE' }], rewritten: [] },
      { index: 1, status: 'ok', label: 'AlterTable', locks: [{ table: 'users', mode: 'SHARE' }], rewritten: ['users'] },
    ],
  }
  const second = compare(a, r)[1]!.checks[0]!
  expect(second).toMatchObject({ predicted: 'ACCESS EXCLUSIVE', observed: 'SHARE', held: true, match: true })
})

describe('gemini helpers', () => {
  it('extracts the first sql block', () => {
    expect(sqlBlock('Here:\n```sql\nSELECT 1;\n```\nDone')).toBe('SELECT 1;\n')
    expect(sqlBlock('no code')).toBeNull()
  })

  it('drops thought parts and bad JSON', () => {
    expect(chunkText(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'a', thought: true }, { text: 'b' }] } }] }))).toBe('b')
    expect(chunkText('{nope')).toBe('')
  })
})

describe('share links', () => {
  it('round-trips SQL through the hash', async () => {
    const sql = "ALTER TABLE users ADD COLUMN note text DEFAULT 'é';\n".repeat(20)
    const hash = await encodeShare(sql)
    expect(hash.length).toBeLessThan(sql.length)
    expect(await decodeShare(hash)).toBe(sql)
  })

  it('ignores anything that is not a share', async () => {
    expect(await decodeShare('#other')).toBeNull()
    expect(await decodeShare('#sql=!!!')).toBeNull()
  })
})

describe('cue sheet', () => {
  it('merges repeated held-lock findings into one entry per table', async () => {
    const { cueSheet } = await import('../src/lib/model.ts')
    const sql = `ALTER TABLE users ADD COLUMN a int;
CREATE INDEX i1 ON orders (a);
CREATE INDEX i2 ON orders (b);
UPDATE orders SET a = 1;`
    const a = await analyze(sql, { transaction: 'single' })
    const held = a.findings.filter((f) => f.rule === 'lock-held-during-work' && f.table?.endsWith('users'))
    expect(held.length).toBeGreaterThan(1)
    const entries = cueSheet(a).filter((e) => e.key.startsWith('held:') && e.key.endsWith('users'))
    expect(entries).toHaveLength(1)
    expect(entries[0]!.statements).toEqual(held.map((f) => f.statement))
    expect(entries[0]!.title).toMatch(/^users stays locked while statements 2, 3 and 4 do slow work$/)
  })
})
