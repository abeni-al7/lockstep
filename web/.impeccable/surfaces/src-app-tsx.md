---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: []
---

Scope: the Lockstep app (one page: migration editor with its lock margin, findings, rehearsal, Gemini plan). Mode: Operate.
Audience: backend engineers and reviewers during code review. Task: paste a migration, see which tables stop taking reads or writes and for how long, apply the fixes, optionally rehearse against a sandbox Postgres.
Constraints: static analysis in the browser; light theme (daylight desk, PR open beside it); WCAG 2.2 AA; lock impact never colour-only; keyboard-first editor.
Decision: owner said "use the default choices"; the assigned roll was taken without a decision page. Challengers judged in-thread, all declined on audience identification and product clarity; each lent one discipline (raises below).
Adaptation: the rail's Catalog button became a fourth tab, "Table sizes". The catalog needs the query shown with a copy button, a paste area and a table of what was loaded, which is a panel, not a button. The rail carries Copy link in its place.

## Direction contract

THESIS: A migration read as a stage manager's prompt book: statements are cues, tables are departments, and a lock is a bracket in the margin from GO to release. Refuses the dark IDE costume and the linter's flat list of rule names.

OWN-WORLD: White prompt-book page, graphite ink, a faint red margin rule; stage-black top rail. Impact colours from cue lights: red solid bracket blocks reads and writes, amber hatched bracket blocks writes, pale work-light blue thin bracket blocks only DDL. Courier Prime for SQL (screenplay typewriter), Schibsted Grotesk for interface text.

STORY: The reviewer sees which tables go offline or read-only and from which statement to which, reads each finding with its fix, rehearses to see the real pg_locks match, and leaves knowing whether to merge.

FIRST VIEWPORT: Black rail: wordmark, example menu, Postgres version select, transaction select, Catalog button, Rehearse primary. Summary line of tables and what they lose. Left ~60%: editor with cue numbers in the gutter and one margin column per table drawing lock brackets aligned to editor lines. Right ~40%: tabs Findings, Rehearsal, Safer plan.

FORM: assigned direction, position 7 of 7 on my grounded list (theatre prompt book and cue sheet). seed:3eab83aaaef280b7. Signature move: lock brackets in the prompt-book margin, live as you type, with GO ticks naming the lock mode. Raise from design annual: the margin grid is built only of 1px hairlines. Raise from transit map: brackets run straight, labels keep one size. Raise from orienteering map: the analysis layer never edits the script; one reserved colour for the statement under the cursor. Raise from botanical folio: prediction and rehearsal sit in the same registration. Raise from split-flap board: table columns never move between analysis and rehearsal.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
