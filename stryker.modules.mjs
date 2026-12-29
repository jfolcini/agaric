/**
 * #886 — registry of the frontend modules eligible for Stryker mutation
 * testing, and the ONLY test file(s) each one may run against.
 *
 * This is the third blocker from the maintainer's evaluation (issue #886):
 * vitest's default "related" mode (dependency-graph test selection) is not
 * "scoped" — mutating `search-query/tokenize.ts` pulled in 271+ unrelated
 * component tests via the `search-query/index.ts` barrel re-export, ~14x
 * slower than running just `tokenize.test.ts`. A single Stryker run can't
 * vary its vitest `test.include` per mutated file, so `scripts/run-mutation.mjs`
 * invokes `stryker run` once per module with `STRYKER_MODULE=<name>` set;
 * `stryker.config.mjs` reads it to pick the `mutate` target and
 * `stryker.vitest.config.mjs` reads it to pick `test.include`. This file is
 * the single source of truth both configs (and the driver script) read from.
 *
 * The #886 seed was pure, side-effect-free library code; the waves below it
 * are chosen by risk, page mode's node view among them. Notably excluded from
 * `search-query/`:
 * `register.ts` / `registry.ts` (a module-level mutable `registrations`
 * array — `ensureRegistered()`'s `let registered = false` one-shot guard and
 * the shared array are exactly the kind of cross-test-file mutable state
 * that breaks deterministic per-module scoping) and `autocomplete.ts` (reads
 * that same registry). `is-iso-date.ts` is excluded too: it has no dedicated
 * test file of its own (only exercised indirectly via `SearchDateFilterForm.tsx`
 * and the `register.ts` pipeline), so there is no way to scope it to a single
 * test file without pulling in a component suite.
 *
 * Entry shape:
 *   <name>: {
 *     src:   'path/to/module.ts',        // the ONE file Stryker mutates
 *     tests: ['path/to/its.test.ts'],    // the ONLY tests that run
 *     setup: true,                       // optional, #3350 — see below
 *   }
 *
 * `setup: true` (#3350) makes `stryker.vitest.config.mjs` load
 * `src/test-setup.ts` for that module. The #886 seed set did not need it
 * (pure libs, no globals) and still does not — leaving it off is what keeps
 * those modules cheap. But the modules worth widening to are tested through
 * that file's global `@tauri-apps/api/core` mock and fail immediately
 * without it (`mockedInvoke.mockResolvedValue is not a function`). Opt in
 * per module, never globally: the flag roughly 4x's the per-mutant test-run
 * cost.
 */

