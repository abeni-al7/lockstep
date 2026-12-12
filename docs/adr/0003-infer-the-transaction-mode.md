# 3. Infer how the migration tool wraps the file

Status: accepted

## Context

How long a lock is held depends on the transaction it was taken in, and that depends on the migration tool, not the file. Rails, Django, Flyway and most others wrap each file in one transaction; some do not; `CREATE INDEX CONCURRENTLY` cannot run inside one at all. Asking the user every time adds friction, but guessing silently can understate a lock by minutes.

## Decision

The default, "As written", follows explicit `BEGIN`/`COMMIT` when the file has them. Otherwise it treats the file as one transaction, unless a statement cannot run in one, in which case every statement commits on its own. The user can override this with the Runs select or `--transaction` in the CLI. The chosen mode is always shown next to the headline.

## Consequences

- The common case (a framework wrapping the file) is right without any setting.
- A file mixing `CONCURRENTLY` with other statements is reported with a finding, since no tool can run it in one transaction.
- The rehearsal always runs the migration in one rolled-back transaction, so in "Statement by statement" mode it will show locks still held that a real run would have released. The Rehearsal tab compares the locks each statement adds, which is the same in both modes.
