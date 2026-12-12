import type { LockMode, Impact } from '@lockstep/core'

export const MODE_SHORT: Record<LockMode, string> = {
  'ACCESS SHARE': 'AS',
  'ROW SHARE': 'RS',
  'ROW EXCLUSIVE': 'RX',
  'SHARE UPDATE EXCLUSIVE': 'SUX',
  SHARE: 'S',
  'SHARE ROW EXCLUSIVE': 'SRX',
  EXCLUSIVE: 'X',
  'ACCESS EXCLUSIVE': 'AX',
}

export const IMPACT_WORD: Record<Impact, string> = {
  reads: 'Offline',
  writes: 'Read-only',
  ddl: 'Schema changes wait',
  none: 'Unaffected',
}

export function range(from: number, to: number): string {
  return from === to ? `statement ${from + 1}` : `statements ${from + 1}–${to + 1}`
}

export function duration(seconds: number): string {
  if (seconds < 1) return 'under a second'
  if (seconds < 90) return `${Math.round(seconds)} s`
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`
  return `${(seconds / 3600).toFixed(1)} h`
}

export function durationRange([lo, hi]: [number, number]): string {
  const a = duration(lo)
  const b = duration(hi)
  return a === b ? `about ${a}` : `${a} to ${b}`
}

export function bytes(n: number): string {
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024
    i++
  }
  return `${n < 10 && i ? n.toFixed(1) : Math.round(n)} ${u[i]}`
}

export function count(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`
  return n.toLocaleString('en')
}

export function short(table: string): string {
  return table.includes('.') ? table.slice(table.lastIndexOf('.') + 1) : table
}
