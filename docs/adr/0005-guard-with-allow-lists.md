# 5. Accept only allow-listed statements and functions

Status: accepted

## Context

The hosted sandbox runs SQL from anyone on the internet. Postgres has many ways to reach outside a schema: `COPY ... PROGRAM`, `dblink`, large objects, `pg_read_file`, `SET ROLE`, schema-qualified names, `DO` blocks that build SQL at run time.

## Decision

Before anything runs, guard.ts parses both boxes with the same parser and rejects the request unless every statement is one of an allow-listed set of types. The setup box takes table, index, sequence, type, view and trigger DDL plus `INSERT`, `UPDATE` and `DELETE` for test data. The migration box adds drops, renames, `TRUNCATE`, `REFRESH MATERIALIZED VIEW`, `REINDEX`, `LOCK`, `CLUSTER` and transaction statements. Every function call must be on a list of about 80 (`generate_series`, `now`, `gen_random_uuid`, `md5`, string, date and math basics, aggregates). Schema-qualified names are rejected. Only `SET lock_timeout` and `SET statement_timeout` are accepted, and they are skipped along with `BEGIN` and `COMMIT`, because the runner controls the transaction and the timeouts. Each statement is re-parsed alone to make sure it is exactly one statement before it is sent, and at most 80 are accepted per box.

## Consequences

- Real migrations that use `DO` blocks or extension functions cannot be rehearsed on the hosted sandbox. They are still analysed.
- The allow-list is defence in depth. The role (ADR 6) and the timeouts limit damage even if a statement slips through.
