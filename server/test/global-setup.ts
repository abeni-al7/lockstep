import type { TestProject } from 'vitest/node'
import { startPostgres } from './pg.ts'

declare module 'vitest' {
  export interface ProvidedContext {
    sandboxUrl: string
  }
}

/** One Postgres for every database test file. */
export default async function setup(project: TestProject) {
  if (process.env.LOCKSTEP_SKIP_PG) return
  const pg = await startPostgres()
  project.provide('sandboxUrl', pg.sandboxUrl)
  return () => pg.stop()
}
