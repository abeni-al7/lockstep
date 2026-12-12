import type { Analysis } from '@lockstep/core'

export function planPrompt(sql: string, a: Analysis): string {
  const findings = a.findings.length
    ? a.findings
        .map((f) => `- Statement ${f.statement + 1} (${f.severity}): ${f.title}. ${f.detail}${f.fix ? `\n  Suggested fix:\n${indent(f.fix)}` : ''}`)
        .join('\n')
    : '- None.'
  const mode = a.transactionMode === 'explicit' ? 'with the BEGIN/COMMIT written in the file' : a.transactionMode === 'single' ? 'as one transaction' : 'with each statement committing on its own'
  return `You are a senior Postgres engineer reviewing a schema migration for a production database under live traffic.

Rewrite the migration so that it reaches exactly the same end state (same tables, columns, types, defaults, constraints and indexes) while holding strong locks for as little time as possible.

Rules:
- Target PostgreSQL ${a.version}. The migration tool runs the file ${mode}.
- Use only the tables and columns that appear in the migration. Do not invent schema.
- Prefer: SET lock_timeout before statements that take ACCESS EXCLUSIVE or SHARE locks; CREATE INDEX CONCURRENTLY; constraints added NOT VALID and validated in a separate statement; adding a nullable column and setting its default separately when the default is volatile; batched backfills.
- If any statement must run outside a transaction (CONCURRENTLY), put it outside any BEGIN/COMMIT and say so.
- Every statement of the original must still be there and run. Never comment a statement out.
- Do not write DO blocks, loops or COMMIT inside a statement. If a backfill should be batched, keep one plain UPDATE and say in the bullets that the application should run it in batches.

Postgres facts to rely on (do not contradict them):
- Since Postgres 11, ADD COLUMN with a constant default (even NOT NULL) only changes the catalog: no rewrite, no backfill needed. Leave such statements as they are.
- A volatile default (gen_random_uuid(), now() on some types, random()) does rewrite the table: add the column without it, then SET DEFAULT separately.
- Raising a varchar length limit, or varchar to text, does not rewrite the table or scan it. Lowering it or changing to an unrelated type does.
- If something cannot be made safe (for example a type change that rewrites the table), keep it and explain the trade-off rather than pretending.

Answer in this shape:
1. At most six short bullet points explaining what you changed and why, in plain English.
2. One fenced \`\`\`sql block containing the complete revised migration, ready to run.

The migration:
\`\`\`sql
${sql.trim()}
\`\`\`

What a static lock analysis found:
${findings}
`
}

function indent(s: string) {
  return s
    .split('\n')
    .map((l) => '    ' + l)
    .join('\n')
}
