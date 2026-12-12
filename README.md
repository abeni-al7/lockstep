# Lockstep

Lockstep shows what a Postgres migration will do to live traffic before you merge it: which tables stop taking reads or writes, from which statement to which, and how to write the same change so it doesn't.

Most migration incidents aren't caused by wrong SQL. The SQL is fine; it just took a lock nobody thought about. `ADD FOREIGN KEY` blocks writes to both tables while it checks every row. `CREATE INDEX` without `CONCURRENTLY` stops every insert. And because locks are held until the transaction commits, a harmless `ADD COLUMN` at the top of a file keeps its table locked through whatever slow statement comes after it.

**Try it:** [lockstep-migrations.vercel.app](https://lockstep-migrations.vercel.app). Pick an example or paste your own migration.

![Lockstep: the migration on the left, one bracket per table lock in the margin, findings with fixes on the right](docs/media/lockstep-demo.gif)

[Full-quality demo video (mp4, 25 s)](docs/media/lockstep-demo.mp4)

## What it does

- **Locks in the margin.** Next to the SQL there is one column per table. Each lock is a bracket from the statement that takes it to the statement where its transaction ends. Solid red blocks reads and writes, hatched amber blocks writes, a thin blue line blocks only other schema changes. It redraws as you type.
- **Findings with fixes.** Each risky pattern says what happens to traffic in plain words and gives the safer version: `NOT VALID` then `VALIDATE`, `CONCURRENTLY`, a separate `SET DEFAULT` for a volatile default, `lock_timeout`, splitting slow work out of a transaction.
- **Rehearse for real.** The Rehearse button runs the migration on a real Postgres, one statement at a time, in a throwaway schema that is always rolled back. After each statement it reads `pg_locks` and each table's file number, and marks in the margin whether Postgres took the lock Lockstep predicted.
- **Table sizes.** Paste the output of a catalog query (names, row counts, sizes, column types; no data) and findings on small tables quieten down while slow statements get a duration estimate.
- **Safer plan.** With your own Gemini key, Lockstep asks for a rewrite that reaches the same schema with shorter locks, then runs the rewrite through the same analysis so you can see whether it really is safer.
- **CI.** The same analysis runs from the command line and fails the build on risky migrations.

Your SQL stays in your browser. The parser is Postgres's own, compiled to WebAssembly, so analysis works offline. Only the Rehearse button sends anything to a server, and only to the sandbox.

## Run it locally

Needs Node 22.18 or newer, and Docker for rehearsals.

```sh
npm install
npm run dev -w web          # the app on http://localhost:5173, analysis only
```

For rehearsals, start a Postgres and the server (it serves the built app too):

```sh
docker run -d --name lockstep-pg -p 127.0.0.1:5432:5432 -e POSTGRES_PASSWORD=dev postgres:17-alpine
docker exec -i lockstep-pg psql -U postgres -v password="'sandbox'" -v DBNAME=postgres < docs/sandbox.sql
npm run build -w web
SANDBOX_DATABASE_URL=postgres://lockstep_sandbox:sandbox@127.0.0.1:5432/postgres WEB_DIR=../web/dist npm start -w server
# open http://127.0.0.1:8787
```

## In CI

```sh
node core/src/cli.ts check --fail-on high migrations/*.sql
```

```
examples/risky.sql:3: high: Writes to orders and users stop while the foreign key is checked [fk-validation]
examples/risky.sql:3: high: users cannot be read or written while statement 2 scans orders [lock-held-during-work]
examples/risky.sql:5: high: Inserts, updates and deletes on orders wait for the index build [index-blocks-writes]
...
```

Options: `--pg 13-18` for the target version, `--transaction auto|single|none` for how your tool runs the file, `--catalog catalog.json` for table sizes. The exit code is 1 when any finding reaches `--fail-on`.

## How it's built

| Part | What | Where |
|---|---|---|
| core | Parser (libpg_query WASM), lock rules for table, index, constraint, trigger and view DDL, transaction and lane model, CLI | `core/` |
| web | Vite and React app; analysis runs in the browser | `web/` |
| server | Hono API that rehearses migrations in a private schema on a sandbox Postgres | `server/` |

The lock rules are checked against a real Postgres: an agreement suite runs 47 migrations and fails if any predicted lock or rewrite differs from what Postgres did, on Postgres 17 and 18.

Hosted: the app on Vercel, the rehearsal API on Render (Docker), the sandbox database on Neon, connected as a role that can only create its own schemas.

- [Architecture](docs/ARCHITECTURE.md)
- [Decision records](docs/adr/): why the parser runs in the browser, how the model is verified, transaction-mode inference, the rehearsal's isolation, the guard, the sandbox role, rate limits, the Gemini check, and the margin.
- [Spec](docs/SPEC.md)

## Tests

```sh
npm test            # core, web, and server (server needs Docker; LOCKSTEP_SKIP_PG=1 skips Postgres)
```
