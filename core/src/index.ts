import { loadModule, parse } from 'libpg-query'
import type { Analysis, Options, Parsed } from './analyze.ts'
import { analyzeParsed } from './analyze.ts'

export * from './analyze.ts'
export * from './catalog.ts'
export * from './locks.ts'
export type { Effect, Lock, Risk, RuleId, Severity, Work, WorkKind } from './statements.ts'

/** Largest migration accepted, in characters. */
export const MAX_SQL = 512 * 1024

export class SqlSyntaxError extends Error {
  readonly line: number | undefined
  constructor(message: string, line?: number) {
    super(message)
    this.name = 'SqlSyntaxError'
    this.line = line
  }
}

/** Loads the parser. In Node it finds its own WebAssembly file; a browser
 * build passes the compiled module (or its bytes) fetched from its own URL. */
export async function loadParser(wasm?: WebAssembly.Module | ArrayBuffer): Promise<void> {
  await loadModule(wasm ? { wasm } : undefined)
}

/** Parses with Postgres's own grammar (libpg_query, Postgres 18). */
export async function parseSql(sql: string): Promise<Parsed> {
  if (sql.length > MAX_SQL) throw new SqlSyntaxError('That migration is over 512 KB. Split it, or analyse one file at a time.')
  try {
    return (await parse(sql)) as Parsed
  } catch (e) {
    const err = e as { message?: string; sqlDetails?: { cursorPosition?: number } }
    const pos = err.sqlDetails?.cursorPosition
    const line = pos !== undefined ? sql.slice(0, pos).split('\n').length : undefined
    throw new SqlSyntaxError(`${capitalise(err.message ?? 'syntax error')}${line ? ` (line ${line})` : ''}.`, line)
  }
}

export async function analyze(sql: string, opts: Options = {}): Promise<Analysis> {
  return analyzeParsed(sql, await parseSql(sql), opts)
}

function capitalise(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1)
}
