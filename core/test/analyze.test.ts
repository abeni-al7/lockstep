import { describe, expect, it } from 'vitest'
import { analyze, impact, parseCatalog, typeChange, parseTypeText, SqlSyntaxError } from '../src/index.ts'

const rules = async (sql: string, opts = {}) => (await analyze(sql, opts)).findings.map((f) => f.rule)

describe('lock model', () => {
  it('maps modes to the traffic they stop', () => {
    expect(impact('ACCESS EXCLUSIVE')).toBe('reads')
    expect(impact('SHARE')).toBe('writes')
    expect(impact('SHARE ROW EXCLUSIVE')).toBe('writes')
    expect(impact('EXCLUSIVE')).toBe('writes')
    expect(impact('SHARE UPDATE EXCLUSIVE')).toBe('ddl')
    expect(impact('ROW EXCLUSIVE')).toBe('none')
  })
})

describe('single statements', () => {
  it('flags a blocking index build and suggests CONCURRENTLY', async () => {
    const a = await analyze('CREATE INDEX i ON orders (created_at);')
    const f = a.findings.find((x) => x.rule === 'index-blocks-writes')!
    expect(a.statements[0]!.effect.locks).toEqual([{ table: 'orders', mode: 'SHARE' }])
    expect(f.fix).toContain('CREATE INDEX CONCURRENTLY i ON orders')
  })

  it('accepts CONCURRENTLY outside a transaction and rejects it inside one', async () => {
    expect(await rules('CREATE INDEX CONCURRENTLY i ON orders (x);')).toEqual([])
    const a = await analyze('BEGIN; CREATE INDEX CONCURRENTLY i ON orders (x); COMMIT;')
    expect(a.findings.map((f) => f.rule)).toContain('concurrently-in-transaction')
    expect(a.errors).toHaveLength(1)
  })

  it('locks both tables for a foreign key and only flags the validating form', async () => {
    const a = await analyze('ALTER TABLE orders ADD CONSTRAINT fk FOREIGN KEY (user_id) REFERENCES users (id);')
    expect(a.statements[0]!.effect.locks.map((l) => [l.table, l.mode])).toEqual([
      ['orders', 'SHARE ROW EXCLUSIVE'],
      ['users', 'SHARE ROW EXCLUSIVE'],
    ])
    const fk = a.findings.find((f) => f.rule === 'fk-validation')!
    expect(fk.fix).toContain('NOT VALID;')
    expect(fk.fix).toContain('VALIDATE CONSTRAINT fk')
    expect(await rules('ALTER TABLE orders ADD CONSTRAINT fk FOREIGN KEY (user_id) REFERENCES users (id) NOT VALID;')).not.toContain('fk-validation')
  })

  it('treats a constant default as instant and a volatile one as a rewrite', async () => {
    expect(await rules("SET lock_timeout = '2s'; ALTER TABLE u ADD COLUMN s text NOT NULL DEFAULT 'x';")).toEqual([])
    expect(await rules("SET lock_timeout = '2s'; ALTER TABLE u ADD COLUMN c timestamptz DEFAULT now();")).toEqual([])
    expect(await rules('ALTER TABLE u ADD COLUMN t uuid DEFAULT gen_random_uuid();')).toContain('volatile-default')
    expect(await rules('ALTER TABLE u ADD COLUMN id2 bigserial;')).toContain('volatile-default')
    expect(await rules('ALTER TABLE u ADD COLUMN x int DEFAULT my_func();')).toContain('unknown-default')
  })

  it('warns that NOT NULL without a default fails on a table with rows', async () => {
    expect(await rules('ALTER TABLE u ADD COLUMN x int NOT NULL;')).toContain('not-null-without-default')
  })

  it('offers the right NOT NULL pattern for the target version', async () => {
    const v17 = (await analyze('ALTER TABLE u ALTER COLUMN email SET NOT NULL;', { version: 17 })).findings.find((f) => f.rule === 'not-null-scan')!
    expect(v17.fix).toContain('CHECK (email IS NOT NULL) NOT VALID')
    const v18 = (await analyze('ALTER TABLE u ALTER COLUMN email SET NOT NULL;', { version: 18 })).findings.find((f) => f.rule === 'not-null-scan')!
    expect(v18.fix).toContain('NOT NULL email NOT VALID')
  })

  it('suggests building a unique index concurrently and attaching it', async () => {
    const f = (await analyze('ALTER TABLE u ADD CONSTRAINT u_email_key UNIQUE (email);')).findings.find((x) => x.rule === 'unique-builds-index')!
    expect(f.fix).toContain('CREATE UNIQUE INDEX CONCURRENTLY u_email_key ON u (email)')
    expect(f.fix).toContain('UNIQUE USING INDEX u_email_key')
  })

  it('flags renames, drops, truncate and full-table updates', async () => {
    const r = await rules('ALTER TABLE u RENAME COLUMN a TO b; ALTER TABLE u DROP COLUMN c; DROP TABLE old; TRUNCATE logs; UPDATE u SET x = 1; DELETE FROM s WHERE id < 10;', { transaction: 'none' })
    expect(r).toEqual(expect.arrayContaining(['rename', 'drop-column', 'drop-table', 'truncate', 'unbatched-update']))
    expect(r.filter((x) => x === 'unbatched-update')).toHaveLength(1)
  })

  it('uses SHARE UPDATE EXCLUSIVE for validation and statistics', async () => {
    const a = await analyze('ALTER TABLE u VALIDATE CONSTRAINT c; ALTER TABLE u ALTER COLUMN x SET STATISTICS 500;')
    expect(a.statements.flatMap((s) => s.effect.locks.map((l) => l.mode))).toEqual(['SHARE UPDATE EXCLUSIVE', 'SHARE UPDATE EXCLUSIVE'])
  })
})

