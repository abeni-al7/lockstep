import { describe, expect, it } from 'vitest'
import { plan, RejectedError } from '../src/guard.ts'

const rejects = (phase: 'setup' | 'migration', sql: string, msg: RegExp) => expect(plan(phase, sql)).rejects.toThrow(msg)

describe('rehearsal guard', () => {
  it('splits a migration into single statements', async () => {
    const p = await plan('migration', 'alter table a add column x int; create index i on a (x);')
    expect(p.map((s) => s.text)).toEqual(['alter table a add column x int', 'create index i on a (x)'])
    expect(p.every((s) => s.run)).toBe(true)
  })

  it('refuses statements outside the allow-list', async () => {
    await rejects('migration', 'copy a from stdin;', /Copy.*not allowed/)
    await rejects('migration', 'grant all on a to public;', /not allowed/)
    await rejects('migration', 'create role x;', /not allowed/)
    await rejects('migration', "do $$ begin perform 1; end $$;", /not allowed/)
    await rejects('migration', 'select pg_sleep(10);', /not allowed/)
    await rejects('setup', 'drop table a;', /not allowed in a rehearsal setup/)
    await rejects('migration', 'create function f() returns int language sql as $$ select 1 $$;', /not allowed/)
    await rejects('migration', 'create extension dblink;', /not allowed/)
  })

  it('refuses schema-qualified names', async () => {
    await rejects('migration', 'alter table public.users add column x int;', /schema "public"/)
    await rejects('setup', 'create table pg_catalog.x (id int);', /schema "pg_catalog"/)
    await rejects('migration', 'alter table a add constraint f foreign key (x) references other.b (id);', /schema "other"/)
  })

  it('refuses functions that are not on the list', async () => {
    await rejects('setup', 'insert into a select pg_terminate_backend(pid) from generate_series(1, 2) pid;', /pg_terminate_backend/)
    await rejects('migration', "alter table a add column x text default pg_read_file('/etc/passwd');", /pg_read_file/)
    await rejects('migration', "alter table a add column x text default set_config('role', 'postgres', false);", /set_config/)
    await rejects('setup', 'create trigger t before insert on a for each row execute function evil();', /evil/)
  })

  it('allows the functions migrations and test data use', async () => {
    const p = await plan('setup', "insert into a select g, md5(g::text), now() - make_interval(days => g) from generate_series(1, 100) g;")
    expect(p).toHaveLength(1)
    await expect(plan('migration', 'alter table a add column t uuid default gen_random_uuid();')).resolves.toHaveLength(1)
  })

  it('only lets lock_timeout and statement_timeout be set, and does not run them', async () => {
    const p = await plan('migration', "set lock_timeout = '2s';")
    expect(p[0]).toMatchObject({ run: false })
    await rejects('migration', 'set role postgres;', /sets role/)
    await rejects('migration', "set session authorization 'postgres';", /not allowed|sets/)
    await rejects('migration', "set search_path = public;", /sets search_path/)
  })

  it('skips what cannot run in a transaction instead of running it', async () => {
    const p = await plan('migration', 'begin; create index concurrently i on a (x); vacuum full a; drop index concurrently i; refresh materialized view concurrently m; commit;')
    expect(p.map((s) => s.run)).toEqual([false, false, false, false, true, false])
  })

  it('reports where a rejected statement is', async () => {
    const e = await plan('migration', 'alter table a add column x int;\ncopy a to stdout;').catch((x) => x)
    expect(e).toBeInstanceOf(RejectedError)
    expect(e.statement).toBe(1)
  })

  it('limits the number of statements', async () => {
    await rejects('migration', 'alter table a add column x int;'.repeat(81), /up to 80/)
  })

  it('reports syntax errors as rejections', async () => {
    await rejects('migration', 'altr table a;', /syntax error/i)
  })
})
