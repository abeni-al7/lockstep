import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import postgres from 'postgres'
import { analyze, parseCatalog, rank, type LockMode } from '@lockstep/core'
import { rehearse } from '../src/rehearse.ts'

/**
 * The lock model checked against a real Postgres. Every case runs once
 * through the static analyser and once for real, and the strongest lock
 * per table and the set of rewritten tables must match.
 */

const BASE = `
create table users (id int primary key, email text, name varchar(100), age int);
create table orders (id int primary key, user_id int, total int, note varchar(200), created_at timestamptz default now());
insert into users select g, 'u' || g || '@example.com', 'user ' || g, g % 90 from generate_series(1, 2000) g;
insert into orders select g, 1 + g % 2000, g % 500, 'n', now() from generate_series(1, 4000) g;
create index orders_user_id_idx on orders (user_id);
create trigger orders_touch before update on orders for each row execute function lockstep_noop();
create materialized view order_totals as select user_id, sum(total) as total from orders group by user_id;
create unique index order_totals_user on order_totals (user_id);
create table events (id int, at date not null) partition by range (at);
create table events_2025 partition of events for values from ('2025-01-01') to ('2026-01-01');
create table events_2026 (id int, at date not null);
`

const CATALOG = parseCatalog(
  JSON.stringify({
    tables: [
      { name: 'r.users', rows: 2000, bytes: 1e9 },
      { name: 'r.orders', rows: 4000, bytes: 1e9 },
    ],
    columns: [
      { table: 'r.users', name: 'age', type: 'integer' },
      { table: 'r.users', name: 'name', type: 'character varying(100)' },
      { table: 'r.orders', name: 'note', type: 'character varying(200)' },
      { table: 'r.orders', name: 'total', type: 'integer' },
    ],
    indexes: [{ name: 'r.orders_user_id_idx', table: 'r.orders' }],
  }),
)

const CASES: [string, string, string?][] = [
  ['index', 'create index on orders (created_at)'],
  ['unique index', 'create unique index on users (email)'],
  ['foreign key', 'alter table orders add constraint fk foreign key (user_id) references users (id)'],
  ['foreign key not valid', 'alter table orders add constraint fk foreign key (user_id) references users (id) not valid'],
  ['validate', 'alter table orders validate constraint fk', 'alter table orders add constraint fk foreign key (user_id) references users (id) not valid;'],
  ['constant default', "alter table users add column status text not null default 'active'"],
  ['now() default', 'alter table users add column seen timestamptz default now()'],
  ['volatile default', 'alter table users add column token uuid default gen_random_uuid()'],
  ['random default', 'alter table users add column r float8 default random()'],
  ['bigserial', 'alter table users add column seq bigserial'],
  ['identity', 'alter table users add column ident bigint generated always as identity'],
  ['stored generated', 'alter table users add column age2 int generated always as (age * 2) stored'],
  ['varchar longer', 'alter table orders alter column note type varchar(500)'],
  ['varchar to text', 'alter table orders alter column note type text'],
  ['varchar shorter', 'alter table orders alter column note type varchar(50)'],
  ['int to bigint', 'alter table users alter column age type bigint'],
  ['set not null', 'alter table users alter column email set not null'],
  ['drop not null', 'alter table users alter column email drop not null', 'alter table users alter column email set not null;'],
  ['set default', "alter table users alter column name set default 'x'"],
  ['add check', 'alter table users add constraint age_ok check (age >= 0)'],
  ['add check not valid', 'alter table users add constraint age_ok check (age >= 0) not valid'],
  ['add unique', 'alter table users add constraint users_email_key unique (email)'],
  ['drop column', 'alter table users drop column age'],
  ['rename column', 'alter table users rename column name to full_name'],
  ['rename table', 'alter table users rename to people'],
  ['statistics', 'alter table users alter column age set statistics 500'],
  ['fillfactor', 'alter table users set (fillfactor = 70)'],
  ['set storage', 'alter table users alter column email set storage external'],
  ['create trigger', 'create trigger t before insert on users for each row execute function lockstep_noop()'],
  ['disable trigger', 'alter table orders disable trigger orders_touch'],
  ['drop trigger', 'drop trigger orders_touch on orders'],
  ['drop index', 'drop index orders_user_id_idx'],
  ['drop constraint', 'alter table users drop constraint users_pkey'],
  ['truncate', 'truncate orders'],
  ['update all', 'update orders set total = 1'],
  ['delete some', 'delete from orders where id < 10'],
  ['comment', "comment on table users is 'people'"],
  ['set unlogged', 'alter table orders set unlogged'],
  ['cluster', 'cluster orders using orders_pkey'],
  ['reindex', 'reindex table orders'],
  ['lock share', 'lock table orders in share mode'],
  ['create table with fk', 'create table notes (id int, user_id int references users (id))'],
  ['refresh', 'refresh materialized view order_totals'],
  ['refresh concurrently', 'refresh materialized view concurrently order_totals'],
  ['attach partition', "alter table events attach partition events_2026 for values from ('2026-01-01') to ('2027-01-01')"],
  ['detach partition', 'alter table events detach partition events_2025'],
  ['create partition', "create table events_2027 partition of events for values from ('2027-01-01') to ('2028-01-01')"],
]

const short = (t: string) => t.slice(t.lastIndexOf('.') + 1)

function strongestPerTable(locks: { table: string; mode: LockMode }[]) {
  const m = new Map<string, LockMode>()
  for (const l of locks) {
    const t = short(l.table)
    const cur = m.get(t)
    if (!cur || rank(l.mode) > rank(cur)) m.set(t, l.mode)
  }
  return m
}

let sql: postgres.Sql

beforeAll(() => {
  sql = postgres(inject('sandboxUrl'), { max: 2, onnotice: () => {} })
})

afterAll(async () => {
  await sql?.end()
})

describe('the lock model agrees with Postgres', () => {
  for (const [name, migration, extra] of CASES) {
    it(name, async () => {
      const r = await rehearse(sql, { setup: BASE + (extra ?? ''), migration: migration + ';' })
      expect(r.setup.filter((s) => s.status === 'error')).toEqual([])
      const step = r.migration[0]!
      expect(step.status, step.message).toBe('ok')

      const a = await analyze(migration + ';', { catalog: CATALOG, transaction: 'single' })
      const effect = a.statements[0]!.effect
      // Tables this statement creates are new: their locks do not matter.
      const created = new Set(effect.creates.map(short))
      const predicted = strongestPerTable(effect.locks)
      const observed = strongestPerTable(step.locks)
      for (const t of created) observed.delete(t)

      // Every predicted lock is what Postgres took on that table.
      for (const [t, mode] of predicted) expect({ table: t, mode: observed.get(t) }).toEqual({ table: t, mode })
      // Postgres took nothing stronger than ROW SHARE that the model missed.
      for (const [t, mode] of observed) {
        if (!predicted.has(t)) expect({ table: t, mode, missed: rank(mode) > rank('ROW SHARE') }).toEqual({ table: t, mode, missed: false })
      }
      // TRUNCATE gives the table new, empty storage: nothing is copied.
      if (name === 'truncate') return
      const predictedRewrites = effect.work.filter((w) => w.kind === 'rewrite').map((w) => short(w.table)).sort()
      expect(step.rewritten.filter((t) => !created.has(t)).sort()).toEqual(predictedRewrites)
    })
  }
})