describe('the migration as a whole', () => {
  it('holds locks until the transaction ends', async () => {
    const a = await analyze("ALTER TABLE users ADD COLUMN s text DEFAULT 'a'; UPDATE orders SET x = 1; SELECT 1;")
    const users = a.lanes.find((l) => l.table === 'users')!
    expect(users.segments).toEqual([{ from: 0, to: 2, mode: 'ACCESS EXCLUSIVE', impact: 'reads', takenAt: [0] }])
    expect(a.findings.map((f) => f.rule)).toContain('lock-held-during-work')
  })

  it('releases each lock at its statement when nothing wraps the file', async () => {
    const a = await analyze("ALTER TABLE users ADD COLUMN s text DEFAULT 'a'; UPDATE orders SET x = 1;", { transaction: 'none' })
    expect(a.lanes.find((l) => l.table === 'users')!.segments).toHaveLength(1)
    expect(a.lanes.find((l) => l.table === 'users')!.segments[0]!.to).toBe(0)
    expect(a.findings.map((f) => f.rule)).not.toContain('lock-held-during-work')
  })

  it('follows explicit transaction blocks', async () => {
    const a = await analyze('BEGIN; ALTER TABLE a DROP COLUMN x; COMMIT; CREATE INDEX CONCURRENTLY i ON b (y);')
    expect(a.transactionMode).toBe('explicit')
    expect(a.statements.map((s) => s.txn)).toEqual([0, 0, 0, null])
    expect(a.errors).toEqual([])
  })

  it('does not wrap a file that has to run outside a transaction', async () => {
    const a = await analyze('CREATE INDEX CONCURRENTLY i ON b (y); ALTER TABLE b DROP COLUMN z;')
    expect(a.transactionMode).toBe('none')
    expect(a.errors).toEqual([])
  })

  it('ignores locks on tables this migration created', async () => {
    const r = await rules('CREATE TABLE t (id int); CREATE INDEX i ON t (id); ALTER TABLE t ALTER COLUMN id SET NOT NULL;')
    expect(r).toEqual([])
  })

  it('asks for lock_timeout once, and not after it is set', async () => {
    expect((await rules('ALTER TABLE a DROP COLUMN x; ALTER TABLE b DROP COLUMN y;')).filter((r) => r === 'no-lock-timeout')).toHaveLength(1)
    expect(await rules("SET lock_timeout = '3s'; ALTER TABLE a DROP COLUMN x;")).not.toContain('no-lock-timeout')
    expect(await rules("SET lock_timeout = 0; ALTER TABLE a DROP COLUMN x;")).toContain('no-lock-timeout')
  })

  it('reports statement lines after comments and blank lines', async () => {
    const a = await analyze('-- add a column\n\nALTER TABLE a ADD COLUMN x int;\n\nDROP TABLE b;')
    expect(a.statements.map((s) => s.line)).toEqual([3, 5])
    expect(a.statements[0]!.text).toBe('ALTER TABLE a ADD COLUMN x int')
  })

  it('handles multi-byte characters before a statement', async () => {
    const a = await analyze("COMMENT ON TABLE a IS 'café ☕'; DROP TABLE b;")
    expect(a.statements[1]!.text).toBe('DROP TABLE b')
  })

  it('reports syntax errors with a line number', async () => {
    await expect(analyze('ALTER TABLE a ADD COLUMN x int;\nALTR TABLE b;')).rejects.toThrow(SqlSyntaxError)
    await expect(analyze('ALTER TABLE a ADD COLUMN x int;\nALTR TABLE b;')).rejects.toThrow(/line 2/)
  })
})

