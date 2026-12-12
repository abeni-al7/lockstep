---
name: Lockstep
description: A Postgres migration read as a stage manager's prompt book, with lock brackets in the margin.
colors:
  page: "#fbfbfa"
  page-2: "#f2f2f0"
  page-3: "#e9e9e6"
  ink: "#212126"
  ink-2: "#48484f"
  ink-3: "#66666f"
  hairline: "rgba(33, 33, 38, 0.12)"
  hairline-2: "rgba(33, 33, 38, 0.22)"
  margin-rule: "#e6aaa6"
  rail: "#1b1a20"
  rail-2: "#2a2930"
  rail-ink: "#eeedf1"
  rail-ink-2: "#aeacb8"
  cue-red: "#c8302b"
  cue-amber: "#dc9a12"
  cue-amber-ink: "#835500"
  cue-amber-tint: "#fdf3dc"
  work-blue: "#6d95c8"
  go: "#2c8549"
  go-tint: "#e5f2e8"
typography:
  headline:
    fontFamily: "Schibsted Grotesk Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 650
    lineHeight: 1.25
    letterSpacing: "-0.012em"
  title:
    fontFamily: "Schibsted Grotesk Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 620
    lineHeight: 1.35
  body:
    fontFamily: "Schibsted Grotesk Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Schibsted Grotesk Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 550
    lineHeight: 1.5
  caption:
    fontFamily: "Schibsted Grotesk Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.5
  script:
    fontFamily: "Courier Prime, ui-monospace, monospace"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "22px"
  script-block:
    fontFamily: "Courier Prime, ui-monospace, monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.55
  script-name:
    fontFamily: "Courier Prime, ui-monospace, monospace"
    fontSize: "0.75rem"
    fontWeight: 700
    lineHeight: 1.2
rounded:
  key: "1px"
  cue: "4px"
  control: "6px"
  empty: "8px"
  pill: "999px"
spacing:
  hair: "4px"
  xs: "8px"
  sm: "12px"
  md: "16px"
  lg: "20px"
  xl: "24px"
  editor-line: "22px"
  margin-column: "60px"
components:
  button:
    backgroundColor: "{colors.page}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "32px"
  button-hover:
    backgroundColor: "{colors.page-2}"
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.page}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "32px"
  button-primary-rail:
    backgroundColor: "{colors.rail-ink}"
    textColor: "{colors.rail}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "32px"
  button-quiet-rail:
    backgroundColor: "{colors.rail}"
    textColor: "{colors.rail-ink}"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "32px"
  select-rail:
    backgroundColor: "{colors.rail-2}"
    textColor: "{colors.rail-ink}"
    rounded: "{rounded.control}"
    padding: "0 28px 0 10px"
    height: "32px"
  input:
    backgroundColor: "{colors.page}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "8px 10px"
  tab:
    textColor: "{colors.ink-2}"
    typography: "{typography.label}"
    padding: "0 10px"
    height: "44px"
  tab-selected:
    textColor: "{colors.ink}"
  cue-box:
    backgroundColor: "{colors.page}"
    textColor: "{colors.ink}"
    typography: "{typography.caption}"
    rounded: "{rounded.cue}"
    height: "22px"
  cue-box-current:
    backgroundColor: "{colors.go}"
    textColor: "{colors.page}"
    rounded: "{rounded.cue}"
  order-table:
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "3px 10px 3px 6px"
  code-block:
    backgroundColor: "{colors.page-2}"
    textColor: "{colors.ink}"
    typography: "{typography.script-block}"
    rounded: "{rounded.control}"
    padding: "10px 12px"
---

# Design System: Lockstep

## Overview

**Creative North Star: "The Prompt Book"**

Lockstep reads a migration the way a stage manager reads a prompt book. Statements are cues, tables are departments, and a lock is a bracket ruled in the margin from the GO to the release. The page is white, the ink is graphite, a faint red rule separates the script from the margin, and a stage-black rail runs across the top like the wings. Everything on the page is drawn with 1px hairlines; the only filled shapes are the brackets themselves and the cue under the cursor.

Colour is a cue light, not decoration. Three impact colours tell you what a table loses, and each carries its own shape so nothing depends on hue: a solid red bar, an amber hatched bar, a thin blue line. One reserved green marks the statement under the cursor. Everything else, including how serious a finding is, is said in ink, weight and words. The surface is dense and calm, built for a reviewer with a pull request open beside it in daylight.

The world rejects the dark IDE costume and the linter's flat list of rule names. Prediction and rehearsal sit in the same registration, and table columns never move between the two.

**Key Characteristics:**
- Light prompt-book page, graphite ink, stage-black rail.
- Cue-light impact colours, each with its own fill pattern and width.
- One reserved GO green for the current statement.
- Hairline-ruled sheets and margins; no cards, no shadows.
- Courier Prime for anything that is script; Schibsted Grotesk for everything that is interface.

