# 4. Rehearse in a private schema, always rolled back

Status: accepted

## Context

Prediction is only as good as the rules. Running the migration for real is the strongest evidence, but it must not touch anything real and must not let one visitor see or affect another's tables on the hosted sandbox.

## Decision

Each rehearsal gets its own schema, named `r_<base36 time>_<12 random hex>`. The setup is committed inside it so the tables exist. The migration then runs one statement at a time in a transaction that is always rolled back. After each statement the runner reads `pg_locks` for its own process, limited to tables, partitioned tables and materialized views in its schema, and `pg_relation_filenode` for each table. It reports locks keyed by table oid, under the name the table had before the statement, so a rename still shows on the right table. The schema is dropped in a `finally`, and a janitor removes any left over after 15 minutes.

## Consequences

- Visitors cannot reach each other's schemas by name: names are random, and the role cannot list or use schemas it did not create (ADR 6).
- Statements that cannot run in a transaction (`CONCURRENTLY`, `VACUUM`) are skipped and marked "modelled, not rehearsed".
- A lock the transaction already holds adds no row to `pg_locks`, so a later statement that takes the same mode shows nothing new. The comparison treats that as agreement.
