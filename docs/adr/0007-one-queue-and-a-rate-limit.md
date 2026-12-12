# 7. One rehearsal at a time, and a per-client limit

Status: accepted

## Context

The hosted sandbox is a small free-tier Postgres. Two rehearsals at once would compete for locks and memory, and a script could fill the queue for everyone.

## Decision

The server runs one rehearsal at a time with up to eight waiting; beyond that it answers 503. Each client may start 20 rehearsals an hour (429 with `Retry-After`). The client is identified by the `True-Client-IP` header that Render's edge sets, or else the last `X-Forwarded-For` hop, never the first, which the caller controls. Requests are capped at 64 KB per box, and only origins in `ALLOWED_ORIGINS` may call the API from a browser.

## Consequences

- A burst of visitors waits a few seconds rather than slowing everyone down.
- Behind a different proxy the client address logic must be revisited, or the limit becomes per-proxy.
