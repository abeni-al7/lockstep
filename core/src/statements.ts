import type { Catalog, TypeRef } from './catalog.ts'
import { canonical, parseTypeText, resolve, typeChange } from './catalog.ts'
import type { LockMode } from './locks.ts'

/** A parse-tree node: an object with one key, the node type. */
export type Node = Record<string, any>

/** What one statement does to the tables it touches, before transactions
 * and the rest of the migration are taken into account. */
export interface Effect {
  /** Short label for the statement, e.g. "ADD FOREIGN KEY". */
  label: string
  locks: Lock[]
  /** Work done while the locks are held, per table. */
  work: Work[]
  /** Tables this statement creates. Later locks on them hurt nobody. */
  creates: string[]
  /** Cannot run inside a transaction block (CONCURRENTLY, VACUUM). */
  outsideTransaction: boolean
  /** A risk found by looking at this statement alone. */
  risks: Risk[]
  /** Sets lock_timeout (to a non-zero value) for what follows. */
  setsLockTimeout?: boolean
  transaction?: 'begin' | 'commit' | 'rollback'
  /** True when Lockstep has no rule for this statement or subcommand. */
  unknown?: boolean
}

export interface Lock {
  table: string
  mode: LockMode
  /** The relation is an index; `table` is its table when the catalog knows it. */
  viaIndex?: string
}

export type WorkKind = 'rewrite' | 'scan' | 'index' | 'rows'

export interface Work {
  table: string
  kind: WorkKind
  detail: string
}

export type Severity = 'high' | 'medium' | 'low'

export interface Risk {
  rule: RuleId
  severity: Severity
  table?: string
  title: string
  detail: string
  fix?: string
  /** Applies only when the table already has rows. */
  dependsOnSize?: boolean
}

export type RuleId =
  | 'index-blocks-writes'
  | 'concurrently-in-transaction'
  | 'drop-index-blocks'
  | 'fk-validation'
  | 'check-validation'
  | 'not-null-scan'
  | 'not-null-without-default'
  | 'type-rewrite'
  | 'type-rewrite-unknown'
  | 'volatile-default'
  | 'unknown-default'
  | 'unique-builds-index'
  | 'rename'
  | 'drop-column'
  | 'drop-table'
  | 'truncate'
  | 'table-rewrite'
  | 'unbatched-update'
  | 'matview-refresh'
  | 'reindex-blocks'
  | 'partition-detach'
  | 'no-lock-timeout'
  | 'lock-held-during-work'
  | 'not-analysed'

const VOLATILE = new Set([
  'random',
  'gen_random_uuid',
  'uuid_generate_v1',
  'uuid_generate_v1mc',
  'uuid_generate_v4',
  'uuidv4',
  'uuidv7',
  'clock_timestamp',
  'timeofday',
  'nextval',
  'txid_current',
  'random_normal',
])

const STABLE_OR_IMMUTABLE = new Set([
  'now',
  'transaction_timestamp',
  'statement_timestamp',
  'current_date',
  'lower',
  'upper',
  'concat',
  'coalesce',
  'jsonb_build_object',
  'json_build_object',
  'array',
  'make_interval',
  'to_jsonb',
])

const SERIAL = new Set(['serial', 'serial4', 'bigserial', 'serial8', 'smallserial', 'serial2'])

export const kind = (n: Node): string => Object.keys(n)[0] ?? ''
const body = (n: Node): Node => n[kind(n)] ?? {}

export function relName(rv: Node | undefined): string {
  if (!rv) return '?'
  return rv.schemaname ? `${rv.schemaname}.${rv.relname}` : rv.relname
}

function listName(items: Node[] | undefined): string {
  return (items ?? []).map((i) => i.String?.sval ?? '').join('.')
}

function typeRef(tn: Node): TypeRef {
  const names: string[] = (tn.names ?? []).map((n: Node) => n.String?.sval ?? '')
  const raw = names.filter((n) => n !== 'pg_catalog').join('.')
  const mods: number[] = (tn.typmods ?? []).map((m: Node) => m.A_Const?.ival?.ival ?? 0)
  return { base: canonical(raw), mods, array: Array.isArray(tn.arrayBounds) && tn.arrayBounds.length > 0 }
}

/** The functions a default expression calls, by plain name. */
function functionsIn(n: unknown, out: string[] = []): string[] {
  if (Array.isArray(n)) {
    for (const x of n) functionsIn(x, out)
  } else if (n && typeof n === 'object') {
    const o = n as Node
    if (o.FuncCall) out.push(((o.FuncCall.funcname ?? []) as Node[]).at(-1)?.String?.sval ?? '')
    for (const v of Object.values(o)) functionsIn(v, out)
  }
  return out
}

type DefaultKind = 'none' | 'constant' | 'volatile' | 'unknown'

function defaultKind(expr: Node | undefined): [DefaultKind, string[]] {
  if (!expr) return ['none', []]
  const fns = functionsIn(expr)
  if (fns.some((f) => VOLATILE.has(f))) return ['volatile', fns.filter((f) => VOLATILE.has(f))]
  const unknown = fns.filter((f) => !STABLE_OR_IMMUTABLE.has(f))
  if (unknown.length) return ['unknown', unknown]
  return ['constant', []]
}

export interface Ctx {
  catalog?: Catalog
  /** The statement's own text, for building fixes. */
  text: string
  /** Postgres major version the migration targets. */
  version: number
}

