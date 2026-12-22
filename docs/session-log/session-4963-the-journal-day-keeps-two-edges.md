# Session 4963 — the journal day keeps two edges, and overdue means late

PR 2 of #7590: the panels under the day's notes.

## What changed

- What leads a line in *Tasks*, *Completed* and the references (a chevron, the first tab, a group's name, a checkbox) starts where the notes' text does. What it leads (a section's name, a task's text, a referencing page) starts where a task's text does in the notes, at `--block-task-shift`. *Group*, the tabs' hairline and the page names end where the notes end.
- The tabs have 16 px between their words, and a count stands 8 px after its label (`SectionCount`, so everywhere it is used).
- *Completed* is right under *Tasks*, before the references.
- *Overdue* is what is late today, on every page, and a task is in one tab at most (`bucketTasks`). A coming day's own tab is named after it (`formatNearDay`). The maintainer decided this on 2026-12-22; it replaces #7155's count from the page's date.

## Decisions

- A page's heading under a tab's (*Group: Page* on *All*) starts the text edge, so the two levels of heading stay apart. Alone, it starts the column's edge.
- A task planned for a day that has passed and due later is under *Today* on today's page. On a coming day's page it is under the tab of its due date.
- The reference sections are the same components on an ordinary page, so their two edges are the same there.
- A projected occurrence has no checkbox; its text starts the text edge inside its dashed box, in the Agenda too.

## Traps

- A list row's tint and its scroll area hang 12 px past the column on both sides (`-mx-3`). A scroll area on the column itself clips the tint and the focus ring of the first tab.
- `max-sm:` classes of `BlockListItem`'s phone hang outrank a plain class, so `OUTLINE_ROW_CLASS` answers each of them under `max-sm:`.
- A tab sorts by the date that put a task in it, not by the earlier of its two dates, which may have passed.
- On a touch screen the group chevron starts 12 px into its 44 px box instead of its middle: the box may not leave its row (`phone-touch-targets.spec.ts`).
- A chevron measured while it turns has a wider box; `journal-day-edges.spec.ts` asks for reduced motion.
