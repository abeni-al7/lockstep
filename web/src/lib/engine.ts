import { analyze, loadParser, type Analysis, type Catalog, type TransactionMode } from '@lockstep/core'

let ready: Promise<void> | null = null

/** Waits for Postgres's parser. libpg-query starts fetching its WebAssembly
 * (about 1.7 MB, 330 KB compressed) from ./libpg-query.wasm as soon as it is
 * imported; the build copies the file there (scripts/copy-wasm.mjs). */
export function loadEngine(): Promise<void> {
  ready ??= loadParser()
  return ready
}

export interface Settings {
  version: number
  transaction: TransactionMode
}

export async function run(sql: string, settings: Settings, catalog?: Catalog): Promise<Analysis> {
  await loadEngine()
  return analyze(sql, { version: settings.version, transaction: settings.transaction, catalog })
}
