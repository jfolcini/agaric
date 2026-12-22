# Session 4968 — the journal day's tasks stand beside its notes

PR 4 of #7590, shipped before PR 3, which waits for #7584.

## What changed

- In a pane of 1200 px and more, *Tasks* and *Completed* stand in a 360 px column right of the notes, stuck under the formatting toolbar. Below that the day is as it was.
- `usePaneAtLeast` measures the pane. `JournalPage` marks its root `data-tasks-beside`, and the rest is CSS: `--side-room` (header outlet, toolbar, view) and the `tasks-beside:` variant. Nothing remounts when the layout changes.
- `BlockListItem` takes its two lines under one variant, `two-line:`, on a phone and in the column.

## Decisions

- The column is as tall as the pane (`--pane-height`), so its hairline runs the window's height, and *Tasks* and *Completed* share that height: each its own, up to half when both are long.
- At 1200 px the notes have 700 px, since they keep room at the left for a block's grip.
- A completed task in the column does not repeat its page's name: its group's heading says it, and the name would take a line of its own.
- A panel whose read is in flight or failed renders a hidden element (`PanelUnread`), so "No tasks here." shows only when both know they are empty.

## Traps

- A list in the column scrolls only if every element between it and the column passes the height on (`COLUMN_FILL_CLASS`). One left out makes the list as long as its rows.
- `dvh` cannot size the column: the tab bar, the recents strip and a banner come and go above the pane.
