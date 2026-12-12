import type { LockMode } from '@lockstep/core'

/** Mirrors the server's Rehearsal type. */
export interface Step {
  index: number
  status: 'ok' | 'error' | 'skipped' | 'not-run'
  label: string
  ms?: number
  locks: { table: string; mode: LockMode }[]
  rewritten: string[]
  message?: string
}

export interface Rehearsal {
  postgres: string
  setup: Step[]
  migration: Step[]
  ms: number
}

export class RehearsalError extends Error {
  readonly phase?: 'setup' | 'migration'
  readonly statement?: number
  constructor(message: string, phase?: 'setup' | 'migration', statement?: number) {
    super(message)
    this.phase = phase
    this.statement = statement
  }
}

const API = (import.meta.env.VITE_LOCKSTEP_API as string | undefined) ?? ''

export async function requestRehearsal(setup: string, migration: string, signal?: AbortSignal): Promise<Rehearsal> {
  let res: Response
  try {
    res = await fetch(`${API}/api/rehearsals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ setup, migration }),
      signal,
    })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new RehearsalError('Could not reach the rehearsal sandbox. If it has been idle it takes about a minute to wake: try again shortly.')
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new RehearsalError(body.error ?? `The sandbox answered ${res.status}.`, body.phase, body.statement)
  return body as Rehearsal
}
