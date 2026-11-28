# Session 4560 — token consolidation: one name per radius, a decile alpha scale, unused colours gone

The follow-up to the spacing pass (session 4559, #7181), asked for by the maintainer as "consolidate the rest of the tokens". An inventory over `src/` found no raw palette or hex colours (every colour was already a token), so the spread sat in alpha modifiers (19 distinct values), radius (two names for 4 px), font weight (UI `bold` beside `semibold`), a few font-size one-offs and six unused colour tokens. Stacked on #7181: both edit the same class strings.

**What changed**

- Radius: Tailwind's bare `rounded` compiles to 0.25rem, which is this project's `rounded-sm` (`--radius` − 4px), so its 52 uses and the one `rounded-xs` are `rounded-sm`, and `.search-result-mark`'s raw 2px is `--radius-sm`. The tier comment in `index.css` and `docs/UX.md` § Radius list what `sm` covers; the comment no longer puts sheets in the `xl` tier, since sheets are square.
- Alpha modifiers sit on 5, 10, 20 … 90. The 17 off-scale sites moved by role: a tint text sits on goes toward contrast, a pressed state stays above its hover, near-opaque bars go to `/90`, and today's tint goes from `[0.08]` to `/10` so it still reads as today.
- Six colour tokens nothing used (`conflict-text`, `conflict-move`, `indicator-scheduled`, with their foregrounds) are gone from `@theme` and every theme block. A whole-repo search outside session logs finds no reference.
- `font-bold` is for content headings only. Badges, the priority chip, metric values and the month grid's today use `font-semibold`.
- `text-[0.8rem]` (calendar weekdays) is `text-xs`; the voice-note timer is `text-2xl`. `opacity-35` on the page-mode drag fade is `opacity-40`, and block mode's matching inline fade follows.

**Not merged**

Seven groups of colour tokens share a value in every theme (e.g. `foreground` with the card, popover and sidebar foregrounds and `priority-urgent`). The `*-foreground` ones are documented custom-CSS override points (`docs/features/appearance.md`, pinned by `custom-css-tokens.test.ts`), and the priority ones are another role that happens to match today, so each stays.

**Not changed**

z-index is already a 0–50 scale; the attachment cues' `z-[5]`/`z-[6]` must stay under the sticky header's `z-10`. `shadow-xs` is the form fields' one shadow. Line height and tracking have under 40 uses between them.

**Ran**

`npm run typecheck`; oxlint and oxfmt over the changed files; `npx vitest related` over every changed source file (457 files, 11,207 tests); the whole Playwright mock lane, both projects (1,374 passed). Its nine failures were specs pinning the old values: the dark scrim's 0.65 (`theme-overlay`), the switch's dark off-track 12% (`control-heights`), today's `bg-accent/[0.08]` as a selector (`sticky-toolbar`) and the drop target's `bg-ring/8` (`block-dnd-mouse`). They now pin the new values, and the four specs pass.

**A flake the push found**

The pre-push verify reds on `PagePropertyTable`'s "keeps the open page's redo" under load. It captured the property-invalidation key while the select's and the undo's own invalidations were still inside that counter's debounce window: idle, the rename's invalidation joins the open window and the key moves once, so the test passes — and would pass had the rename invalidated nothing at all. Under load the open window fires first and the rename opens a second, the key moves twice, and the assertion reds. The test now folds whatever is in flight into one bump of its own and waits for it, so the delta it measures is the rename's alone. Shrinking the window to 10 ms reproduces the old failure (`expected 2 to be 1`) and passes with the fix; dropping `recordBlockPropertyChange` from the `properties` domain shows the assertion red.

The same verify also timed out on `page-lists.per-key`'s property tests, which run in under a second each on an idle machine against a 20 s limit. That was two heavy lanes running at once, not a defect in them.