## Colors

A near-monochrome paper-and-graphite palette with three cue-light impact colours and one reserved go light.

### Primary
- **Graphite Ink** (`ink`): body text, headings, primary buttons on the page, focus rings, the selected-tab underline, the high-severity mark. The page's primary action colour is ink, not a hue.
- **Rail Ink** (`rail-ink`): text on the black rail and the fill of the rail's primary button (Rehearse).

### Secondary (impact cue lights)
- **Cue Red** (`cue-red`): a table that stops taking reads (and so writes too). Solid 10px bracket, solid key, red-bordered gutter cue.
- **Cue Amber** (`cue-amber`) with **Amber Tint** (`cue-amber-tint`): a table that stops taking writes. Always drawn hatched (2px amber stripes over the tint at 45 degrees) with a 1px amber stroke. Text that needs amber uses **Deep Amber** (`cue-amber-ink`) for contrast.
- **Work-Light Blue** (`work-blue`): only other schema changes wait. A thin 4px bracket, a 3px key.

### Tertiary
- **GO Green** (`go`) with **GO Tint** (`go-tint`): the statement under the cursor, and nothing else. Filled gutter cue, editor caret, tinted line band, the GO tick in the margin (2.5px), the filled sheet cue, and the underline on the current finding's title.

### Neutral
- **Page** (`page`): the prompt-book page; editor, rail-free surfaces, button and input fills.
- **Page Shade** (`page-2`): the side panel ground, code blocks, button hover.
- **Page Deep** (`page-3`): tab counts, disabled primary in panels, the syntax-error band.
- **Ink 2 / Ink 3** (`ink-2`, `ink-3`): secondary prose and meta; line numbers, hints, labels.
- **Hairline / Hairline 2** (`hairline`, `hairline-2`): every rule and border. The lighter one rules rows and columns; the heavier one borders controls and heads sheets.
- **Margin Rule** (`margin-rule`): the single faint red vertical rule between script and margin.
- **Stage Black / Rail Shade / Rail Ink 2** (`rail`, `rail-2`, `rail-ink-2`): the top rail, its selects, and its quiet labels. The toast uses the rail too.

### Named Rules
**The Cue Light Rule.** Red means reads stop, hatched amber means writes stop, thin blue means only schema changes wait. These three colours never mean anything else, and each always comes with its own shape and a text label.

**The One Green Rule.** GO green belongs only to the statement under the cursor. Never use it for success, safety, a passing rehearsal or a link.

**The Ink Severity Rule.** Severity is ink and weight, never colour: high is ink, 700 weight and a filled square; medium is ink, 600 weight and a half-filled square; low is secondary ink, regular weight and an open square.

## Typography

**Display Font:** none; the largest type is a 1.25rem headline.
**Body Font:** Schibsted Grotesk Variable (with ui-sans-serif, system-ui)
**Label/Mono Font:** Courier Prime (with ui-monospace)

**Character:** Courier Prime is the screenplay typewriter: SQL, table names, lock-mode ticks in the column heads and summary. Schibsted Grotesk is the stage manager's handwriting turned interface: firm, slightly condensed, using in-between variable weights (550, 620, 650).

### Hierarchy
- **Headline** (650, 1.25rem, 1.25, -0.012em): the running-order verdict and panel headings.
- **Title** (620, 1rem, 1.35): finding titles on the cue sheet; strong lines in empty and paused states.
- **Body** (400, 0.875rem, 1.5): everything else. Prose caps at 62 to 66ch.
- **Label** (550 to 600, 0.8125rem): buttons, tabs, field labels, meta lines, rehearsal table.
- **Caption** (600 to 650, 0.75rem): cue numbers, "Safer" fix labels, tab counts.
- **Script** (Courier Prime 400, 14px on a 22px line): the editor. **Script block** (13px, 1.55) for fixes and SQL output. **Script name** (700, 0.75rem) for table names in margin heads and summary chips.

### Named Rules
**The Typewriter Rule.** Anything the user could paste into psql is Courier Prime; nothing else is. Table names count as script.

**The One Size Label Rule.** Margin labels (GO ticks, lock-mode abbreviations) keep one size (10px, 650) wherever they appear.

## Layout

A full-height three-row grid: the rail (56px min), the running-order summary line, then the workspace. The workspace splits about 60/40 (`1.55fr` and `1fr`): the prompt-book page on the left, tabbed side panel (Findings, Rehearsal, Safer plan, Table sizes) on the right.

The page itself is a three-column grid: a 56px gutter for line numbers and cue boxes, the editor, and the margin, one 60px column per table. Everything in the editor and margin is measured in the 22px editor line; brackets, ticks and bands align to it exactly. Spacing outside the editor runs on 4, 8, 12, 16, 20 and 24px, with 20px as the edge padding for rail, summary and panels.

