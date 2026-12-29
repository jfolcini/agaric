# Design tokens

Reference the token, don't reinvent the value.
The tokens themselves are defined in `src/index.css`; the rules below say which token to use where.

- **Colour.**
  Always semantic: `bg-background / bg-card / bg-popover / bg-muted / bg-accent`, `text-foreground / text-muted-foreground`, `border-border / border-input`.
  Light and Dark come in four looks, Spore print (the default), Plain, Fly agaric and Foxfire, so judge a colour in each.
  Fly agaric's sidebar is dark red in light too: `src/index.css` gives what stands on it tokens of its own, so use the same tokens there as anywhere.
  A priority is `<Badge tone="priority">`, a due date a `DateChip`, a task's state its checkbox.
  A message box is an `Alert` (`src/components/ui/alert.tsx`); it and the callouts in a note use the `--alert-{tip,note,info,warning,error}` token families. In light, every one is darker than a look's tinted page, or it reads as a hole in it.
- **Typography.**
  A page's and a day's title use `text-title`, which takes face, size and weight from the look; other headings use the Tailwind size utilities (`text-2xl`, `text-3xl`, …) backed by the `--text-*` tokens.
  Responsive shrink is handled by the tokens themselves, not by a per-element utility: under 768 px (`@media (width < 48rem)`, the phone rule's width) the `--text-2xl` and `--text-3xl` variables are redefined one step smaller (`src/index.css`), so any element using those sizes shrinks automatically in a window that narrow — no markup change needed.
  The interface relies on `font-sans`, code on `font-mono`, and note text on `font-note` (`text-block-sm` includes it), which follows *Note typeface* and, until one is picked, the look.
  The `text-base → md:text-sm` pattern on inputs prevents iOS zoom on focus.
- **Radius.**
  `rounded-sm / rounded-md / rounded-lg / rounded-xl` — match the surrounding context, don't introduce new radii; bare `rounded` is the same 4 px as `rounded-sm`, so use `rounded-sm`.
  Radius is a prominence tier (#1010): `sm` for small inline items (chips, badges, kbd, inline code, highlights, link chips, skeleton lines) and concentric inner items (select/command rows, swatches), `md` for tight/transient floating surfaces (popover, select, command, tooltip, dropdown/context menus, combobox), `lg` for in-flow cards (the default resting surface), `xl` for modals (dialog, alert-dialog).
  A sheet runs to the screen's edges and stays square, its bottom form included (#7040).
  A contained card must never read rounder than the modal over it.
  Radius stays subtle: anything carrying text (button, input, chip, badge, filter pill, toggle, segmented control, row) takes `sm` (chips and badges, through `Badge`) or `md` (controls), never `rounded-full`; full rounding is only for things round by nature (dots, swatches, avatars, the switch, spinners, progress and scrollbar thumbs, the bottom bar's capture button, icon-only buttons floating over media).
  A border is one width all round: a side drawn thicker in the same colour reads as a glitch, not emphasis.
  Emphasis on one side is an accent bar, a border in its own colour with no border on the other sides, as callouts and embeds have, and that side's corners are square: a radius there bends the bar into a tapered crescent.
- **Elevation.**
  Shadow is a prominence tier (#1010): `shadow-(--shadow-resting)` for in-flow cards, `shadow-(--shadow-floating)` for tight/transient floating surfaces (popover, select, command, tooltip, dropdown/context menus, combobox), `shadow-(--shadow-overlay)` for modals that float above everything (dialog, alert-dialog, sheet).
  Use the semantic tier tokens, never raw `shadow-sm / shadow-md / shadow-lg`; the per-theme `--elevation-*` values let dark mode soften shadows.
- **Animation.**
  `var(--duration-fast | --duration-normal | --duration-moderate)` for durations, and `--duration-icon` for a button icon's move; `var(--ease-out | --ease-in-out)` for easings.
  Reduced-motion overrides apply globally.
  The `duration-*` classes also time an overlay's `animate-in` / `animate-out`, and a bare `transition-*` or `animate-in` without one takes `--duration-normal` (and a `transition-*` without a curve `--ease-out`), so the Animations setting reaches all of them.
  An overlay leaves with its `animate-out` only if it is still mounted then: give it its `open`, and mount one that is lazy in `LazyOverlay` (`src/components/common/LazyOverlay.tsx`), never as `{open && <Overlay />}`. One opened for something (a block's id) keeps it with `useLast` while it leaves.
- **Indent width.**
  `var(--indent-width)` — narrower in a phone's window (under `md`, the phone rule's width).
  JS DnD calculations multiply by this CSS variable, not a literal.
- **One left edge.**
  A page's title, its blocks' first glyph (text or a task's checkbox), Add block and its section headings start one x. What leads a block (the grip, the chevron) hangs left of that edge (`--block-hang`), except a top-level parent's chevron on a phone, which ends its row: the margin there is too narrow for a 44 px target.
  The box around what is edited holds them: block mode's editing row (`SortableBlock`'s frame) starts where its grip does, as page mode's frame does, so both modes draw one width from one left edge.
  A column that holds an outline takes `outline-column` so the pane keeps room for it.
  The sections under it (*Tasks*, *Completed*, the references) keep two edges: what leads a line (a chevron, the first tab, a group's name, a checkbox) starts the column's edge, and what it leads (a section's name, a task's text) starts where a task's text does in the notes (`--block-task-shift`).
  A row's tint and a scroll area hang 12 px past both sides of the column (`-mx-3`), so text, hairlines and page names keep to it (`OUTLINE_ROW_CLASS`).
- **Block content follows its direction; the chrome stays left to right.**
  A block's content root carries `dir="auto"`, so its content mirrors in an Arabic or Hebrew block: CSS for block content uses logical properties (`ps-`, `me-`, `border-s`, `rounded-e`, `text-start`, `inset-inline-start`), never `left` / `right`, and a control placed in JS beside block content (the table handles) reads its element's computed `direction`.
  Code takes `dir="ltr"`, and a chip `dir="auto"`, so its label does not decide the block's direction.
  The task checkbox, metadata chips and gutter sit outside the content root.
  Each paragraph still runs and aligns in its own direction (`unicode-bidi: plaintext`, `index.css`).
  A row that shows block text (search, the palette, the references, the agenda) puts `bidi-plaintext` on the box that holds and truncates it, so Arabic or Hebrew mixed with English reads in order and a truncated line keeps its start.
- **Headings fold their sections.**
  A heading with something to fold carries a parent's chevron, in the same place.
  Its fold hides its children, then the blocks after it at its depth up to the next heading of the same or a higher level, never past its parent's end (`src/lib/section-fold.ts`).
  It is a block fold like any other, per page and device, so the folds inside a folded section come back as they were.
