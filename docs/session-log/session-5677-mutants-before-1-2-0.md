# Session 5677 — No surviving mutant before 1.2.0

Set out to leave no surviving mutant before release 1.2.0: the seven the weekly lanes had filed for the frontend (#5964, #6108, #7834), and whatever the Rust changed since `8b773468` left alive.

## Decisions

- Each kill asserts what a person gets: both undo presses are kept from the browser, a grip makes room for the chevron of a block that has one, an outline line runs straight down from the blocks above it and is not read out.
- The outline line's `data-testid` in Page mode is gone instead of tested. Nothing reads it: the specs that look for `indent-guide` are scoped to Block mode's rows.
- A silent sync peer's grace is checked with tokio's clock paused, at the limit itself.
- The mirror's two adoption commands are checked through the commands and not their inner functions, since a command that returned nothing survived.
- Reading GNOME's monospace font takes its connection as an argument now, so a test gives it a slow portal of its own: no bus daemon, and the developer's session bus is not asked.
- Accepted instead of killed, each with its reason in `mutation-accepted.tsv`: what only a real web view, a native dialog or Android runs.

## Traps

- `cargo mutants` runs only what compiles on the host, so a mutant in Android-only code is always missed on Linux.
- A first pass with `--fail-fast` and a nextest filter is enough to prove a kill. Its survivor counts only once the tests that run that code were in the filter.
- A compile the kernel kills for lack of memory is filed as `unviable`, like a mutant that does not compile. Grep the run's logs for `signal: 9` before believing that list. One run at a time fits in 16 GB, two do not.
- `page-mode-gutter.spec.ts` runs on the real backend only. Given to `npx playwright test` beside other specs it adds no test, and the run is green.

## Checks

- StrykerJS on `undo-shortcuts`, `page-tasks` and `page-gutter`: no survivor outside the accepted list.
- `cargo mutants` over `8b773468..HEAD`, for `agaric-engine`, `agaric-store`, `agaric-sync` and `agaric`: no survivor outside the accepted list.
- Each new or changed test was red with its mutant in place.
- `just clippy` and the Rust and frontend tests related to the change; `page-mode-look`, `page-mode-touch` and `reading-room` on the mock, `page-mode-gutter` on the real commands.
