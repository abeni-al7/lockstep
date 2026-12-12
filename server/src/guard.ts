import { parseSql, SqlSyntaxError } from '@lockstep/core'

/** What a rehearsal may run. Anything else is refused before it reaches the
 * database: the sandbox role is already unprivileged, and this list keeps a
 * visitor from doing anything beyond building and altering tables in their
 * own throwaway schema. */

export type Phase = 'setup' | 'migration'

export interface Planned {
  text: string
  /** Run it, or report it as skipped and why. */
  run: boolean
  skipReason?: string
  label: string
}

const SETUP = new Set([
  'CreateStmt',
  'CreateTableAsStmt',
  'IndexStmt',
  'InsertStmt',
  'UpdateStmt',
  'DeleteStmt',
  'AlterTableStmt',
  'CreateSeqStmt',
  'CreateEnumStmt',
  'CompositeTypeStmt',
  'CreateDomainStmt',
  'CommentStmt',
  'ViewStmt',
  'CreateTrigStmt',
  'VacuumStmt',
])

const MIGRATION = new Set([
  ...SETUP,
  'DropStmt',
  'RenameStmt',
  'TruncateStmt',
  'RefreshMatViewStmt',
  'ReindexStmt',
  'LockStmt',
  'ClusterStmt',
  'AlterEnumStmt',
  'AlterSeqStmt',
  'VariableSetStmt',
  'TransactionStmt',
])

/** Functions a rehearsal may call: the ones that appear in defaults, checks,
 * index expressions and test data. Everything else, including anything that
 * signals other sessions or touches files, is refused. */
const FUNCTIONS = new Set([
  'generate_series', 'random', 'gen_random_uuid', 'uuid_generate_v4', 'uuidv4', 'uuidv7', 'md5', 'now',
  'clock_timestamp', 'statement_timestamp', 'transaction_timestamp', 'current_date', 'timeofday',
  'nextval', 'currval', 'setval', 'lower', 'upper', 'length', 'char_length', 'substr', 'substring', 'trim', 'btrim',
  'concat', 'concat_ws', 'format', 'replace', 'left', 'right', 'lpad', 'rpad', 'repeat', 'coalesce', 'nullif',
  'greatest', 'least', 'abs', 'round', 'floor', 'ceil', 'trunc', 'mod', 'power', 'sqrt', 'to_char', 'to_date',
  'to_timestamp', 'date_trunc', 'date_part', 'extract', 'make_interval', 'age', 'jsonb_build_object',
  'json_build_object', 'jsonb_build_array', 'to_jsonb', 'array_length', 'cardinality', 'unnest', 'lockstep_noop',
  'count', 'sum', 'min', 'max', 'avg', 'row_number', 'chr', 'ascii', 'encode', 'decode', 'sha256',
])

const SETTINGS = new Set(['lock_timeout', 'statement_timeout'])

const MAX_STATEMENTS = 80

export class RejectedError extends Error {
  readonly phase: Phase
  readonly statement: number | undefined
  constructor(phase: Phase, message: string, statement?: number) {
    super(message)
    this.name = 'RejectedError'
    this.phase = phase
    this.statement = statement
  }
}

/** Parses one phase, checks every statement, and returns the statements as
 * separate texts so each goes to Postgres on its own. */
