# 9. Draw locks in the editor's margin, not in a separate timeline

Status: accepted

## Context

The spec described a horizontal timeline: one lane per table, statements left to right. In use, that meant looking back and forth between the chart and the SQL to work out which statement a bar belonged to.

## Decision

The locks are drawn in a margin to the right of the editor, one narrow column per table. Each lock is a bracket from the line of the statement that takes it to the end of the statement where its transaction ends, with the mode written at each statement that takes it. Back-to-back stretches with the same effect are joined into one bracket. The headline distinguishes a table blocked while real work runs (a rewrite, scan, index build or row changes) from one blocked only for a catalog update.

## Consequences

- The bracket lines up with the SQL that causes it, and moves as you type.
- More than about eight tables makes the margin wide; the editor then scrolls sideways.
- Statement-level timing is not shown to scale. Durations appear in the findings when table sizes are known.
