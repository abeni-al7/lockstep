import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import postgres from 'postgres'
import { DEFAULT_LIMITS, rehearse, schemaName } from '../src/rehearse.ts'

let sql: postgres.Sql

beforeAll(() => {
  sql = postgres(inject('sandboxUrl'), { max: 2, onnotice: () => {} })
})

afterAll(async () => {
  await sql?.end()
})

const SETUP = 'create table t (id int primary key, v int); insert into t select g, g from generate_series(1, 100) g;'

describe('rehearse', () => {
  it('rolls the migration back and drops its schema', async () => {
    const schema = schemaName()
    const r = await rehearse(sql, { setup: SETUP, migration: 'alter table t add column x int; drop table t;' }, DEFAULT_LIMITS, schema)
    expect(r.migration.map((s) => s.status)).toEqual(['ok', 'ok'])
    const left = await sql`select count(*)::int as n from pg_namespace where nspname = ${schema}`
    expect(left[0]!.n).toBe(0)
  })

  it('reports a failing statement and does not run the rest', async () => {
    const r = await rehearse(sql, { setup: SETUP, migration: 'alter table t add column x int not null; alter table t add column y int;' })
    expect(r.migration[0]).toMatchObject({ status: 'error' })
    expect(r.migration[0]!.message).toMatch(/contains null values/)
    expect(r.migration[1]!.status).toBe('not-run')
  })

  it('stops a statement that runs too long', async () => {
    const r = await rehearse(sql, { setup: SETUP, migration: 'insert into t select g, g from generate_series(1000, 300000000) g;' }, { statementTimeoutMs: 300, lockTimeoutMs: 200, budgetMs: 5000 })
    expect(r.migration[0]!.message).toMatch(/time limit/)
  })

  it('skips setup errors cleanly', async () => {
    const r = await rehearse(sql, { setup: 'create table t (id int); create table t (id int);', migration: 'alter table t add column x int;' })
    expect(r.setup[1]!.status).toBe('error')
    expect(r.migration[0]!.status).toBe('not-run')
  })

  it('cannot see or change anything outside its schema', async () => {
    const r = await rehearse(sql, { setup: '', migration: 'create table pg_class_copy (id int); create index on pg_class_copy (id);' })
    expect(r.migration.every((s) => s.status === 'ok')).toBe(true)
    // The role cannot create objects in public.
    await expect(sql.unsafe('create table public.x (id int)')).rejects.toThrow(/permission denied/)
  })

  it('keeps rehearsals apart when they run at the same time', async () => {
    const [a, b] = await Promise.all([
      rehearse(sql, { setup: SETUP, migration: 'alter table t add column a int;' }),
      rehearse(sql, { setup: SETUP, migration: 'alter table t add column b int;' }),
    ])
    expect(a.migration[0]!.status).toBe('ok')
    expect(b.migration[0]!.status).toBe('ok')
  })
})
