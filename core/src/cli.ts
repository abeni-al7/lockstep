#!/usr/bin/env node
// lockstep check [--fail-on high|medium|low] [--catalog catalog.json] [--pg 17] [--transaction auto|single|none] files...
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import type { Severity } from './statements.ts'
import { analyze, parseCatalog, IMPACT_TEXT, SqlSyntaxError } from './index.ts'

const RANK: Record<Severity, number> = { high: 3, medium: 2, low: 1 }

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      'fail-on': { type: 'string', default: 'high' },
      catalog: { type: 'string' },
      pg: { type: 'string' },
      transaction: { type: 'string', default: 'auto' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const [cmd, ...files] = positionals
  if (values.help || cmd !== 'check' || files.length === 0) {
    process.stdout.write('Usage: lockstep check [--fail-on high|medium|low] [--catalog catalog.json] [--pg 13-18] [--transaction auto|single|none] <migration.sql>...\n')
    return cmd === 'check' || values.help ? 0 : 2
  }
  const failOn = values['fail-on'] as Severity
  if (!(failOn in RANK)) throw new Error('--fail-on must be high, medium or low')
  const transaction = values.transaction as 'auto' | 'single' | 'none'
  if (!['auto', 'single', 'none'].includes(transaction)) throw new Error('--transaction must be auto, single or none')
  const catalog = values.catalog ? parseCatalog(readFileSync(values.catalog, 'utf8')) : undefined
  const version = values.pg ? Number(values.pg) : undefined

  let worst = 0
  for (const file of files) {
    const sql = readFileSync(file, 'utf8')
    let a
    try {
      a = await analyze(sql, { catalog, version, transaction })
    } catch (e) {
      if (e instanceof SqlSyntaxError) {
        process.stdout.write(`${file}${e.line ? `:${e.line}` : ''}: ${e.message}\n`)
        worst = Math.max(worst, RANK.high)
        continue
      }
      throw e
    }
    for (const f of a.findings) {
      const s = a.statements[f.statement]!
      worst = Math.max(worst, RANK[f.severity])
      process.stdout.write(`${file}:${s.line}: ${f.severity}: ${f.title} [${f.rule}]\n`)
      if (f.note) process.stdout.write(`  ${f.note}\n`)
    }
    for (const l of a.lanes) {
      if (l.fresh) continue
      for (const level of ['reads', 'writes'] as const) {
        const segs = l.segments.filter((s) => s.impact === level)
        if (!segs.length) continue
        const from = Math.min(...segs.map((s) => s.from)) + 1
        const to = Math.max(...segs.map((s) => s.to)) + 1
        process.stdout.write(`${file}: ${l.table}: ${IMPACT_TEXT[level].toLowerCase()} ${from === to ? `during statement ${from}` : `from statement ${from} to ${to}`}\n`)
      }
    }
  }
  return worst >= RANK[failOn] ? 1 : 0
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: Error) => {
    process.stderr.write(`lockstep: ${e.message}\n`)
    process.exit(2)
  },
)