export async function plan(phase: Phase, sql: string): Promise<Planned[]> {
  if (!sql.trim()) return []
  let parsed
  try {
    parsed = await parseSql(sql)
  } catch (e) {
    throw new RejectedError(phase, e instanceof SqlSyntaxError ? e.message : 'The SQL could not be parsed.')
  }
  if (parsed.stmts.length > MAX_STATEMENTS) throw new RejectedError(phase, `Rehearsals take up to ${MAX_STATEMENTS} statements per box.`)
  const allowed = phase === 'setup' ? SETUP : MIGRATION
  const bytes = new TextEncoder().encode(sql)
  const dec = new TextDecoder()
  const out: Planned[] = []
  for (const [i, s] of parsed.stmts.entries()) {
    const kind = Object.keys(s.stmt)[0] ?? ''
    const node = s.stmt[kind] as Record<string, any>
    const n = i + 1
    if (!allowed.has(kind)) {
      throw new RejectedError(phase, `Statement ${n} (${kind.replace(/Stmt$/, '')}) is not allowed in a rehearsal ${phase === 'setup' ? 'setup' : 'migration'}.`, i)
    }
    const qualified = findKey(s.stmt, 'schemaname')
    if (qualified) {
      throw new RejectedError(phase, `Statement ${n} names the schema "${qualified}". Rehearsals run in a private schema: leave schema names out.`, i)
    }
    for (const f of functionNames(s.stmt)) {
      if (!FUNCTIONS.has(f)) throw new RejectedError(phase, `Statement ${n} calls ${f}(), which rehearsals do not allow.`, i)
    }
    const start = s.stmt_location ?? 0
    const text = dec.decode(bytes.slice(start, s.stmt_len ? start + s.stmt_len : bytes.length)).trim()
    // Defence in depth: the text sent must be exactly one statement.
    const again = await parseSql(text)
    if (again.stmts.length !== 1) throw new RejectedError(phase, `Statement ${n} could not be isolated.`, i)

    const label = kind.replace(/Stmt$/, '')
    if (kind === 'TransactionStmt') {
      out.push({ text, run: false, label, skipReason: 'The rehearsal runs everything in one transaction it controls.' })
    } else if (kind === 'VariableSetStmt') {
      if (!SETTINGS.has(node.name)) throw new RejectedError(phase, `Statement ${n} sets ${node.name ?? 'a setting'}. Only lock_timeout and statement_timeout may be set.`, i)
      out.push({ text, run: false, label, skipReason: 'The rehearsal sets its own timeouts.' })
    } else if ((node.concurrent && kind !== 'RefreshMatViewStmt') || (kind === 'ReindexStmt' && hasOption(node.params, 'concurrently')) || (kind === 'VacuumStmt' && node.is_vacuumcmd)) {
      if (phase === 'setup' && kind === 'VacuumStmt') throw new RejectedError(phase, `Statement ${n}: use ANALYZE instead of VACUUM in setup.`, i)
      out.push({ text, run: false, label, skipReason: 'This cannot run inside a transaction, so it can only be modelled, not rehearsed.' })
    } else if (kind === 'AlterTableStmt' && findKey(s.stmt, 'concurrent') === true) {
      out.push({ text, run: false, label, skipReason: 'This cannot run inside a transaction, so it can only be modelled, not rehearsed.' })
    } else {
      out.push({ text, run: true, label })
    }
  }
  return out
}

function hasOption(params: unknown, name: string) {
  return Array.isArray(params) && params.some((p: any) => p?.DefElem?.defname === name)
}

/** The first value of `key` anywhere in the tree, or undefined. */
function findKey(n: unknown, key: string): any {
  if (Array.isArray(n)) {
    for (const x of n) {
      const v = findKey(x, key)
      if (v !== undefined) return v
    }
  } else if (n && typeof n === 'object') {
    const o = n as Record<string, unknown>
    if (key in o && o[key] !== undefined && o[key] !== '' && o[key] !== false) return o[key]
    for (const v of Object.values(o)) {
      const r = findKey(v, key)
      if (r !== undefined) return r
    }
  }
  return undefined
}

function functionNames(n: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(n)) for (const x of n) functionNames(x, out)
  else if (n && typeof n === 'object') {
    const o = n as Record<string, any>
    if (o.FuncCall) {
      const parts: string[] = (o.FuncCall.funcname ?? []).map((p: any) => p.String?.sval ?? '')
      // pg_catalog.x is how the parser spells some SQL-standard forms.
      const name = parts.filter((p) => p !== 'pg_catalog').join('.')
      out.add(name)
    }
    if (o.CreateTrigStmt) for (const p of o.CreateTrigStmt.funcname ?? []) out.add(p.String?.sval ?? '')
    for (const v of Object.values(o)) functionNames(v, out)
  }
  return out
}