function q(name: string) {
  return /^[a-z_][a-z0-9_$]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`
}

function shortName(table: string) {
  return table.includes('.') ? table.slice(table.lastIndexOf('.') + 1) : table
}

function empty(label: string): Effect {
  return { label, locks: [], work: [], creates: [], outsideTransaction: false, risks: [] }
}

/** Works out the effect of one top-level statement. */
export function classify(stmt: Node, ctx: Ctx): Effect {
  const k = kind(stmt)
  const s = body(stmt)
  switch (k) {
    case 'TransactionStmt': {
      const e = empty(s.kind.replace('TRANS_STMT_', ''))
      if (s.kind === 'TRANS_STMT_BEGIN' || s.kind === 'TRANS_STMT_START') e.transaction = 'begin'
      else if (s.kind === 'TRANS_STMT_COMMIT') e.transaction = 'commit'
      else if (s.kind === 'TRANS_STMT_ROLLBACK') e.transaction = 'rollback'
      return e
    }
    case 'VariableSetStmt': {
      const e = empty(`SET ${s.name ?? ''}`.trim())
      if (s.name === 'lock_timeout' && s.kind === 'VAR_SET_VALUE') {
        const a = s.args?.[0]?.A_Const
        const v = a?.sval?.sval ?? a?.ival?.ival ?? 0
        e.setsLockTimeout = v !== 0 && v !== '0'
      }
      return e
    }
    case 'CreateStmt':
      return createTable(s)
    case 'AlterTableStmt':
      return alterTable(s, ctx)
    case 'IndexStmt':
      return createIndex(s, ctx)
    case 'DropStmt':
      return drop(s, ctx)
    case 'RenameStmt':
      return rename(s)
    case 'TruncateStmt': {
      const e = empty('TRUNCATE')
      for (const r of s.relations ?? []) {
        const t = relName(r.RangeVar)
        e.locks.push({ table: t, mode: 'ACCESS EXCLUSIVE' })
        e.risks.push({
          rule: 'truncate',
          severity: 'high',
          table: t,
          title: `Deletes every row in ${shortName(t)}`,
          detail: 'TRUNCATE removes all data and takes an ACCESS EXCLUSIVE lock. Make sure this is meant to run in production.',
        })
      }
      return e
    }
    case 'InsertStmt':
      return rowWrite('INSERT', s, false)
    case 'UpdateStmt':
      return rowWrite('UPDATE', s, !s.whereClause)
    case 'DeleteStmt':
      return rowWrite('DELETE', s, !s.whereClause)
    case 'CreateTrigStmt': {
      const e = empty('CREATE TRIGGER')
      e.locks.push({ table: relName(s.relation), mode: 'SHARE ROW EXCLUSIVE' })
      return e
    }
    case 'CommentStmt': {
      const e = empty('COMMENT')
      if (s.objtype === 'OBJECT_TABLE' || s.objtype === 'OBJECT_COLUMN') {
        const items: Node[] = s.object?.List?.items ?? []
        const parts = items.map((i) => i.String?.sval ?? '')
        const table = s.objtype === 'OBJECT_COLUMN' ? parts.slice(0, -1).join('.') : parts.join('.')
        if (table) e.locks.push({ table, mode: 'SHARE UPDATE EXCLUSIVE' })
      }
      return e
    }
    case 'VacuumStmt': {
      const opts: string[] = (s.options ?? []).map((o: Node) => o.DefElem?.defname)
      const full = opts.includes('full')
      const e = empty(s.is_vacuumcmd ? (full ? 'VACUUM FULL' : 'VACUUM') : 'ANALYZE')
      e.outsideTransaction = s.is_vacuumcmd
      for (const r of s.rels ?? []) {
        const t = relName(r.VacuumRelation?.relation)
        e.locks.push({ table: t, mode: full ? 'ACCESS EXCLUSIVE' : 'SHARE UPDATE EXCLUSIVE' })
        if (full) {
          e.work.push({ table: t, kind: 'rewrite', detail: 'VACUUM FULL writes a new copy of the table' })
          e.risks.push(rewriteRisk(t, 'VACUUM FULL rewrites the whole table under an ACCESS EXCLUSIVE lock.', 'Use pg_repack or pg_squeeze, which rebuild the table without holding that lock for the whole copy.'))
        }
      }
      return e
    }
    case 'ClusterStmt': {
      const e = empty('CLUSTER')
      if (s.relation) {
        const t = relName(s.relation)
        e.locks.push({ table: t, mode: 'ACCESS EXCLUSIVE' })
        e.work.push({ table: t, kind: 'rewrite', detail: 'CLUSTER writes a new, sorted copy of the table' })
        e.risks.push(rewriteRisk(t, 'CLUSTER rewrites the table in index order under an ACCESS EXCLUSIVE lock.', 'Use pg_repack with --order-by instead.'))
      }
      return e
    }
    case 'RefreshMatViewStmt': {
      const t = relName(s.relation)
      const e = empty(s.concurrent ? 'REFRESH CONCURRENTLY' : 'REFRESH MATERIALIZED VIEW')
      e.locks.push({ table: t, mode: s.concurrent ? 'EXCLUSIVE' : 'ACCESS EXCLUSIVE' })
      e.work.push(
        s.concurrent
          ? { table: t, kind: 'rows', detail: 'reruns the view query and applies the differences row by row' }
          : { table: t, kind: 'rewrite', detail: 'reruns the view query and replaces the contents' },
      )
      if (!s.concurrent) {
        e.risks.push({
          rule: 'matview-refresh',
          severity: 'medium',
          table: t,
          title: `${shortName(t)} cannot be read while it refreshes`,
          detail: 'A plain refresh holds ACCESS EXCLUSIVE until the view query finishes. With a unique index on the view, CONCURRENTLY keeps it readable.',
          fix: `REFRESH MATERIALIZED VIEW CONCURRENTLY ${q(shortName(t))};`,
        })
      }
      return e
    }
    case 'ReindexStmt': {
      const opts: string[] = (s.params ?? []).map((o: Node) => o.DefElem?.defname)
      const concurrent = opts.includes('concurrently')
      const e = empty(concurrent ? 'REINDEX CONCURRENTLY' : 'REINDEX')
      e.outsideTransaction = concurrent
      let table = s.kind === 'REINDEX_OBJECT_TABLE' ? relName(s.relation) : undefined
      const index = s.kind === 'REINDEX_OBJECT_INDEX' ? relName(s.relation) : undefined
      if (index && ctx.catalog) table = resolve(ctx.catalog.indexes, index)?.[1]
      const target = table ?? `index ${index}`
      e.locks.push({ table: target, mode: concurrent ? 'SHARE UPDATE EXCLUSIVE' : 'SHARE', viaIndex: index })
      e.work.push({ table: target, kind: 'index', detail: 'rebuilds the index' })
      if (!concurrent) {
        e.risks.push({
          rule: 'reindex-blocks',
          severity: 'medium',
          table: target,
          title: `Writes to ${shortName(target)} wait for the rebuild`,
          detail: 'REINDEX blocks writes to the table, and queries that would use the index, until it finishes.',
          fix: ctx.text.replace(/^\s*reindex\s+(\([^)]*\)\s*)?(index|table)\s+/i, (_m, _p, w) => `REINDEX ${w.toUpperCase()} CONCURRENTLY `),
        })
      }
      return e
    }
    case 'LockStmt': {
      const MODE_BY_NUM: LockMode[] = ['ACCESS SHARE', 'ROW SHARE', 'ROW EXCLUSIVE', 'SHARE UPDATE EXCLUSIVE', 'SHARE', 'SHARE ROW EXCLUSIVE', 'EXCLUSIVE', 'ACCESS EXCLUSIVE']
      const mode = MODE_BY_NUM[(s.mode ?? 8) - 1] ?? 'ACCESS EXCLUSIVE'
      const e = empty(`LOCK ${mode}`)
      for (const r of s.relations ?? []) e.locks.push({ table: relName(r.RangeVar), mode })
      return e
    }
    case 'CreateSeqStmt':
    case 'ViewStmt':
    case 'CreateEnumStmt':
    case 'AlterEnumStmt':
    case 'CreateFunctionStmt':
    case 'CreateSchemaStmt':
    case 'CreateExtensionStmt':
    case 'CompositeTypeStmt':
    case 'CreateDomainStmt':
    case 'GrantStmt':
    case 'SelectStmt':
    case 'AlterSeqStmt':
      return empty(LABELS[k] ?? k)
    case 'DoStmt': {
      const e = empty('DO block')
      e.unknown = true
      e.risks.push({
        rule: 'not-analysed',
        severity: 'low',
        title: 'Lockstep cannot see inside DO blocks',
        detail: 'Statements run from PL/pgSQL are not analysed. Rehearse the migration to see the locks it takes.',
      })
      return e
    }
    default: {
      const e = empty(k.replace(/Stmt$/, ''))
      e.unknown = true
      return e
    }
  }
}

const LABELS: Record<string, string> = {
  CreateSeqStmt: 'CREATE SEQUENCE',
  ViewStmt: 'CREATE VIEW',
  CreateEnumStmt: 'CREATE TYPE',
  AlterEnumStmt: 'ALTER TYPE',
  CreateFunctionStmt: 'CREATE FUNCTION',
  CreateSchemaStmt: 'CREATE SCHEMA',
  CreateExtensionStmt: 'CREATE EXTENSION',
  CompositeTypeStmt: 'CREATE TYPE',
  CreateDomainStmt: 'CREATE DOMAIN',
  GrantStmt: 'GRANT',
  SelectStmt: 'SELECT',
  AlterSeqStmt: 'ALTER SEQUENCE',
}

function createTable(s: Node): Effect {
  const t = relName(s.relation)
  const e = empty('CREATE TABLE')
  e.creates.push(t)
  const refs = new Set<string>()
  for (const el of s.tableElts ?? []) {
    if (el.ColumnDef) for (const c of el.ColumnDef.constraints ?? []) if (c.Constraint?.contype === 'CONSTR_FOREIGN') refs.add(relName(c.Constraint.pktable))
    if (el.Constraint?.contype === 'CONSTR_FOREIGN') refs.add(relName(el.Constraint.pktable))
  }
  // A foreign key to an existing table locks that table against writes
  // briefly, to add the trigger that enforces the key.
  for (const r of refs) if (r !== t) e.locks.push({ table: r, mode: 'SHARE ROW EXCLUSIVE' })
  // PARTITION OF locks the parent.
  if (s.partbound && s.inhRelations?.[0]) e.locks.push({ table: relName(s.inhRelations[0].RangeVar), mode: 'ACCESS EXCLUSIVE' })
  return e
}

function createIndex(s: Node, ctx: Ctx): Effect {
  const t = relName(s.relation)
  const e = empty(s.concurrent ? 'CREATE INDEX CONCURRENTLY' : s.unique ? 'CREATE UNIQUE INDEX' : 'CREATE INDEX')
  e.outsideTransaction = !!s.concurrent
  e.locks.push({ table: t, mode: s.concurrent ? 'SHARE UPDATE EXCLUSIVE' : 'SHARE' })
  e.work.push({ table: t, kind: 'index', detail: 'reads the whole table to build the index' })
  if (!s.concurrent) {
    e.risks.push({
      rule: 'index-blocks-writes',
      severity: 'high',
      table: t,
      dependsOnSize: true,
      title: `Inserts, updates and deletes on ${shortName(t)} wait for the index build`,
      detail: 'CREATE INDEX takes a SHARE lock for the whole build. Reads continue, but every write queues until the index is done.',
      fix: `${ctx.text.trim().replace(/^create\s+(unique\s+)?index\s+(if\s+not\s+exists\s+)?/i, (_m, u, ine) => `CREATE ${u ? 'UNIQUE ' : ''}INDEX CONCURRENTLY ${ine ? 'IF NOT EXISTS ' : ''}`).replace(/;?\s*$/, ';')}\n-- CONCURRENTLY cannot run inside a transaction: put it in its own migration\n-- with the transaction wrapper turned off. If it fails it leaves an INVALID\n-- index behind; drop it and run again.`,
    })
  }
  return e
}

function drop(s: Node, ctx: Ctx): Effect {
  const type: string = s.removeType
  const objects: Node[][] = (s.objects ?? []).map((o: Node) => o.List?.items ?? [])
  if (type === 'OBJECT_TABLE') {
    const e = empty('DROP TABLE')
    for (const items of objects) {
      const t = listName(items)
      e.locks.push({ table: t, mode: 'ACCESS EXCLUSIVE' })
      e.risks.push({
        rule: 'drop-table',
        severity: 'high',
        table: t,
        title: `Deletes ${shortName(t)} and its data`,
        detail: 'Dropping a table cannot be undone without a backup. Deploy code that no longer uses the table first, and keep it around (or renamed) for a release before dropping.',
      })
    }
    return e
  }
  if (type === 'OBJECT_INDEX') {
    const e = empty(s.concurrent ? 'DROP INDEX CONCURRENTLY' : 'DROP INDEX')
    e.outsideTransaction = !!s.concurrent
    for (const items of objects) {
      const index = listName(items)
      const table = ctx.catalog ? resolve(ctx.catalog.indexes, index)?.[1] : undefined
      const target = table ?? `index ${index}`
      e.locks.push({ table: target, mode: s.concurrent ? 'SHARE UPDATE EXCLUSIVE' : 'ACCESS EXCLUSIVE', viaIndex: index })
      if (!s.concurrent) {
        e.risks.push({
          rule: 'drop-index-blocks',
          severity: 'medium',
          table: target,
          title: table ? `${shortName(table)} is locked while the index is dropped` : `The index's table is locked while it is dropped`,
          detail: 'DROP INDEX takes an ACCESS EXCLUSIVE lock on the table. It is quick once granted, but it has to wait for every running query on the table, and everything queues behind it.',
          fix: `DROP INDEX CONCURRENTLY ${s.missing_ok ? 'IF EXISTS ' : ''}${index};\n-- Run outside a transaction.`,
        })
      }
    }
    return e
  }
  if (type === 'OBJECT_TRIGGER') {
    const e = empty('DROP TRIGGER')
    for (const items of objects) e.locks.push({ table: listName(items.slice(0, -1)), mode: 'ACCESS EXCLUSIVE' })
    return e
  }
  return empty(`DROP ${type.replace('OBJECT_', '').replace('_', ' ')}`)
}

