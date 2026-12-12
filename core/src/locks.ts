/** Postgres table-level lock modes, weakest first. The numbers follow the
 * order in the Postgres documentation, so a larger number is never weaker. */
export const MODES = [
  'ACCESS SHARE',
  'ROW SHARE',
  'ROW EXCLUSIVE',
  'SHARE UPDATE EXCLUSIVE',
  'SHARE',
  'SHARE ROW EXCLUSIVE',
  'EXCLUSIVE',
  'ACCESS EXCLUSIVE',
] as const

export type LockMode = (typeof MODES)[number]

/** Which modes each mode conflicts with (table 13.2 of the manual). */
const CONFLICTS: Record<LockMode, readonly LockMode[]> = {
  'ACCESS SHARE': ['ACCESS EXCLUSIVE'],
  'ROW SHARE': ['EXCLUSIVE', 'ACCESS EXCLUSIVE'],
  'ROW EXCLUSIVE': ['SHARE', 'SHARE ROW EXCLUSIVE', 'EXCLUSIVE', 'ACCESS EXCLUSIVE'],
  'SHARE UPDATE EXCLUSIVE': ['SHARE UPDATE EXCLUSIVE', 'SHARE', 'SHARE ROW EXCLUSIVE', 'EXCLUSIVE', 'ACCESS EXCLUSIVE'],
  SHARE: ['ROW EXCLUSIVE', 'SHARE UPDATE EXCLUSIVE', 'SHARE ROW EXCLUSIVE', 'EXCLUSIVE', 'ACCESS EXCLUSIVE'],
  'SHARE ROW EXCLUSIVE': ['ROW EXCLUSIVE', 'SHARE UPDATE EXCLUSIVE', 'SHARE', 'SHARE ROW EXCLUSIVE', 'EXCLUSIVE', 'ACCESS EXCLUSIVE'],
  EXCLUSIVE: ['ROW SHARE', 'ROW EXCLUSIVE', 'SHARE UPDATE EXCLUSIVE', 'SHARE', 'SHARE ROW EXCLUSIVE', 'EXCLUSIVE', 'ACCESS EXCLUSIVE'],
  'ACCESS EXCLUSIVE': MODES,
}

export function conflicts(a: LockMode, b: LockMode): boolean {
  return CONFLICTS[a].includes(b)
}

export function rank(m: LockMode): number {
  return MODES.indexOf(m)
}

export function strongest(a: LockMode, b: LockMode): LockMode {
  return rank(a) >= rank(b) ? a : b
}

/** What application traffic a lock stops, from the point of view of someone
 * running the service: plain SELECTs take ACCESS SHARE, and INSERT, UPDATE
 * and DELETE take ROW EXCLUSIVE. */
export type Impact = 'reads' | 'writes' | 'ddl' | 'none'

export function impact(m: LockMode): Impact {
  if (conflicts(m, 'ACCESS SHARE')) return 'reads'
  if (conflicts(m, 'ROW EXCLUSIVE')) return 'writes'
  if (conflicts(m, 'SHARE UPDATE EXCLUSIVE')) return 'ddl'
  return 'none'
}

export const IMPACT_TEXT: Record<Impact, string> = {
  reads: 'Blocks reads and writes',
  writes: 'Blocks writes',
  ddl: 'Blocks other schema changes and vacuum',
  none: 'Blocks nothing your app does',
}
