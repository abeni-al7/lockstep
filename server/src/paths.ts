import { sep } from 'node:path'

/** True when `file` is `dir` itself or below it. A bare prefix check would
 * also accept a sibling such as dist-old next to dist. Both paths must
 * already be absolute and normalised. */
export function insideDir(dir: string, file: string): boolean {
  return file === dir || file.startsWith(dir.endsWith(sep) ? dir : dir + sep)
}
