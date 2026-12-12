# 2. Check the lock model against a real Postgres

Status: accepted

## Context

The rules that map each statement to lock modes come from the Postgres documentation and source. Those are easy to misread: `ALTER TABLE ... ADD FOREIGN KEY` locks both tables, `REFRESH MATERIALIZED VIEW CONCURRENTLY` takes EXCLUSIVE and does not rewrite, `ALTER COLUMN TYPE` from `varchar(200)` to `varchar(500)` does not rewrite at all. A wrong rule is worse than no rule, because people trust it.

## Decision

An agreement suite (server/test/agreement.test.ts) runs 47 migrations through the real rehearsal runner against Postgres in Docker. For each one it compares the strongest lock Lockstep predicts per table with what `pg_locks` showed, and the predicted rewrites with the tables whose `relfilenode` changed. It runs on Postgres 17 by default and on 18 with `LOCKSTEP_TEST_IMAGE`.

## Consequences

- Every rule has at least one case that proves it against a server. While building it caught two wrong predictions (`REFRESH ... CONCURRENTLY` modelled as a rewrite, and locks after a rename reported under the new name).
- TRUNCATE is excluded from the rewrite comparison: it swaps the file without rewriting rows, which is not what "rewrite" means to a reviewer.
- The suite needs Docker. `LOCKSTEP_SKIP_PG=1` skips it for quick runs.
