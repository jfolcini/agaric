# Session 5099 — A new view is on screen from its first frame

#7606, third part. A change of view hid the pane, waited 150 ms and faded it back in. Now the new view is there in its first frame, at part strength, and fades in over `--duration-fast`. The timer, its state and the A→B→A test that guarded it are gone.

**Decisions.**

- One page after another mounts nothing new in the pane, so a CSS animation would not start again by itself. `App` restarts it by hand; a `key` on the pane would have remounted the page editor.
- A skeleton is hidden until the content is `--duration-normal` late (`appear-late`), so a fast view flashes none.

**Tests.** `e2e/view-change.spec.ts` reads every frame of a change: the pane never goes under its first strength, and a placeholder shows only when the answer is held back.