function rename(s: Node): Effect {
  const t = relName(s.relation)
  const type: string = s.renameType
  if (type === 'OBJECT_COLUMN' || type === 'OBJECT_TABLE') {
    const what = type === 'OBJECT_COLUMN' ? `column ${s.subname}` : `table ${shortName(t)}`
    const e = empty(type === 'OBJECT_COLUMN' ? 'RENAME COLUMN' : 'RENAME TABLE')
    e.locks.push({ table: t, mode: 'ACCESS EXCLUSIVE' })
    e.risks.push({
      rule: 'rename',
      severity: 'medium',
      table: t,
      title: `Code still using ${what} breaks the moment this commits`,
      detail: 'The rename itself is instant, but application servers running the previous release keep using the old name until they are replaced. Rename in steps: add the new name, deploy code that uses it, then remove the old one.',
      fix:
        type === 'OBJECT_TABLE'
          ? `ALTER TABLE ${q(shortName(t))} RENAME TO ${q(s.newname)};\n-- Keep the old name readable for one release:\nCREATE VIEW ${q(shortName(t))} AS SELECT * FROM ${q(s.newname)};`
          : undefined,
    })
    return e
  }
  if (type === 'OBJECT_TABCONSTRAINT') {
    const e = empty('RENAME CONSTRAINT')
    e.locks.push({ table: t, mode: 'ACCESS EXCLUSIVE' })
    return e
  }
  return empty(`RENAME ${type.replace('OBJECT_', '')}`)
}

