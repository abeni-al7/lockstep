# 6. Run rehearsals as a role that owns nothing

Status: accepted

## Context

Even with an allow-list, the database connection should not be able to do more than a rehearsal needs. The default role a hosted Postgres gives you can usually create roles and read every database.

## Decision

The server connects as `lockstep_sandbox`, created by docs/sandbox.sql: no superuser, no `CREATEDB`, no `CREATEROLE`, no inherited rights, at most 6 connections. It may connect to one database and create schemas in it. `PUBLIC` loses all rights on the `public` schema. The role's defaults set a 5 second statement timeout, a 20 second idle-in-transaction timeout and an empty `search_path`. The sandbox is a separate Neon project with no other data in it.

## Consequences

- A statement that escaped the guard could still only touch schemas this role created.
- Creating the role needs the project owner, once, by hand. The Neon API's role creation is not used, because it adds the role to `neon_superuser`.
