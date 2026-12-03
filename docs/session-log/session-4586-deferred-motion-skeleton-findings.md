# Session 4586 — the findings session 4580 deferred: motion against the OS flag, the journal's date picker and month paging, three skeletons, a page's aliases

The user asked for the findings session 4580 deferred to be worked in a second PR and merged. Each was measured on a build of main (`PW_PORT=5611`) before it was changed. Six were fixed. One was dropped. One turned out to be a different defect than the survey named.

**Reduced motion against the view fade.** `App`'s view switch hides the pane for a 150 ms beat and then fades it in. With motion off, nothing fades, so the pane stood blank for the beat. Now `fadeVisible` is also true while `shouldReduceMotion()`. The effect still records the key, so turning motion back on cannot strand a hidden pane.

**"Full" overrides the OS flag.** Settings › Animations › Full set the motion scale to 1, but `index.css`'s `prefers-reduced-motion` reset (`transition: none`, `animation-duration: 0.01ms`, the `.animate-*` kill list) still applied. Full now sets `data-motion='full'`, and the reset sits under `:where(:root:not([data-motion='full']))`. `:where` keeps the reset's specificity unchanged. Still unhandled: `motion-safe:` and `motion-reduce:` utilities (the skeleton pulse, the quick-capture FAB) follow only the OS flag.

**The journal's date picker.** Its desktop panel is hand-rolled and had no entry animation. It now enters as the popovers do: fade, zoom from 95% and a 2-unit slide, from its top-right corner (bottom-right when flipped). The overflow shift moved from inline `transform` to `translate`, because the entry keyframes own `transform`.

**Skeletons.**
- Mirror rendered nothing while its status loaded, so the Snapshot and History cards below jumped when it arrived. It now holds its place with its header over three rows. A status that fails to load still hides the card.
- DeviceManagement started with `loading` false and set it in the mount effect, which runs after a paint, so the first frame was an empty card. It now starts true.
- The graph's three list bars are now its filter bar over a canvas that fills the view. `h-full` on the canvas resolved to 0 because its parent's height is not definite, so the canvas grows as a flex child instead.

**The page header (named "chip rows jump").** Measured page to page through the palette, nothing jumped: the blocks load in the same beat as the header's rows. What was real is that `usePageAliases` never cleared on a page change. With a 120 ms round trip, Projects showed Getting Started's aliases until its own arrived. A late answer for a page already left also landed on the next page. The hook now drops the old page's aliases in the render that changes the page (state adjusted during render) and ignores a cancelled fetch.

**Month change.** Stepping into a month not yet fetched unmounted the view behind the three-bar skeleton. `JournalPage` now prefetches the neighbouring months once the shown one has loaded (not in Agenda or Stream). `useCalendarPageDates` seeds an in-place range change from a settled range instead of blanking. A prefetch nobody has read counts as fresh, as the boot prefetch does. Every content edit drops the calendar cache (`EditBlock` names `Structure`), so the neighbours go with it until a date step or mode switch fetches them again. Paging months in the Month view, which edits nothing, stays instant. Two `JournalPage` tests that counted every range fetch now count the shown month's.

**Dropped: the palette and search sheet's exit animation.** Both unmount on close by design. The palette's focus restore reads that render's opener, and the sheet's bridge tears down in-page find as it unmounts. Keeping them mounted through an exit would need both reworked. It would also leave a closing dialog over the next one for 200 ms in the 55 specs that drive the palette. A launcher that vanishes on pick is the usual behaviour anyway.

**Traps.**
- `getBoundingClientRect` includes a running zoom, so a transform-origin check against it read 159 against 160 under two workers. The new date-picker check and #7220's popover check now use `offsetWidth`.
- With zero mock latency the journal's skeleton never paints, so the month-paging spec adds 150 ms for its last step.
- `page-alias-add.spec.ts` is on the bridge, so its latency test is `@mock-only`.
- A test that records every render of a hook also records the pass React discards when state is adjusted during render. The alias test records in a layout effect.

**Specs.**
- `motion-speed`: Full under the OS flag, and no blank beat under the OS flag or Off.
- `micro-animations`: the date picker's entry, the graph skeleton's shape, month paging without the skeleton.
- `page-alias-add`: no frame with Projects' title and Getting Started's aliases.

Each was red on main at its predicted assertion: opacity "0", transition "0s", animation "none", three bars where two were expected, nine skeleton frames, a run of stale-alias frames. All are green on the branch, twice each at two workers. Unit tests were falsified by reverting each change: the fade, the Mirror loading card and its failure path, DeviceManagement's first frame (rendered on the server, which runs no effects), both halves of the alias fix, and the cache seed.

Ran: `npm run typecheck`, `just lint test-fe-related` (32 files, 1153 tests), and the mock specs for the journal, graph, settings, devices, mirror, page header, calendar, agenda, motion and sync surfaces (53 specs, 109 passed). `just e2e-related` selects the whole lane for `index.css`, which CI runs.