function rowWrite(label: string, s: Node, everyRow: boolean): Effect {
  const t = relName(s.relation)
  const e = empty(label)
  e.locks.push({ table: t, mode: 'ROW EXCLUSIVE' })
  if (label !== 'INSERT') e.work.push({ table: t, kind: 'rows', detail: everyRow ? `${label.toLowerCase()}s every row` : `${label.toLowerCase()}s matching rows` })
  if (everyRow) {
    e.risks.push({
      rule: 'unbatched-update',
      severity: 'medium',
      table: t,
      dependsOnSize: true,
      title: `${label === 'UPDATE' ? 'Updates' : 'Deletes'} every row of ${shortName(t)} in one go`,
      detail: 'Each changed row stays locked until the transaction commits, so concurrent updates to any of them wait. A long transaction also holds back vacuum and makes replicas lag. Do it in batches, each in its own transaction.',
      fix:
        label === 'UPDATE'
          ? `-- Repeat until it reports UPDATE 0, outside the schema migration:\nUPDATE ${q(shortName(t))} SET ... \nWHERE id IN (\n  SELECT id FROM ${q(shortName(t))}\n  WHERE <rows not yet updated>\n  LIMIT 5000\n);`
          : `-- Repeat until it reports DELETE 0:\nDELETE FROM ${q(shortName(t))}\nWHERE id IN (SELECT id FROM ${q(shortName(t))} LIMIT 5000);`,
    })
  }
  return e
}

