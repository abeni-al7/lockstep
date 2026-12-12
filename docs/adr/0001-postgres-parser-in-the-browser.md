# 1. Parse with Postgres's own parser, in the browser

Status: accepted

## Context

Migrations use every corner of Postgres syntax: dollar quoting, `DO` blocks, partition clauses, `USING` expressions in type changes. A hand-written parser or a generic SQL parser gets some of these wrong, and a wrong parse means a wrong lock prediction. People also paste migrations for systems they cannot share, so sending SQL to a server for analysis is a reason not to use the tool.

## Decision

Use libpg-query, which is the parser from the Postgres 18 source compiled to WebAssembly. The analysis runs wherever the page runs. In the browser the library fetches its 1.7 MB WebAssembly file (330 KB compressed) from `/libpg-query.wasm` as soon as it is imported; the build copies the file there rather than bundling a second copy.

## Consequences

- Any SQL Postgres 18 accepts is parsed exactly as Postgres parses it. Older-version differences are handled in the rules, not the parser.
- The page needs `'wasm-unsafe-eval'` in its Content Security Policy.
- The first visit downloads the parser; after that the browser caches it.
- The parse tree follows Postgres's internal structures, which change between major versions. Upgrading libpg-query means rerunning the agreement suite (ADR 2).
