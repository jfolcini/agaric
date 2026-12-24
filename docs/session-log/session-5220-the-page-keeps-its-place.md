# Session 5220 — the page keeps its place when the tasks move under the notes

The notes that came in on #7338 after its last sweep (#7793), and those in the reviews of the evening's PRs.

- **Day jumped to its top when the window got narrower.** Beside the notes each task list has a scroller of its own; under them it stands in the page's. The virtualizer scrolled the page to the offset it had in the old one. `useVirtualizedGroupedRows` makes it forget that offset, so it starts from where the page is, as #7800 has it do for a list that comes in late. Red first on the real backend, `just e2e-bridge e2e/journal-panels.spec.ts`: 0 for 100. Opening the side pane did the same, and the reviewer saw it keep its place now.
- **`main` was red** at f949a385: `the_resync_round_redials_a_pairing_peer_that_was_not_listening_yet_6451` let a free port go and bound it again about 200 ms later, and a test beside it had taken it by then. A silent socket holds the port until the joiner takes it. With another socket after the port in between, it failed as in CI without the hold, and passes with it.

Not taken:

- `TodoStateBatch::repeats_skipped` sent always (#7578): tried; 17 typed test replies and 10 recorded ones in the fixtures would have to name the zero, to save nine lines.
- The space check on a reorder under the same parent (#7789): nothing goes wrong with the exemption, and every reorder would read the two spaces without it.