function rewriteRisk(t: string, detail: string, fix?: string): Risk {
  return {
    rule: 'table-rewrite',
    severity: 'high',
    table: t,
    dependsOnSize: true,
    title: `${shortName(t)} is unreadable while it is rewritten`,
    detail,
    fix,
  }
}

/** ALTER TABLE: the lock is the strongest any subcommand needs. */
function alterTable(s: Node, ctx: Ctx): Effect {
  const t = relName(s.relation)
  const e = empty('ALTER TABLE')
  if (s.objtype && s.objtype !== 'OBJECT_TABLE') {
    e.label = `ALTER ${String(s.objtype).replace('OBJECT_', '').replace('_', ' ')}`
    if (s.objtype !== 'OBJECT_MATVIEW') return e
  }
  const labels: string[] = []
  const table = ctx.catalog ? resolve(ctx.catalog.tables, t)?.[1] : undefined
  for (const c of s.cmds ?? []) {
    const cmd: Node = c.AlterTableCmd
    const sub: string = cmd.subtype
    const add = (mode: LockMode) => e.locks.push({ table: t, mode })
    switch (sub) {
      case 'AT_AddColumn': {
        labels.push('ADD COLUMN')
        add('ACCESS EXCLUSIVE')
        const col: Node = cmd.def.ColumnDef
        const cons: Node[] = (col.constraints ?? []).map((x: Node) => x.Constraint)
        const def = cons.find((x) => x.contype === 'CONSTR_DEFAULT')
        const [dk, fns] = defaultKind(def?.raw_expr)
        const type = typeRef(col.typeName)
        const generated = cons.find((x) => x.contype === 'CONSTR_GENERATED')
        const identity = cons.find((x) => x.contype === 'CONSTR_IDENTITY')
        const notNull = cons.some((x) => x.contype === 'CONSTR_NOTNULL')
        const colText = `${q(shortName(t))}.${q(col.colname)}`
        if (SERIAL.has(type.base) || identity || generated || dk === 'volatile') {
          const why = SERIAL.has(type.base)
            ? `${type.base} fills every existing row from a sequence`
            : identity
              ? 'an identity column fills every existing row from a sequence'
              : generated
                ? 'a stored generated column computes a value for every existing row'
                : `the default calls ${fns.join(', ')}(), which returns a different value per row`
          e.work.push({ table: t, kind: 'rewrite', detail: `writes ${colText} into every row` })
          e.risks.push({
            rule: 'volatile-default',
            severity: 'high',
            table: t,
            dependsOnSize: true,
            title: `Adding ${col.colname} rewrites all of ${shortName(t)}`,
            detail: `Postgres can add a column with a constant default instantly, but ${why}, so it rewrites the table under an ACCESS EXCLUSIVE lock. Nothing can read or write ${shortName(t)} until it finishes.`,
            fix:
              dk === 'volatile' && !generated
                ? `ALTER TABLE ${q(shortName(t))} ADD COLUMN ${q(col.colname)} ${typeText(col.typeName, ctx.text)};\nALTER TABLE ${q(shortName(t))} ALTER COLUMN ${q(col.colname)} SET DEFAULT ${defaultText(ctx.text) ?? '<default>'};\n-- New rows get the default from here on. Fill existing rows in batches,\n-- then add NOT NULL with the NOT VALID check pattern if you need it.`
                : undefined,
          })
        } else if (dk === 'unknown') {
          e.risks.push({
            rule: 'unknown-default',
            severity: 'medium',
            table: t,
            dependsOnSize: true,
            title: `Adding ${col.colname} rewrites ${shortName(t)} if ${fns.join(', ')}() is volatile`,
            detail: 'A default that calls a VOLATILE function is evaluated per row, which rewrites the table under an ACCESS EXCLUSIVE lock. STABLE and IMMUTABLE functions are evaluated once and the column is added instantly. Rehearse to find out.',
          })
        } else if (notNull && dk === 'none') {
          e.risks.push({
            rule: 'not-null-without-default',
            severity: 'high',
            table: t,
            dependsOnSize: true,
            title: `Fails if ${shortName(t)} has any rows`,
            detail: `${col.colname} is NOT NULL with no default, so existing rows would hold NULL and Postgres rejects the statement. Add a default, or add the column as nullable and backfill it first.`,
          })
        }
        for (const x of cons) {
          if (x.contype === 'CONSTR_FOREIGN') {
            e.locks.push({ table: relName(x.pktable), mode: 'SHARE ROW EXCLUSIVE' })
          }
          if (x.contype === 'CONSTR_UNIQUE' || x.contype === 'CONSTR_PRIMARY') {
            e.work.push({ table: t, kind: 'index', detail: 'builds the unique index' })
          }
        }
        break
      }
      case 'AT_DropColumn':
        labels.push('DROP COLUMN')
        add('ACCESS EXCLUSIVE')
        e.risks.push({
          rule: 'drop-column',
          severity: 'medium',
          table: t,
          title: `Code that still reads ${cmd.name} fails after this`,
          detail: 'Dropping a column is instant, but it cannot be undone, and servers still running the previous release will error on queries that name it. Deploy code that no longer uses the column first.',
        })
        break
      case 'AT_AlterColumnType': {
        labels.push('ALTER COLUMN TYPE')
        add('ACCESS EXCLUSIVE')
        const col: Node = cmd.def.ColumnDef
        const to = typeRef(col.typeName)
        const fromText = table?.columns.get(cmd.name)
        const using = !!col.raw_default
        const change = fromText ? typeChange(parseTypeText(fromText), to) : undefined
        const rewrites = using || change === 'rewrite'
        if (change === 'none' || (change === 'no-rewrite' && !using)) break
        if (rewrites || change === 'depends') {
          e.work.push({ table: t, kind: 'rewrite', detail: `converts ${cmd.name} in every row and rebuilds the table's indexes` })
        }
        e.risks.push({
          rule: rewrites || change === 'depends' ? 'type-rewrite' : 'type-rewrite-unknown',
          severity: 'high',
          table: t,
          dependsOnSize: true,
          title: rewrites
            ? `Changing ${cmd.name} to ${typeText(col.typeName, ctx.text)} rewrites all of ${shortName(t)}`
            : change === 'depends'
              ? `Changing ${cmd.name} to timestamptz rewrites ${shortName(t)} unless the session time zone is UTC`
              : `Changing ${cmd.name} to ${typeText(col.typeName, ctx.text)} probably rewrites ${shortName(t)}`,
          detail: rewrites
            ? `${fromText ? `${cmd.name} is ${fromText} now. ` : ''}Postgres converts every row and rebuilds every index on the table under an ACCESS EXCLUSIVE lock, so the table can't be read or written until it is done.`
            : change === 'depends'
              ? 'Postgres 12 and later skip the rewrite for this change only when the TimeZone setting is UTC. Otherwise every row is converted under an ACCESS EXCLUSIVE lock.'
              : 'Without the current column type Lockstep cannot tell. Only a few changes skip the rewrite, such as varchar(n) to a longer varchar or to text. Paste a catalog snapshot, or rehearse, to be sure.',
          fix: `-- Change the type without a long lock, in steps:\nALTER TABLE ${q(shortName(t))} ADD COLUMN ${q(cmd.name + '_new')} ${typeText(col.typeName, ctx.text)};\n-- 1. deploy code that writes both columns\n-- 2. backfill ${cmd.name}_new in batches\n-- 3. switch reads to ${cmd.name}_new, then drop ${cmd.name} and rename`,
        })
        break
      }
      case 'AT_SetNotNull':
        labels.push('SET NOT NULL')
        add('ACCESS EXCLUSIVE')
        e.work.push({ table: t, kind: 'scan', detail: `checks every row for a NULL ${cmd.name}` })
        e.risks.push({
          rule: 'not-null-scan',
          severity: 'high',
          table: t,
          dependsOnSize: true,
          title: `${shortName(t)} is locked while every row is checked for NULL`,
          detail: `SET NOT NULL scans the whole table under an ACCESS EXCLUSIVE lock, unless a valid CHECK (${cmd.name} IS NOT NULL) constraint already exists. Add that check as NOT VALID, validate it without blocking, then SET NOT NULL is instant.`,
          fix: notNullFix(shortName(t), cmd.name, ctx.version),
        })
        break
      case 'AT_DropNotNull':
        labels.push('DROP NOT NULL')
        add('ACCESS EXCLUSIVE')
        break
      case 'AT_ColumnDefault':
        labels.push(cmd.def ? 'SET DEFAULT' : 'DROP DEFAULT')
        add('ACCESS EXCLUSIVE')
        break
      case 'AT_AddConstraint':
        addConstraint(e, t, cmd.def.Constraint, ctx, labels)
        break
      case 'AT_ValidateConstraint':
        labels.push('VALIDATE CONSTRAINT')
        add('SHARE UPDATE EXCLUSIVE')
        e.work.push({ table: t, kind: 'scan', detail: `checks every row against ${cmd.name}, without blocking reads or writes` })
        break
      case 'AT_DropConstraint':
        labels.push('DROP CONSTRAINT')
        add('ACCESS EXCLUSIVE')
        break
      case 'AT_SetStatistics':
      case 'AT_SetOptions':
      case 'AT_ResetOptions':
      case 'AT_SetRelOptions':
      case 'AT_ResetRelOptions':
      case 'AT_ClusterOn':
      case 'AT_DropCluster':
        labels.push(sub.replace('AT_', '').replace(/([a-z])([A-Z])/g, '$1 $2').toUpperCase())
        add('SHARE UPDATE EXCLUSIVE')
        break
      case 'AT_EnableTrig':
      case 'AT_EnableAlwaysTrig':
      case 'AT_EnableReplicaTrig':
      case 'AT_DisableTrig':
      case 'AT_EnableTrigAll':
      case 'AT_DisableTrigAll':
      case 'AT_EnableTrigUser':
      case 'AT_DisableTrigUser':
        labels.push(sub.startsWith('AT_Enable') ? 'ENABLE TRIGGER' : 'DISABLE TRIGGER')
        add('SHARE ROW EXCLUSIVE')
        break
      case 'AT_SetLogged':
      case 'AT_SetUnLogged':
      case 'AT_SetTableSpace':
      case 'AT_SetAccessMethod': {
        const label = { AT_SetLogged: 'SET LOGGED', AT_SetUnLogged: 'SET UNLOGGED', AT_SetTableSpace: 'SET TABLESPACE', AT_SetAccessMethod: 'SET ACCESS METHOD' }[sub]!
        labels.push(label)
        add('ACCESS EXCLUSIVE')
        e.work.push({ table: t, kind: 'rewrite', detail: `${label} copies the whole table` })
        e.risks.push(rewriteRisk(t, `${label} writes a new copy of the table under an ACCESS EXCLUSIVE lock.`))
        break
      }
      case 'AT_AttachPartition': {
        labels.push('ATTACH PARTITION')
        add('SHARE UPDATE EXCLUSIVE')
        const part = relName(cmd.def?.PartitionCmd?.name)
        e.locks.push({ table: part, mode: 'ACCESS EXCLUSIVE' })
        e.work.push({ table: part, kind: 'scan', detail: 'checks every row fits the partition bounds, unless a matching CHECK constraint exists' })
        break
      }
      case 'AT_DetachPartition': {
        const concurrent = !!cmd.def?.PartitionCmd?.concurrent
        labels.push(concurrent ? 'DETACH PARTITION CONCURRENTLY' : 'DETACH PARTITION')
        const part = relName(cmd.def?.PartitionCmd?.name)
        if (concurrent) {
          e.outsideTransaction = true
          add('SHARE UPDATE EXCLUSIVE')
          e.locks.push({ table: part, mode: 'SHARE UPDATE EXCLUSIVE' })
        } else {
          add('ACCESS EXCLUSIVE')
          e.locks.push({ table: part, mode: 'ACCESS EXCLUSIVE' })
          e.risks.push({
            rule: 'partition-detach',
            severity: 'medium',
            table: t,
            title: `The whole of ${shortName(t)} is locked to detach one partition`,
            detail: 'DETACH PARTITION takes ACCESS EXCLUSIVE on the parent table. Since Postgres 14, DETACH PARTITION ... CONCURRENTLY only needs SHARE UPDATE EXCLUSIVE.',
            fix: `${ctx.text.trim().replace(/;?\s*$/, '')} CONCURRENTLY;\n-- Run outside a transaction.`,
          })
        }
        break
      }
      default:
        labels.push(sub.replace('AT_', '').replace(/([a-z])([A-Z])/g, '$1 $2').toUpperCase())
        add('ACCESS EXCLUSIVE')
    }
  }
  if (labels.length) e.label = labels.length === 1 ? labels[0]! : `ALTER TABLE (${labels.length} changes)`
  return e
}

