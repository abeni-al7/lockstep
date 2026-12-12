# Lockstep: spec

## Problem

Most production incidents caused by a database migration aren't caused by wrong SQL. The SQL is fine; it just took a lock nobody thought about. `ALTER TABLE orders ADD CONSTRAINT ... FOREIGN KEY` looks harmless in review, but it blocks every write to both tables while it scans `orders`. `CREATE INDEX` without `CONCURRENTLY` stops all inserts. An `ALTER COLUMN TYPE` rewrites the table under an `ACCESS EXCLUSIVE` lock, so even reads queue up behind it, and so does every request after them.

Reviewers are expected to remember which of roughly forty `ALTER TABLE` forms take which of eight lock modes, whether they rewrite the table, and how that changes between Postgres versions. Few people do. Linters such as squawk catch some patterns, but they report rule names, not what will actually happen to traffic, and nobody checks them against a real server.

## Who it's for

Backend engineers writing migrations, and the reviewers approving them. Also the tech lead who has to decide whether a migration needs a maintenance window.

## What Lockstep does

1. **Analyse.** Paste or drop a migration (plain SQL, any framework's output). Lockstep parses it with Postgres's own parser (libpg_query, compiled to WebAssembly, so nothing leaves the browser) and works out, for every statement:
   - which tables it locks and in which mode,
   - what that blocks: reads, writes, or only other DDL,
   - whether it rewrites the table or scans it,
   - how long the lock is held. Locks last until the transaction commits, so a fast `ALTER` followed by a slow backfill in the same transaction holds its lock for the whole backfill.
2. **Timeline.** One lane per table, statements left to right, each bar coloured by what traffic it blocks. This is the core view: you see at a glance that `users` is closed to writes from statement 2 to the end.
3. **Findings with fixes.** Each risky pattern explains the consequence in plain words and shows the safe rewrite (for example `CREATE INDEX CONCURRENTLY`, `NOT VALID` then `VALIDATE`, batched backfills, `SET lock_timeout`).
4. **Table sizes (optional).** Paste the output of a provided catalog query. Findings on large tables get louder, and rewrites get an estimated duration range.
5. **Rehearse.** Run the migration for real inside a transaction that is always rolled back. After each statement Lockstep reads `pg_locks` and the table's `relfilenode` and reports the locks actually held and whether the table was really rewritten, next to its prediction. Rehearsal runs against a disposable sandbox (local Docker Postgres, or the hosted sandbox on Neon), never against your database.
6. **Safer plan (optional, Gemini, your key).** Drafts a rewritten migration split into transactional and non-transactional steps. The draft goes straight back into the analyser, so its claims get checked too.
7. **CI.** `lockstep check migrations/*.sql` prints the findings and exits non-zero when a finding is at or above a chosen severity.

## Requirements

- Static analysis works offline, in the browser and in the CLI, with no server.
- Lock rules cover Postgres 13 to 18. Where behaviour changed between versions, the rule says from which version it applies, and the user can pick a target version.
- The lock model is tested against a real Postgres: an integration suite rehearses every rule's example and fails if the predicted locks differ from `pg_locks`.
- The hosted rehearsal must not let a visitor affect other visitors or the host: allow-listed statement types only, one statement per protocol message, short statement and lock timeouts, a role that owns nothing outside the sandbox schema, per-client rate limits.
- No account, no stored migrations. Pasted SQL is kept in the browser only (localStorage draft).

## Non-goals

- Running migrations against a real database.
- Other databases (MySQL, SQLite).
- Detecting application-level breakage (code still reading a dropped column). Lockstep flags renames and drops as needing a coordinated deploy, but can't see your code.

## Definitions

| Term | Meaning |
|---|---|
| Blocks reads | Lock conflicts with `ACCESS SHARE`, which every `SELECT` takes. Only `ACCESS EXCLUSIVE` does this. |
| Blocks writes | Lock conflicts with `ROW EXCLUSIVE`, which `INSERT`, `UPDATE` and `DELETE` take: `SHARE`, `SHARE ROW EXCLUSIVE`, `EXCLUSIVE`, `ACCESS EXCLUSIVE`. |
| Rewrite | Postgres writes a new copy of the table (its `relfilenode` changes). Time grows with table size. |
| Scan | Postgres reads the whole table to validate something, under the lock, without rewriting it. |
| Held until | The last statement of the transaction the lock was taken in. Locks are never released early. |

## Success criteria

- The six classic incidents (blocking index build, FK validation, type change rewrite, volatile default, `SET NOT NULL` scan, lock queue without `lock_timeout`) are all flagged with the right lock mode, and the rehearsal confirms each one.
- A reviewer who has never heard of lock modes can tell from the timeline which tables go read-only or offline, and for how long.
