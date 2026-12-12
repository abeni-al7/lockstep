# Product

<!-- impeccable:product-schema 1 -->

> Inferred from the owner's brief ("use the default choices"); no interview was run. Facts marked (inferred) are open to correction.

## Platform

web

## Stack

delegated: TypeScript throughout. Analysis core runs in the browser and the CLI (Postgres's own parser, libpg_query, compiled to WebAssembly). React + Vite frontend. A small Node (Hono) service runs rehearsals against a sandbox Postgres. Chosen so analysis works offline and needs no server.

## Users

Backend engineers writing database migrations, and the reviewers approving them in a pull request. Also the tech lead deciding whether a change needs a maintenance window. They know SQL well; most do not remember which of eight Postgres lock modes each ALTER TABLE form takes. (inferred)

## Product Purpose

Lockstep shows what a Postgres migration will do to production traffic before it runs: which tables it locks, whether reads or only writes stop, for how long, and whether the table is rewritten. It explains each risk and gives the safe rewrite, and it can rehearse the migration against a real Postgres to prove its claims. Success: a reviewer pastes a migration and, within a minute, knows whether it is safe to merge, and if not, what to change.

## Positioning

Linters such as squawk report rule names. Lockstep shows the consequence on a timeline (which tables go read-only or offline, from which statement to which) and verifies its lock model against Postgres 17 and 18 in its own test suite. The rehearsal shows the real pg_locks next to the prediction.

## Operating Context

Opened in a browser tab during code review, next to the pull request. Pasted SQL from Rails, Django, Prisma, Flyway or hand-written files. Often screenshotted into the PR conversation. Also run in CI as `lockstep check`.

## Capabilities and Constraints

- Static analysis is local: SQL never leaves the browser unless the user rehearses.
- Rehearsal runs in a disposable sandbox, never against the user's database.
- Optional catalog snapshot (sizes and column types) pasted by the user; no data.
- Gemini "safer plan" uses the user's own key, sent from the browser.
- Postgres 13 to 18.

## Evidence on Hand

No users or testimonials. Examples must be realistic migrations; the rehearsal results shown in demos are real output from the sandbox.

## Product Principles

1. Say what happens to traffic, in plain words, before naming lock modes.
2. Every claim can be checked: rehearse it, or read the Postgres rule it comes from.
3. A finding always comes with the change that fixes it.
4. Never touch the user's database.

## Accessibility & Inclusion

WCAG 2.2 AA. Lock impact on the timeline is never colour-only: pattern and text label carry it too. Full keyboard use, including the editor.
