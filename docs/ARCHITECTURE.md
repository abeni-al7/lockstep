# Lockstep architecture

Lockstep has three parts. Only the rehearsal needs a server.

```
browser (web/)                                    rehearsal server (server/)
  editor, margin, findings                          POST /api/rehearsals
  @lockstep/core  -- static analysis, offline        guard.ts    allow-lists, one statement each
  libpg_query.wasm -- Postgres's own parser          rehearse.ts private schema, always rolled back
        |                                             queue of 1, 20 runs/hour per client
        |  setup + migration (JSON, 64 KB each)            |
        +----------------------------------------->        v
                                                    sandbox Postgres (Neon), lockstep_sandbox role
  Gemini (user's key) <---- browser calls it directly; Lockstep never sees the key

CLI (core/src/cli.ts): lockstep check migrations/*.sql, same analysis, exit code for CI
```

## core: the analysis

`@lockstep/core` is plain TypeScript with one dependency, libpg-query (Postgres 18's parser compiled to WebAssembly). The same code runs in the browser, in the CLI and in the server's guard.

1. `parseSql` turns the file into Postgres's own parse tree. Statement offsets are UTF-8 byte offsets, so text and line numbers are cut with a TextEncoder, not string indexes.
2. `classify` (statements.ts) looks at one statement and returns its `Effect`: the locks it takes and in which mode, the work it does while holding them (rewrite, scan, index build, row changes), the tables it creates, whether it can run inside a transaction, and any risks visible from the statement alone. Each risk carries a plain-English title, the consequence, and a safer rewrite generated from the statement's own text.
3. `analyzeParsed` (analyze.ts) adds what only the whole file shows. It decides which statements share a transaction, then builds one lane per table: stretches of statements during which that table is locked, since a lock is held until its transaction ends. Cross-statement findings come from those lanes: a lock held while some other statement does slow work, or strong locks taken with no `lock_timeout` set.
4. With an optional catalog (names, row counts, sizes and column types from a query the user runs), findings on small tables are downgraded and slow statements get a rough duration range.

The eight lock modes and their conflict table live in locks.ts. "Impact" reduces a mode to what an application notices: blocks reads (conflicts with ACCESS SHARE), blocks writes (conflicts with ROW EXCLUSIVE), blocks only other schema changes, or nothing.

## web: the reviewer's page

A Vite and React app with no state on any server. It analyses on every edit (debounced by 120 ms; parsing a few hundred lines takes a few milliseconds). The draft, settings and pasted catalog live in localStorage. A share link carries the SQL compressed in the URL hash, which browsers never send to a server.

The main view is the editor with a margin to its right: one column per table, with a bracket from the statement that takes a lock to the one that releases it. The bracket's shape says what it blocks (solid for reads and writes, hatched for writes, thin for schema changes only), so colour is never the only signal. After a rehearsal, a diamond on each bracket shows whether the sandbox took the predicted lock.

## server: the rehearsal

`POST /api/rehearsals` takes `{ setup, migration }`. The guard re-parses both, rejects anything outside an allow-list of statement types and functions, and caps the count at 80. The runner then:

1. creates a private schema `r_<time>_<random>` and commits the setup inside it, with `search_path` pinned to that schema;
2. runs the migration one statement at a time inside a single transaction, with a 3 second statement timeout, a 2 second lock timeout and a 20 second budget for the whole run;
3. after each statement, reads `pg_locks` for its own backend and `pg_relation_filenode` for every table in the schema, and reports locks that statement added and tables whose file changed (rewrites);
4. rolls the transaction back and drops the schema in a `finally`. A janitor drops any `r_` schema older than 15 minutes, in case the process died mid-run.

Only one rehearsal runs at a time; eight more may wait, then the server answers 503. Each client gets 20 an hour.

## Tests

- core: 24 unit tests over the rules and the CLI.
- server: guard, HTTP layer, the runner, and the agreement suite, which runs 47 migrations against a real Postgres in Docker and fails if any predicted lock or rewrite differs from what Postgres did. It passes on Postgres 17 and 18.
- web: model, share links and Gemini helpers.

## Decisions

See [adr/](adr/). Each record is short: the situation, what was chosen, and what it costs.