export const MODULES = {
  tokenize: {
    src: 'src/lib/search-query/tokenize.ts',
    tests: [
      'src/lib/search-query/__tests__/tokenize.test.ts',
      'src/lib/search-query/__tests__/related.test.ts',
    ],
  },
  classify: {
    src: 'src/lib/search-query/classify.ts',
    tests: [
      'src/lib/search-query/__tests__/classify.test.ts',
      'src/lib/search-query/__tests__/or-query.test.ts',
      'src/lib/search-query/__tests__/related.test.ts',
      'src/lib/search-query/__tests__/typed-conditions.test.ts',
    ],
  },
  'classify-word': {
    src: 'src/lib/search-query/classify-word.ts',
    tests: [
      'src/lib/search-query/__tests__/classify.test.ts',
      'src/lib/search-query/__tests__/or-query.test.ts',
      'src/lib/search-query/__tests__/related.test.ts',
    ],
  },
  serialize: {
    src: 'src/lib/search-query/serialize.ts',
    tests: [
      'src/lib/search-query/__tests__/serialize.test.ts',
      'src/lib/search-query/__tests__/related.test.ts',
      'src/lib/search-query/__tests__/typed-conditions.test.ts',
    ],
  },
  'to-search-filter': {
    src: 'src/lib/search-query/to-search-filter.ts',
    tests: [
      'src/lib/search-query/__tests__/to-search-filter.test.ts',
      'src/lib/search-query/__tests__/related.test.ts',
      'src/lib/search-query/__tests__/typed-conditions.test.ts',
    ],
  },
  'glob-validate': {
    src: 'src/lib/search-query/glob-validate.ts',
    tests: [
      'src/lib/search-query/__tests__/glob-validate.test.ts',
      'src/lib/search-query/__tests__/glob-conformance.test.ts',
    ],
  },
  'validation-codes': {
    src: 'src/lib/search-query/validation-codes.ts',
    tests: ['src/lib/search-query/__tests__/validation-codes.test.ts'],
  },
  'agenda-sort': {
    src: 'src/lib/agenda-sort.ts',
    tests: ['src/lib/__tests__/agenda-sort.test.ts'],
  },
  'task-states': {
    src: 'src/lib/task-states.ts',
    tests: ['src/lib/__tests__/task-states.test.ts'],
  },
  'filters-model': {
    src: 'src/lib/filters/model.ts',
    tests: [
      'src/lib/filters/__tests__/model.test.ts',
      'src/lib/filters/__tests__/model.mutants.test.ts',
    ],
  },
  'date-utils': {
    src: 'src/lib/date-utils.ts',
    tests: [
      'src/lib/__tests__/date-utils.test.ts',
      'src/lib/__tests__/date-utils.property.test.ts',
      // The only test that pins JOURNAL_PAGE_GLOB (#3752).
      'src/lib/search-query/__tests__/glob-conformance.test.ts',
    ],
  },
  'tree-utils': {
    src: 'src/lib/tree-utils.ts',
    tests: [
      'src/lib/__tests__/tree-utils.test.ts',
      'src/lib/__tests__/tree-utils.property.test.ts',
      'src/lib/__tests__/tree-utils.selection-runs.test.ts',
      // #3142 — these four were added to kill specific surviving mutants but
      // never wired into this scoping list, so the Stryker-scoped run never
      // saw them and kept reporting already-fixed mutants as survivors.
      'src/lib/__tests__/tree-utils.mutants-build.test.ts',
      'src/lib/__tests__/tree-utils.mutants-depth.test.ts',
      'src/lib/__tests__/tree-utils.mutants-drop.test.ts',
      'src/lib/__tests__/tree-utils.mutants-simulate.test.ts',
    ],
  },

  // ───────────────────────────────────────────────────────────────────────
  // #3350 — second enrolment wave.
  //
  // The set above is the #886 seed: search-query's pure parsing helpers plus
  // four standalone libs. It measures assertion strength on ~1.8K mutants of
  // a ~209K-line product, which is a narrow enough slice that "the lane is
  // green" says almost nothing about the code where a defect would actually
  // hurt. The modules below were chosen by RISK, not by convenience: each
  // one either reorders/renumbers user data, parses untrusted input, or
  // rewrites text — the shapes where a surviving mutant means a real hole,
  // not a cosmetic one.
  //
  // Every candidate was measured before enrolment (mutant count from
  // `stryker run --dryRunOnly`, wall-clock and survivor count from a real
  // single-module run) rather than estimated. Modules deliberately NOT
  // enrolled, and why, are listed under "Measured but deferred" below —
  // that list is the honest half of this decision and should be read before
  // anyone adds "just one more".
  // ───────────────────────────────────────────────────────────────────────

  // #5667 — the snippet an agent's client runs: a wrong token or path is a
  // client that cannot connect.
  'agent-config': {
    src: 'src/lib/agent-config.ts',
    tests: ['src/lib/__tests__/agent-config.test.ts'],
  },
  'block-tree-ops': {
    src: 'src/lib/block-tree-ops.ts',
    tests: ['src/lib/__tests__/block-tree-ops.test.ts'],
  },
  'graph-neighborhood': {
    src: 'src/lib/graph-neighborhood.ts',
    tests: ['src/lib/__tests__/graph-neighborhood.test.ts'],
  },
  'history-utils': {
    src: 'src/lib/history-utils.ts',
    tests: ['src/lib/__tests__/history-utils.test.ts'],
  },
  'inline-property-parse': {
    src: 'src/lib/inline-property-parse.ts',
    tests: ['src/lib/__tests__/inline-property-parse.test.ts'],
  },
  // Text search over block content: an off-by-one or a dropped anchor here
  // silently returns the wrong range, and the in-page-find replace path acts
  // on that range.
  'in-page-find-matcher': {
    src: 'src/lib/in-page-find/matcher.ts',
    tests: ['src/lib/in-page-find/__tests__/matcher.test.ts'],
  },
  'query-utils': {
    src: 'src/lib/query-utils.ts',
    tests: ['src/lib/__tests__/query-utils.test.ts'],
  },
  // Importer: parses a foreign vault into blocks. Untrusted input, and the
  // result is written to the user's database. `setup`: restoring a space file
  // is tested through test-setup's `invoke` mock.
  'vault-import': {
    setup: true,
    src: 'src/lib/vault-import.ts',
    tests: ['src/lib/__tests__/vault-import.test.ts'],
  },
  // The app's one import, which outlives the card that starts it. A survivor here
  // is a run the user cannot see, stop or get the outcome of.
  'import-runner': {
    setup: true,
    src: 'src/components/settings/useImportRunner.ts',
    tests: [
      'src/components/settings/__tests__/import-away.test.tsx',
      'src/components/settings/__tests__/useImportRunner.test.tsx',
      'src/components/settings/__tests__/useImportRunner-merges.test.tsx',
      'src/components/settings/__tests__/ImportSection.test.tsx',
      'src/components/settings/__tests__/ImportSection-merges.test.tsx',
      'src/components/settings/__tests__/DataTab.test.tsx',
    ],
  },
  'adopt-folder': {
    setup: true,
    src: 'src/components/settings/adopt-folder.ts',
    tests: [
      'src/components/settings/__tests__/import-away.test.tsx',
      'src/components/settings/__tests__/AdoptFolder.test.tsx',
    ],
  },
  // Exporter: the inverse. A survivor here is a lossy backup.
  'export-graph': {
    setup: true,
    src: 'src/lib/export-graph.ts',
    tests: ['src/lib/__tests__/export-graph.test.ts'],
  },
  // The single highest-value target in this wave, and the reason `setup`
  // exists: `reconcileBatchMove` renumbers siblings after a batch move, and
  // the defect class it guards against is silent ORDER SCRAMBLING of the
  // user's outline — invisible until someone notices their blocks moved.
  'page-blocks-move': {
    setup: true,
    src: 'src/stores/page-blocks-move.ts',
    tests: [
      'src/stores/__tests__/page-blocks.reorder.test.ts',
      'src/stores/__tests__/page-blocks.move-reparent.test.ts',
      // #3799 — wouldCreateMoveCycle + reconcileBatchMove cycle-rejection
      // coverage; pre-existing but never wired into this scoping list, so the
      // Stryker-scoped run never saw it and kept reporting already-killed
      // mutants as survivors (the same #3142 failure mode as `tree-utils`
      // above).
      'src/stores/__tests__/page-blocks-move.test.ts',
    ],
  },

  // #4695 — the two importers #3350 measured as the strongest signal of
  // anything tried (514 and 459 mutants; 150 and 93 survivors) and deferred
  // for one reason only: the survivor filer's body clamp. #4686 gave each
  // lane its own tracking parent, so the ~243 lines now land near 37k of the
  // 60k budget. Foreign notes on their way into the user's database — the
  // defect class this lane exists for.
  'jex-import': {
    src: 'src/lib/jex-import.ts',
    tests: [
      'src/lib/__tests__/jex-import.test.ts',
      'src/lib/__tests__/jex-import.property.test.ts',
    ],
  },
  'enex-import': {
    src: 'src/lib/enex-import.ts',
    tests: [
      'src/lib/__tests__/enex-import.test.ts',
      'src/lib/__tests__/enex-import.property.test.ts',
    ],
  },

  // Page mode (#5691): which block keeps which id across a cut, a paste or a
  // drop, and the ops a save writes. A survivor is text saved under the
  // wrong block, a lost `((ref))`, or an edit never written.
  'token-ids': {
    src: 'src/editor/token-ids.ts',
    tests: [
      'src/editor/page-mode/__tests__/page-block-ids.test.ts',
      'src/editor/__tests__/source-buffer.test.ts',
      'src/editor/__tests__/source-buffer-blocks.test.ts',
      'src/editor/__tests__/token-ids.test.ts',
    ],
  },
  'page-block-ids': {
    src: 'src/editor/page-mode/page-block-ids.ts',
    tests: [
      'src/editor/page-mode/__tests__/page-block-ids.test.ts',
      // A remote patch brings in the backend's ids, which the rules must leave be.
      'src/editor/page-mode/__tests__/remote-patch.test.ts',
    ],
  },
  'page-save': {
    src: 'src/editor/page-mode/page-save.ts',
    tests: [
      'src/editor/page-mode/__tests__/page-save.test.ts',
      'src/editor/page-mode/__tests__/page-save-edges.test.ts',
      'src/editor/page-mode/__tests__/remote-patch.test.ts',
    ],
  },
  // A change made elsewhere patched into page mode (#5691): a survivor is a
  // peer's edit reverted or doubled, a cursor thrown off its text, or a block
  // moved, kept or dropped wrong. `page-mode.property.test.ts` is left out, as
  // each mutant would run all of it.
  'remote-patch': {
    src: 'src/editor/page-mode/remote-patch.ts',
    tests: ['src/editor/page-mode/__tests__/remote-patch.test.ts'],
  },
  // Page mode's gate and its leave-time commits (#5743): a survivor is a page
  // let in that page mode cannot show, or a typed property or tag committed
  // wrong. `page-mode.property.test.ts` is left out, as each mutant would run
  // all of it.
  'page-mode-fit': {
    setup: true,
    src: 'src/editor/page-mode/page-mode-fit.ts',
    tests: ['src/editor/page-mode/__tests__/page-mode-fit.test.ts'],
  },
  'page-properties': {
    setup: true,
    src: 'src/editor/page-mode/page-properties.ts',
    tests: [
      'src/editor/page-mode/__tests__/page-properties.test.ts',
      'src/editor/page-mode/__tests__/PageModeEditor.test.tsx',
      'src/editor/page-mode/__tests__/page-mode-parity.test.ts',
    ],
  },
  'page-tags': {
    setup: true,
    src: 'src/editor/page-mode/page-tags.ts',
    tests: [
      'src/editor/page-mode/__tests__/PageModeEditor.test.tsx',
      'src/editor/page-mode/__tests__/page-mode-parity.test.ts',
    ],
  },
  // #5915 — which tasks the agenda shows, and the blocks a template writes
  // into a page.
  'agenda-filters': {
    setup: true,
    src: 'src/lib/agenda-filters.ts',
    tests: ['src/lib/__tests__/agenda-filters.test.ts'],
  },
  'template-utils': {
    setup: true,
    src: 'src/lib/template-utils.ts',
    tests: ['src/lib/__tests__/template-utils.test.ts'],
  },
  // Page mode's node view (#5915): a survivor is a task, list marker, query or
  // attachment drawn wrong, or a key or a file that goes to the wrong block.
  'page-tasks': {
    setup: true,
    src: 'src/editor/page-mode/page-tasks.ts',
    tests: [
      'src/editor/page-mode/__tests__/page-tasks.test.tsx',
      'src/editor/page-mode/__tests__/page-tasks.gate.test.tsx',
      'src/editor/page-mode/__tests__/page-attachments.test.tsx',
      'src/editor/page-mode/__tests__/page-gutter.test.tsx',
    ],
  },
  // Page mode's gutter (#5691): a survivor is a block hidden that should show,
  // or shown that should hide, a collapse saved where block mode does not read
  // it, or a chevron that says the wrong state. The drag's pointer handling
  // (`page-drag.ts`) is Playwright's, so it is not enrolled.
  'page-collapse': {
    setup: true,
    src: 'src/editor/page-mode/page-collapse.ts',
    tests: [
      'src/editor/page-mode/__tests__/page-collapse.test.ts',
      'src/editor/page-mode/__tests__/page-drag.test.ts',
      'src/editor/page-mode/__tests__/page-gutter.test.tsx',
    ],
  },
  'page-gutter': {
    setup: true,
    src: 'src/editor/page-mode/page-gutter.ts',
    tests: ['src/editor/page-mode/__tests__/page-gutter.test.tsx'],
  },
  'page-lists': {
    setup: true,
    src: 'src/editor/page-mode/page-lists.ts',
    tests: [
      'src/editor/page-mode/__tests__/page-lists.test.tsx',
      // Never wired in, so the scoped run reported what they kill as survivors (as #3142).
      'src/editor/page-mode/__tests__/page-lists.per-key.test.ts',
      'src/editor/page-mode/__tests__/page-lists.tasks.test.tsx',
    ],
  },
  'page-rendered': {
    setup: true,
    src: 'src/editor/page-mode/page-rendered.ts',
    tests: ['src/editor/page-mode/__tests__/page-rendered.test.tsx'],
  },
  'page-attachments': {
    setup: true,
    src: 'src/editor/page-mode/page-attachments.ts',
    tests: ['src/editor/page-mode/__tests__/page-attachments.test.tsx'],
  },
  // Read aloud's one reading (#5745): a survivor is a reading that does not stop
  // when asked, a queue that skips or repeats an utterance, or a failure that
  // leaves the toast up.
  'read-aloud': {
    setup: true,
    src: 'src/lib/speech/read-aloud.ts',
    tests: [
      'src/lib/speech/__tests__/read-aloud.test.ts',
      'src/lib/speech/__tests__/read-aloud-native.test.ts',
    ],
  },
  // The text Read aloud speaks (#5745): a survivor is an id read out, part of
  // a note never read, or an utterance too long for Android to take.
  'spoken-text': {
    src: 'src/lib/speech/spoken-text.ts',
    tests: ['src/lib/speech/__tests__/spoken-text.test.ts'],
  },
  // A recording's transcript (#5410): a survivor is a timestamp that seeks to
  // the wrong time, a segment marked current that is not playing, or a
  // transcript paired with the wrong audio.
  transcript: {
    src: 'src/components/attachments/transcript.ts',
    tests: ['src/components/attachments/__tests__/transcript.test.ts'],
  },
  'recording-attachments': {
    src: 'src/components/attachments/recording-attachments.ts',
    tests: ['src/components/attachments/__tests__/recording-attachments.test.ts'],
  },
  // The *New meeting* dialog (#5364): a survivor is a meeting on the wrong
  // day, from a template the user did not pick, or linked from nowhere.
  'meeting-dialog': {
    src: 'src/components/attachments/MeetingDialog.tsx',
    tests: ['src/components/attachments/__tests__/MeetingDialog.test.tsx'],
    setup: true,
  },
  // A palette meeting's journal reload: a survivor is a link that never shows.
  'meeting-link': {
    src: 'src/components/attachments/meeting-link.ts',
    tests: ['src/components/attachments/__tests__/meeting-link.test.ts'],
    setup: true,
  },
  // Paste, find-and-replace, the raw-markdown reveal and page mode's Enter and
  // Backspace: a survivor is pasted or replaced text lost or put in the wrong
  // place, a mark's source shown or kept wrong, or a block split or joined
  // wrong. The property tests are left out: each mutant would run all of them,
  // and they kill nothing the example tests miss.
  'page-paste': {
    setup: true,
    src: 'src/editor/page-mode/page-paste.ts',
    tests: [
      'src/editor/page-mode/__tests__/page-paste.test.ts',
      'src/editor/page-mode/__tests__/page-paste-block-path.test.ts',
      'src/editor/page-mode/__tests__/page-mode-surface-parity.test.tsx',
    ],
  },
  // `page-paste.test.ts`: page mode pastes one line through `pasteOneLine`.
  'html-paste': {
    setup: true,
    src: 'src/editor/extensions/html-paste.ts',
    tests: [
      'src/editor/extensions/__tests__/html-paste.test.ts',
      'src/editor/extensions/__tests__/html-paste-insert.test.ts',
      'src/editor/extensions/__tests__/html-paste-import-failure.test.ts',
      'src/editor/__tests__/html-to-blocks.test.ts',
      'src/editor/page-mode/__tests__/page-mode-surface-parity.test.tsx',
      'src/editor/page-mode/__tests__/page-paste.test.ts',
    ],
  },
  'in-page-find-replace': {
    src: 'src/lib/in-page-find/replace.ts',
    tests: [
      'src/lib/in-page-find/__tests__/replace.test.ts',
      'src/lib/in-page-find/__tests__/replaceable-ranges.test.ts',
    ],
  },
  'markdown-reveal': {
    src: 'src/editor/extensions/markdown-reveal.ts',
    tests: [
      'src/editor/extensions/__tests__/markdown-reveal.test.ts',
      'src/editor/page-mode/__tests__/page-mode-reveal.test.ts',
    ],
  },
  'page-keys': {
    src: 'src/editor/page-mode/page-keys.ts',
    tests: [
      'src/editor/page-mode/__tests__/page-keys.test.ts',
      'src/editor/page-mode/__tests__/page-collapse.test.ts',
      'src/editor/page-mode/__tests__/page-block-actions.test.ts',
      'src/editor/page-mode/__tests__/page-block-ids.test.ts',
      'src/editor/page-mode/__tests__/page-mode-surface-parity.test.tsx',
    ],
  },
  // Text a save could not write: a survivor is typed text with no draft, or a
  // draft deleted while it is the only other copy.
  'unsaved-edits': {
    setup: true,
    src: 'src/lib/unsaved-edits.ts',
    tests: [
      'src/stores/__tests__/page-blocks.unsaved-edit.test.ts',
      'src/components/editor/__tests__/UnsavedMark.test.tsx',
    ],
  },
  // A block's value, day or place as the user set it: a survivor is one written
  // wrong, undone wrong, or a task listed under another day.
  'block-value-write': {
    setup: true,
    src: 'src/hooks/block-value-write.ts',
    tests: ['src/hooks/__tests__/block-value-write.test.ts'],
  },
  'move-to-page': {
    setup: true,
    src: 'src/components/block-tree/move-to-page.ts',
    tests: ['src/components/block-tree/__tests__/move-to-page.test.ts'],
  },
  'task-buckets': {
    src: 'src/components/agenda/task-buckets.ts',
    tests: ['src/components/agenda/__tests__/task-buckets.test.ts'],
  },
  'use-block-dnd': {
    setup: true,
    src: 'src/components/block-tree/use-block-dnd.ts',
    tests: [
      'src/components/block-tree/__tests__/use-block-dnd.test.ts',
      'src/components/block-tree/__tests__/use-block-dnd.tree.test.ts',
    ],
  },
  'undo-shortcuts': {
    setup: true,
    src: 'src/hooks/useUndoShortcuts.ts',
    tests: [
      'src/hooks/__tests__/useUndoShortcuts.test.ts',
      'src/hooks/__tests__/page-undo-message.test.tsx',
      'src/hooks/__tests__/undo-in-view.test.ts',
    ],
  },
  // The title's own menu: a survivor is a cut, a paste or an emoji at the wrong place in the name.
  'page-title-menu': {
    setup: true,
    src: 'src/components/pages/PageTitleMenu.tsx',
    tests: ['src/components/pages/__tests__/PageTitleMenu.test.tsx'],
  },
  // A survivor is a task dragged to another day than the one it was dropped on.
  'reschedule-drag': {
    setup: true,
    src: 'src/components/journal/RescheduleDragSourceProvider.tsx',
    tests: [
      'src/components/journal/__tests__/RescheduleDragSourceProvider.test.tsx',
      'src/components/journal/__tests__/RescheduleDropZone.test.tsx',
    ],
  },
}

/**
 * Measured but deferred (#3350) — do not re-litigate these without numbers.
 *
 * All figures below are single-module `npx stryker run` measurements on one
 * developer machine; the scheduled runner is roughly 1.5–1.8x slower, so
 * treat them as ratios against the pre-#3350 set (1799 mutants, 229s on the
 * same machine), not as absolutes.
 *
 * - `jaro-winkler` (100 mutants, 32 survivors, 16s). Cheap, but it ranks
 *   fuzzy-search suggestions; a survivor means "results ordered slightly
 *   differently", which is not the defect class this lane is for.
 */

export const MODULE_NAMES = Object.keys(MODULES)