function addConstraint(e: Effect, t: string, c: Node, ctx: Ctx, labels: string[]) {
  const name: string | undefined = c.conname
  const notValid = !!c.skip_validation
  const tn = q(shortName(t))
  switch (c.contype) {
    case 'CONSTR_FOREIGN': {
      labels.push('ADD FOREIGN KEY')
      const ref = relName(c.pktable)
      e.locks.push({ table: t, mode: 'SHARE ROW EXCLUSIVE' })
      e.locks.push({ table: ref, mode: 'SHARE ROW EXCLUSIVE' })
      if (!notValid) {
        const cols: string[] = (c.fk_attrs ?? []).map((a: Node) => a.String?.sval)
        const conname = name ?? `${shortName(t)}_${cols.join('_')}_fkey`
        e.work.push({ table: t, kind: 'scan', detail: `checks every ${cols.join(', ')} has a match in ${shortName(ref)}` })
        e.risks.push({
          rule: 'fk-validation',
          severity: 'high',
          table: t,
          dependsOnSize: true,
          title: `Writes to ${shortName(t)} and ${shortName(ref)} stop while the foreign key is checked`,
          detail: `Adding a foreign key takes SHARE ROW EXCLUSIVE on both tables and then checks every existing row of ${shortName(t)}. Add it as NOT VALID, which is instant, then VALIDATE it in a separate transaction: validation only takes SHARE UPDATE EXCLUSIVE and lets writes through.`,
          fix: `${withNotValid(ctx.text)}\n-- In a separate transaction (validation does not block writes):\nALTER TABLE ${tn} VALIDATE CONSTRAINT ${q(conname)};`,
        })
      }
      return
    }
    case 'CONSTR_CHECK': {
      labels.push('ADD CHECK')
      e.locks.push({ table: t, mode: 'ACCESS EXCLUSIVE' })
      if (!notValid) {
        e.work.push({ table: t, kind: 'scan', detail: 'checks every row against the new constraint' })
        e.risks.push({
          rule: 'check-validation',
          severity: 'high',
          table: t,
          dependsOnSize: true,
          title: `${shortName(t)} is locked while every row is checked`,
          detail: 'ADD CHECK scans the whole table under an ACCESS EXCLUSIVE lock. Add it as NOT VALID (instant, and enforced for new rows), then VALIDATE it separately without blocking reads or writes.',
          fix: `${withNotValid(ctx.text)}\n-- In a separate transaction:\nALTER TABLE ${tn} VALIDATE CONSTRAINT ${q(name ?? '<constraint_name>')};`,
        })
      }
      return
    }
    case 'CONSTR_NOTNULL': {
      labels.push('ADD NOT NULL')
      e.locks.push({ table: t, mode: 'ACCESS EXCLUSIVE' })
      if (!notValid) e.work.push({ table: t, kind: 'scan', detail: 'checks every row for NULL' })
      return
    }
    case 'CONSTR_UNIQUE':
    case 'CONSTR_PRIMARY':
    case 'CONSTR_EXCLUSION': {
      const what = c.contype === 'CONSTR_UNIQUE' ? 'UNIQUE' : c.contype === 'CONSTR_PRIMARY' ? 'PRIMARY KEY' : 'EXCLUDE'
      labels.push(`ADD ${what}`)
      e.locks.push({ table: t, mode: 'ACCESS EXCLUSIVE' })
      if (c.indexname) return
      const cols: string[] = (c.keys ?? []).map((k: Node) => k.String?.sval)
      e.work.push({ table: t, kind: 'index', detail: `builds a unique index on ${cols.join(', ')}` })
      const idx = `${shortName(t)}_${cols.join('_')}_${c.contype === 'CONSTR_PRIMARY' ? 'pkey' : 'key'}`
      e.risks.push({
        rule: 'unique-builds-index',
        severity: 'high',
        table: t,
        dependsOnSize: true,
        title: `${shortName(t)} is locked while the ${what === 'PRIMARY KEY' ? 'primary key' : 'unique'} index is built`,
        detail: `Adding a ${what} constraint builds its index under an ACCESS EXCLUSIVE lock. Build the index concurrently first, then attach it to the constraint, which is instant.`,
        fix:
          what === 'EXCLUDE'
            ? undefined
            : `CREATE UNIQUE INDEX CONCURRENTLY ${q(idx)} ON ${tn} (${cols.map(q).join(', ')});\n-- then, in a migration that may run in a transaction:\nALTER TABLE ${tn} ADD CONSTRAINT ${q(name ?? idx)} ${what} USING INDEX ${q(idx)};`,
      })
      return
    }
    default:
      labels.push('ADD CONSTRAINT')
      e.locks.push({ table: t, mode: 'ACCESS EXCLUSIVE' })
  }
}

