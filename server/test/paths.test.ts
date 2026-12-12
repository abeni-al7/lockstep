import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { insideDir } from '../src/paths.ts'

describe('insideDir', () => {
  const dir = '/srv/web/dist'
  it('accepts files below the directory', () => {
    expect(insideDir(dir, join(dir, 'index.html'))).toBe(true)
    expect(insideDir(dir, join(dir, 'assets/a.js'))).toBe(true)
  })
  it('rejects siblings that share the prefix, and parents', () => {
    expect(insideDir(dir, join(dir, '../dist-old/secret'))).toBe(false)
    expect(insideDir(dir, join(dir, '../../etc/passwd'))).toBe(false)
  })
})
