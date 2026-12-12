/** An optional snapshot of the target database's catalog: no data, only
 * names, sizes, column types and which table each index belongs to. With it
 * Lockstep can tell a 200-row table from a 200-million-row one, and a
 * binary-compatible type change from a rewrite. */
export interface Catalog {
  version?: number
  tables: Map<string, TableInfo>
  indexes: Map<string, string>
}

export interface TableInfo {
  name: string
  rows: number
  bytes: number
  columns: Map<string, string>
}

/** Run this with `psql -XAtqf catalog.sql > catalog.json` and paste the output. */
export const CATALOG_QUERY = `select json_build_object(
  'version', current_setting('server_version_num')::int,
  'tables', (select coalesce(json_agg(json_build_object(
      'name', n.nspname || '.' || c.relname,
      'rows', greatest(c.reltuples, 0)::bigint,
      'bytes', pg_total_relation_size(c.oid))), '[]')
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p', 'm')
      and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_toast'),
  'columns', (select coalesce(json_agg(json_build_object(
      'table', n.nspname || '.' || c.relname,
      'name', a.attname,
      'type', format_type(a.atttypid, a.atttypmod))), '[]')
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped
      and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_toast'),
  'indexes', (select coalesce(json_agg(json_build_object(
      'name', n.nspname || '.' || i.relname,
      'table', tn.nspname || '.' || t.relname)), '[]')
    from pg_index x
      join pg_class i on i.oid = x.indexrelid join pg_namespace n on n.oid = i.relnamespace
      join pg_class t on t.oid = x.indrelid join pg_namespace tn on tn.oid = t.relnamespace
    where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_toast')
);`

interface RawCatalog {
  version?: unknown
  tables?: { name?: unknown; rows?: unknown; bytes?: unknown }[]
  columns?: { table?: unknown; name?: unknown; type?: unknown }[]
  indexes?: { name?: unknown; table?: unknown }[]
}

const MAX_INPUT = 20 * 1024 * 1024

/** Parses the query's JSON output. Throws a short, user-facing message when
 * the text is not that output. */
export function parseCatalog(text: string): Catalog {
  if (text.length > MAX_INPUT) throw new Error('That snapshot is over 20 MB. Run the query on the schema you are migrating only.')
  let raw: RawCatalog
  try {
    raw = JSON.parse(text.trim()) as RawCatalog
  } catch {
    throw new Error('That is not JSON. Paste the single line the catalog query prints.')
  }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.tables)) {
    throw new Error('That JSON has no "tables" list. Paste the output of the catalog query as it is.')
  }
  const tables = new Map<string, TableInfo>()
  for (const t of raw.tables) {
    if (typeof t?.name !== 'string') continue
    tables.set(t.name, { name: t.name, rows: toNum(t.rows), bytes: toNum(t.bytes), columns: new Map() })
  }
  for (const c of raw.columns ?? []) {
    if (typeof c?.table !== 'string' || typeof c.name !== 'string' || typeof c.type !== 'string') continue
    tables.get(c.table)?.columns.set(c.name, c.type)
  }
  const indexes = new Map<string, string>()
  for (const i of raw.indexes ?? []) {
    if (typeof i?.name === 'string' && typeof i.table === 'string') indexes.set(i.name, i.table)
  }
  const version = typeof raw.version === 'number' ? raw.version : undefined
  return { version, tables, indexes }
}

function toNum(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) && n >= 0 ? n : 0
}

/** Finds a relation by the name a migration uses. An unqualified name
 * resolves the way the default search_path would: public first, then any
 * schema with exactly one match. */
export function resolve<T>(map: Map<string, T>, name: string): [string, T] | undefined {
  if (name.includes('.')) {
    const hit = map.get(name)
    return hit === undefined ? undefined : [name, hit]
  }
  const pub = map.get(`public.${name}`)
  if (pub !== undefined) return [`public.${name}`, pub]
  let found: [string, T] | undefined
  for (const [k, v] of map) {
    if (k.slice(k.indexOf('.') + 1) === name) {
      if (found) return undefined
      found = [k, v]
    }
  }
  return found
}

/** A column type as two parts: base name and modifiers, e.g.
 * "character varying(255)" is { base: "character varying", mods: [255] }. */
export interface TypeRef {
  base: string
  mods: number[]
  array: boolean
}

export function parseTypeText(t: string): TypeRef {
  let s = t.trim().toLowerCase()
  const array = s.endsWith('[]')
  if (array) s = s.slice(0, -2)
  const m = s.match(/\(([\d,\s]+)\)/)
  const mods = m ? m[1]!.split(',').map((x) => Number(x.trim())) : []
  const base = s.replace(/\([\d,\s]+\)/, '').replace(/\s+/g, ' ').trim()
  return { base, mods, array }
}

/** Internal type names from the parser, mapped to the names format_type uses. */
const CANONICAL: Record<string, string> = {
  varchar: 'character varying',
  bpchar: 'character',
  int2: 'smallint',
  int4: 'integer',
  int8: 'bigint',
  float4: 'real',
  float8: 'double precision',
  bool: 'boolean',
  timestamp: 'timestamp without time zone',
  timestamptz: 'timestamp with time zone',
  time: 'time without time zone',
  timetz: 'time with time zone',
  varbit: 'bit varying',
  decimal: 'numeric',
}

export function canonical(name: string): string {
  return CANONICAL[name] ?? name
}

export type TypeChange = 'none' | 'no-rewrite' | 'rewrite' | 'depends'

/** Whether ALTER COLUMN ... TYPE rewrites the table, for the binary-compatible
 * cases Postgres skips the rewrite for. Anything not listed rewrites. */
export function typeChange(from: TypeRef, to: TypeRef): TypeChange {
  if (from.array !== to.array) return 'rewrite'
  if (from.base === to.base && sameMods(from.mods, to.mods)) return 'none'
  const f = from.base
  const t = to.base
  const textish = (b: string) => b === 'text' || b === 'character varying'
  // Lengthening or removing a varchar limit, or moving between varchar and text.
  if (textish(f) && t === 'text') return 'no-rewrite'
  if (textish(f) && t === 'character varying') {
    if (to.mods.length === 0) return 'no-rewrite'
    if (f === 'character varying' && from.mods.length === 1 && to.mods[0]! >= from.mods[0]!) return 'no-rewrite'
    return 'rewrite'
  }
  if (f === 'numeric' && t === 'numeric') {
    if (to.mods.length === 0) return 'no-rewrite'
    if (from.mods.length === 2 && to.mods.length === 2 && to.mods[1] === from.mods[1] && to.mods[0]! >= from.mods[0]!) return 'no-rewrite'
    return 'rewrite'
  }
  if (f === 'bit varying' && t === 'bit varying') {
    if (to.mods.length === 0 || (from.mods.length === 1 && to.mods[0]! >= from.mods[0]!)) return 'no-rewrite'
    return 'rewrite'
  }
  if (f === 'cidr' && t === 'inet') return 'no-rewrite'
  // Same type, only precision changes (timestamp(3) -> timestamp(6)).
  if (f === t && /^(timestamp|time|interval)/.test(f)) {
    if (to.mods.length === 0 || (from.mods.length === 1 && to.mods[0]! >= from.mods[0]!)) return 'no-rewrite'
    return 'rewrite'
  }
  // Since Postgres 12 this skips the rewrite only when the session time zone is UTC.
  if (f === 'timestamp without time zone' && t === 'timestamp with time zone') return 'depends'
  return 'rewrite'
}

function sameMods(a: number[], b: number[]) {
  return a.length === b.length && a.every((x, i) => x === b[i])
}