Responsive: below 1100px the rail wraps; below 900px the workspace stacks to one column with the panel under the script and the page scrolls; below 560px rail controls become a two-column grid, inline labels go visually hidden, line numbers drop and the gutter narrows to 44px.

### Named Rules
**The Registration Rule.** Table columns in the margin never move, reorder or resize between analysis and rehearsal. Rehearsal results are drawn in the same column, on the same line, as the prediction.

## Elevation & Depth

Flat. Depth comes from tone (page, page-2, page-3) and hairlines, not shadows. The only shadow in the system is the scroll hint on wide rehearsal tables (a radial `rgba(33,33,38,0.18)` edge that appears only while more content remains). The sticky script head sits on a solid page fill and a hairline, not a shadow.

### Named Rules
**The Hairline Rule.** Structure is drawn with 1px hairlines. A heavier line (1.5px) is reserved for cue boxes, severity marks and the error notice.

## Shapes

Square-shouldered and small-radius. Controls, code blocks and notices are 6px; cue boxes 4px; impact keys and brackets 1px; the dashed empty state 8px. The only pills are the summary's table chips and tab counts. Brackets are straight vertical bars with a short horizontal release tick at the bottom and GO ticks running in from the column's left edge. Rehearsal marks are 7px diamonds: filled ink when Postgres matched the prediction, open ink outline when it did not.

## Components

### Buttons
- **Shape:** gently squared (6px), 32px tall, 14px side padding, 550 weight label.
- **Primary:** ink on the page, light rail ink on the black rail. Hover goes one step darker on the page, one step brighter on the rail.
- **Default:** page fill with a heavier hairline border; hover to page shade.
- **Quiet (rail):** transparent with a faint light border; hover to rail shade.
- **Disabled:** primary loses its fill to rail shade (on the rail) or page deep (in panels); others drop to 55% opacity.
- **Focus:** 2px ink outline, 2px offset; rail ink on the rail.

### Chips
- **Order table chip:** pill with a hairline border, an impact key, the table name in script weight 700, then the plain-words consequence ("Offline for statements 1-6").
- **Tab count:** small pill on page deep; turns ink with page text when high-risk findings exist.

### Inputs / Fields
- **Style:** page fill, heavier hairline, 6px radius, 8px 10px padding. Paste areas use script-block type.
- **Focus:** 2px ink outline, inset by 1px.
- **Error:** notices with a 1.5px ink border, not a red fill.

### Navigation
- **Rail:** stage-black, wordmark left, controls right: labelled selects on rail shade, Copy link (quiet), Rehearse (rail primary).
- **Tabs:** 44px, label type in secondary ink; the selected tab turns ink with a 2px ink underline.

### Cue Sheet (signature)
Findings are a hairline-ruled cue sheet: a heavier rule on top, a hairline under each row. Each row is headed by boxed cue numbers (26px wide, 1.5px border, 4px radius) in a 40px column, then the title, a severity meta line, the explanation and the "Safer" fix as a script block with a Copy button. Clicking a cue moves the cursor to that statement; the current row's cue fills GO green and its title gains a green underline.

### Lock Margin (signature)
One 60px column per table to the right of the faint red margin rule, headed by the table name in script and ruled with hairlines. Each table's lock is a bracket from GO to release: 10px solid red (reads stop), 10px hatched amber (writes stop), 4px blue (only schema changes wait), dotted 1px ink (no blocking lock). A GO tick names the lock mode in short form (AX, SRX, S). Rehearsal diamonds sit at the column's right edge on the statement's line. Brackets for a table added while typing draw at 35% until confirmed.

### Gutter Cues
Boxed statement numbers in the gutter, bordered in the cue light of the statement's worst impact (red or amber with deep amber text), neutral otherwise; GO green fill when current.

## Do's and Don'ts

### Do:
- **Do** pair every impact colour with its pattern and a text label: solid red, hatched amber, thin blue.
- **Do** use GO green only for the statement under the cursor: gutter cue, caret, line band, margin tick, sheet cue, finding-title underline.
- **Do** make primaries ink on the page and rail ink on the black rail.
- **Do** say severity with ink, weight and the filled, half-filled or open square.
- **Do** align everything in the editor and margin to the 22px line and keep table columns at 60px in the same order across analysis and rehearsal.
- **Do** set SQL and table names in Courier Prime, everything else in Schibsted Grotesk.

### Don't:
- **Don't** use red, amber or blue for severity, errors, links or emphasis; they mean lock impact only.
- **Don't** use green for success, safety or a passing rehearsal; a match is a filled ink diamond.
- **Don't** put findings in cards or add shadows; rows are separated by hairlines.
- **Don't** switch to a dark editor theme; the page is white and the rail is the only black.
- **Don't** let the analysis layer edit the script; brackets, bands and cues sit beside or behind the text.