function notNullFix(t: string, col: string, version: number) {
  const tn = q(t)
  const cn = q(`${t}_${col}_not_null`)
  if (version >= 18) {
    return `-- Postgres 18 can add NOT NULL as NOT VALID directly:\nALTER TABLE ${tn} ADD CONSTRAINT ${cn} NOT NULL ${q(col)} NOT VALID;\n-- In a separate transaction (does not block reads or writes):\nALTER TABLE ${tn} VALIDATE CONSTRAINT ${cn};`
  }
  return `ALTER TABLE ${tn} ADD CONSTRAINT ${cn} CHECK (${q(col)} IS NOT NULL) NOT VALID;\n-- In a separate transaction (does not block reads or writes):\nALTER TABLE ${tn} VALIDATE CONSTRAINT ${cn};\n-- Now instant, because the valid check proves there are no NULLs:\nALTER TABLE ${tn} ALTER COLUMN ${q(col)} SET NOT NULL;\nALTER TABLE ${tn} DROP CONSTRAINT ${cn};`
}

function withNotValid(text: string) {
  return `${text.trim().replace(/;?\s*$/, '')} NOT VALID;`
}

/** The text of a DEFAULT expression in the statement, for fixes. Good enough
 * for one-column ADD COLUMN statements; returns undefined otherwise. */
function defaultText(text: string): string | undefined {
  const m = text.match(/\bdefault\s+([\s\S]+?)(?=\s+(?:not\s+null|null|references|check|unique|primary|constraint|collate)\b|\s*,|\s*;|\s*$)/i)
  return m?.[1]?.trim()
}

const SHORT_TYPE: Record<string, string> = {
  'character varying': 'varchar',
  'timestamp without time zone': 'timestamp',
  'timestamp with time zone': 'timestamptz',
  'time without time zone': 'time',
  'time with time zone': 'timetz',
}

/** A type as people write it: varchar(500), timestamptz, numeric(10,2). */
function typeText(tn: Node, _text: string) {
  const t = typeRef(tn)
  return `${SHORT_TYPE[t.base] ?? t.base}${t.mods.length ? `(${t.mods.join(',')})` : ''}${t.array ? '[]' : ''}`
}