describe('catalog snapshots', () => {
  const catalog = parseCatalog(
    JSON.stringify({
      version: 170004,
      tables: [
        { name: 'public.orders', rows: 48_000_000, bytes: 21e9 },
        { name: 'public.flags', rows: 12, bytes: 16384 },
      ],
      columns: [
        { table: 'public.orders', name: 'note', type: 'character varying(200)' },
        { table: 'public.orders', name: 'total', type: 'integer' },
      ],
      indexes: [{ name: 'public.orders_old_idx', table: 'public.orders' }],
    }),
  )

  it('knows which type changes skip the rewrite', async () => {
    expect(await rules("SET lock_timeout='1s'; ALTER TABLE orders ALTER COLUMN note TYPE varchar(500);", { catalog })).toEqual([])
    expect(await rules("SET lock_timeout='1s'; ALTER TABLE orders ALTER COLUMN note TYPE text;", { catalog })).toEqual([])
    expect(await rules("SET lock_timeout='1s'; ALTER TABLE orders ALTER COLUMN total TYPE bigint;", { catalog })).toEqual(['type-rewrite'])
    expect(await rules("SET lock_timeout='1s'; ALTER TABLE orders ALTER COLUMN note TYPE varchar(100);", { catalog })).toEqual(['type-rewrite'])
  })

  it('downgrades findings on small tables and estimates big ones', async () => {
    const a = await analyze('CREATE INDEX i ON flags (x); CREATE INDEX j ON orders (y);', { catalog, transaction: 'none' })
    const flags = a.findings.find((f) => f.rule === 'index-blocks-writes' && f.table === 'flags')!
    expect(flags.severity).toBe('low')
    expect(flags.note).toMatch(/small/)
    expect(a.findings.find((f) => f.rule === 'index-blocks-writes' && f.table === 'orders')!.severity).toBe('high')
    const [lo, hi] = a.statements[1]!.estimate!
    expect(lo).toBeGreaterThan(60)
    expect(hi).toBeGreaterThan(lo)
  })

  it("resolves an index to its table", async () => {
    const a = await analyze('DROP INDEX orders_old_idx;', { catalog })
    expect(a.statements[0]!.effect.locks[0]!.table).toBe('public.orders')
  })

  it('rejects text that is not the query output', () => {
    expect(() => parseCatalog('table | rows')).toThrow(/not JSON/)
    expect(() => parseCatalog('{"x": 1}')).toThrow(/tables/)
  })

  it('compares types the way Postgres does', () => {
    const t = (a: string, b: string) => typeChange(parseTypeText(a), parseTypeText(b))
    expect(t('numeric(10,2)', 'numeric(12,2)')).toBe('no-rewrite')
    expect(t('numeric(10,2)', 'numeric(12,3)')).toBe('rewrite')
    expect(t('timestamp without time zone', 'timestamp with time zone')).toBe('depends')
    expect(t('integer', 'integer')).toBe('none')
    expect(t('cidr', 'inet')).toBe('no-rewrite')
  })
})
