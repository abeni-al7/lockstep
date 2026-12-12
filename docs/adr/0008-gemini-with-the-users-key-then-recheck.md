# 8. Safer plan: Gemini with the user's key, checked by Lockstep

Status: accepted

## Context

Rewriting a migration safely is a judgement call that a language model can draft well. A server-side key would cost money per visitor and mean storing a secret. Model output about Postgres locking is also often wrong in confident ways: in testing, a first prompt produced a backfill for a constant default (unnecessary since Postgres 11), a broken batching loop, an index build left in a comment, and the claim that widening a varchar rewrites the table.

## Decision

The user pastes their own Gemini key. It stays in sessionStorage, or localStorage if they tick "Remember on this device", and the browser calls Google directly. The prompt lists the findings and states the Postgres facts the model got wrong, and forbids commenting statements out and `DO` loops. The SQL block in the answer is run back through the same analysis, and the page shows the original and the plan side by side: headline and number of high-risk findings. Opening the plan in the editor keeps the original one click away.

## Consequences

- No per-visitor cost and no secret in Lockstep's infrastructure.
- With the facts in the prompt, the plan for the "Risky release" example went from 7 high-risk findings to 1 (the type change that cannot be made safe).
- The check catches lock problems in the plan, not whether it reaches the same schema. The page says to read it before use.
