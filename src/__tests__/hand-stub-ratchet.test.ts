/**
 * #4668 — the hand-stubbed `invoke` ratchet.
 *
 * Counts test files that hand the INVOKE mock a literal — `.mockResolvedValue(…)`
 * / `.mockRejectedValue(…)` (and the `Once` variants) on `vi.mocked(invoke)` or
 * an alias bound to it. That literal is what nothing checks against the Rust
 * surface: a component can be green for years against a response the backend
 * never produces. Route a file's last literal through `mockInvokeCommands` and
 * it drops out, because that seam is typed against the generated return types.
 *
 * Not the count of files containing `vi.mocked(invoke)`: `mockInvokeCommands`
 * returns an implementation you still install, so a migrated file keeps that
 * string and the number could only fall by deleting tests.
 *
 * The baseline is the FILE SET, not its size. A count alone is satisfied by a
 * PR that migrates one file and adds a hand-stub in another — the arithmetic
 * that hid a regression behind a win. Naming the files also makes the
 * migration auditable in the diff, and it is what the retired
 * `tauri-import-baseline` ratchet (#2927) did for the wrapper layer.
 *
 * The match is textual, so the source goes through `js-scanner.mjs`'s
 * `stripComments` first (the sanctioned tokenizer) and the walk is fenced to
 * `*.test.ts(x)`: strings survive `stripComments` by design, and
 * `helpers/invoke.ts` names the expression in an error message.
 */

import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

// @ts-expect-error -- untyped JS helper, the repo's sanctioned tokenizer (#3991)
import { stripComments } from '../../scripts/lib/js-scanner.mjs'
import { walkFiles } from './helpers/walk-files'

/**
 * Files that hand the invoke mock a literal because they SHOULD, keyed to why.
 *
 * Zero is not the target. These do not migrate — ever.
 * A test needing an ARBITRARY response — a malformed payload, a command with
 * no binding to be typed against — is testing a shape the typed seam exists to
 * forbid, and routing it through that seam would destroy it.
 *
 * An IPC REJECTION is not in this class: `mockInvokeCommands` takes a handler
 * that rejects or throws, so those migrate like any other stub.
 */
const DELIBERATE_EXCEPTIONS: readonly string[] = [
  // The seam under test. Its counted stub is a catch-all resolving `undefined`,
  // installed to prove that an explicit stub overrides `strictInvokeFallback` —
  // the case the whole design turns on. Expressing it through
  // `mockInvokeCommands` would test that helper instead of the fallback it is
  // asserting about.
  'src/__tests__/strict-invoke.test.ts',
  // Every bound command in this file now goes through `mockInvokeCommands`.
  // The two stubs left are `read_attachment`, which returns a raw-byte
  // `tauri::ipc::Response`: that cannot carry a `specta::Type`, so the command
  // has no generated binding (`src/lib/ipc-helpers.ts:15-17`) and is not a key
  // of `CommandReturns`. There is nothing for the typed seam to check.
  'src/lib/__tests__/ipc-helpers.test.ts',
]

// Anchored at the alias: only a stub call that immediately follows it counts,
// so a `.mockResolvedValue(` on a different mock nearby cannot be attributed
// to invoke.
const STUB_CALL = /^\s*\.mock(?:Resolved|Rejected)Value(?:Once)?\s*\(/

// #7458 — a hand-written router: `mockImplementation` given an inline function
// that takes the command (`(cmd) => { if (cmd === 'x') … }`). Its answers are
// as unchecked as a literal, and its catch-all (`return null`) answers every
// command it forgot with a value the backend never sends.
const ROUTER_CALL =
  /^\s*\.mockImplementation(?:Once)?\s*\(\s*(?:async\s*)?(?:\(\s*[A-Za-z_$]|[A-Za-z_$][\w$]*\s*=>|function\b)/

/** Is a `call` made on the INVOKE mock specifically, through `vi.mocked(invoke)` or an alias of it? */
function callsInvokeMock(source: string, call: RegExp): boolean {
  if (!source.includes('vi.mocked(invoke)')) return false
  const aliases = new Set<string>(['vi.mocked(invoke)'])
  for (const m of source.matchAll(/(?:const|let)\s+(\w+)\s*=\s*vi\.mocked\(invoke\)/g)) {
    if (m[1] != null) aliases.add(m[1])
  }
  for (const alias of aliases) {
    let from = source.indexOf(alias)
    while (from !== -1) {
      if (call.test(source.slice(from + alias.length))) return true
      from = source.indexOf(alias, from + 1)
    }
  }
  return false
}

/**
 * #7458 — files that still route `invoke` by hand. Shrink-only: migrate a
 * file to `mockInvokeCommands` and delete its line; nothing is ever added.
 */
const ROUTER_BACKLOG: readonly string[] = [
  'src/__tests__/space-scoping.integration.test.tsx',
  'src/components/AdvancedQuery/__tests__/AdvancedQueryView.test.tsx',
  'src/components/AdvancedQuery/__tests__/QueryBoard.test.tsx',
  'src/components/AdvancedQuery/__tests__/SavedViews.test.tsx',
  'src/components/PageBrowser/__tests__/AddFilterPopover.test.tsx',
  'src/components/SearchPanel/__tests__/useSearchResults.staleness.test.ts',
  'src/components/__tests__/App.test.tsx',
  'src/components/__tests__/HistoryListItem.test.tsx',
  'src/components/__tests__/JournalPage.integration.test.tsx',
  'src/components/__tests__/JournalPage.test.tsx',
  'src/components/__tests__/PageBrowser.deep-review-fixes.test.tsx',
  'src/components/__tests__/PageBrowser.frontend-hardening.test.tsx',
  'src/components/__tests__/PageBrowser.page-rows.test.tsx',
  'src/components/__tests__/SearchPanel.grouping.test.tsx',
  'src/components/attachments/__tests__/MeetingDialog.test.tsx',
  'src/components/attachments/__tests__/VoiceNoteDialog.test.tsx',
  'src/components/backlinks/__tests__/LinkedReferences.rovingFocus.test.tsx',
  'src/components/backlinks/__tests__/LinkedReferences.sort.test.tsx',
  'src/components/backlinks/__tests__/LinkedReferences.test.tsx',
  'src/components/block-tree/__tests__/paste-into-block.test.ts',
  'src/components/block-tree/__tests__/typed-tag-page-link.test.ts',
  'src/components/block-tree/__tests__/use-block-action-orchestration.enter-split-race.test.ts',
  'src/components/block-tree/__tests__/use-block-action-orchestration.enter-split-typed.test.ts',
  'src/components/block-tree/__tests__/use-block-flush.test.ts',
  'src/components/block-tree/__tests__/use-block-navigate-to-link.cross-space.test.tsx',
  'src/components/block-tree/__tests__/use-block-tree-event-listeners.test.ts',
  'src/components/block-tree/use-block-slash-commands/__tests__/useSlashCommandStructural.edge-cases.test.ts',
  'src/components/block-tree/use-block-slash-commands/__tests__/useSlashCommandStructural.test.ts',
  'src/components/canvas/__tests__/CanvasView.test.tsx',
  'src/components/canvas/__tests__/useCanvasChoice.test.ts',
  'src/components/dialogs/__tests__/BugReportDialog.test.tsx',
  'src/components/dialogs/__tests__/NewPageDialog.test.tsx',
  'src/components/dialogs/__tests__/NoPeersPairing.test.tsx',
  'src/components/dialogs/__tests__/PairingDialog.test.tsx',
  'src/components/dialogs/__tests__/QueryBuilderModal.test.tsx',
  'src/components/dialogs/__tests__/QuickCaptureDialog.test.tsx',
  'src/components/editor-toolbar/__tests__/CodeLanguageSelector.test.tsx',
  'src/components/editor/__tests__/BlockPropertyDrawer.test.tsx',
  'src/components/editor/__tests__/BlockTree.dnd-autoscroll.test.tsx',
  'src/components/editor/__tests__/BlockTree.focus-renders.test.tsx',
  'src/components/editor/__tests__/BlockTree.focusReveal.test.tsx',
  'src/components/editor/__tests__/BlockTree.initialWindow.test.tsx',
  'src/components/editor/__tests__/BlockTree.mount-envelope.test.tsx',
  'src/components/editor/__tests__/BlockTree.mountCapFocusIdentity.test.tsx',
  'src/components/editor/__tests__/BlockTree.ref-counts.test.tsx',
  'src/components/editor/__tests__/BlockTree.reload.test.tsx',
  'src/components/editor/__tests__/BlockTree.scoped-property-invalidation.test.tsx',
  'src/components/editor/__tests__/BlockTree.zoom-dnd.test.tsx',
  'src/components/editor/__tests__/EditableBlock.broken-link.test.tsx',
  'src/components/history/__tests__/HistoryPanel.compare-diff-async.test.tsx',
  'src/components/history/__tests__/HistoryPanel.restore-invariant.test.tsx',
  'src/components/history/__tests__/HistoryPanel.test.tsx',
  'src/components/layout/__tests__/AppSidebar.test.tsx',
  'src/components/pages/__tests__/PageEditor.canvas-launch.test.tsx',
  'src/components/pages/__tests__/PageEditor.canvas.test.tsx',
  'src/components/pages/__tests__/PageEditor.footer-switch.test.tsx',
  'src/components/pages/__tests__/PageEditor.page-mode-source.test.tsx',
  'src/components/pages/__tests__/PageHeader.test.tsx',
  'src/components/pages/__tests__/PagePropertyTable.test.tsx',
  'src/components/pages/__tests__/PageSourceEditor.switch-to-page.test.tsx',
  'src/components/pages/__tests__/PageSourceEditor.test.tsx',
  'src/components/pages/__tests__/PageSourceToolbar.test.tsx',
  'src/components/pages/__tests__/SetOnTaggedBlocks.test.tsx',
  'src/components/pages/__tests__/SpaceMoveConfirmDialog.test.tsx',
  'src/components/pages/__tests__/TagNotesSection.test.tsx',
  'src/components/pages/__tests__/TagPageLink.test.tsx',
  'src/components/pages/__tests__/TagPropertiesSection.test.tsx',
  'src/components/pages/__tests__/WelcomeModal.test.tsx',
  'src/components/properties/__tests__/ChangePropertyType.test.tsx',
  'src/components/properties/__tests__/ConvertUnfitValues.test.tsx',
  'src/components/properties/__tests__/InlinePropertyChip.test.tsx',
  'src/components/properties/__tests__/MergePropertyDefinition.test.tsx',
  'src/components/properties/__tests__/MoveUnfitValues.test.tsx',
  'src/components/properties/__tests__/PropertyDefinitionSheet.description.test.tsx',
  'src/components/properties/__tests__/PropertyDefinitionSheet.options.test.tsx',
  'src/components/properties/__tests__/PropertyDefinitionSheet.test.tsx',
  'src/components/properties/__tests__/PropertyDefinitionsList.test.tsx',
  'src/components/properties/__tests__/UnfitPropertyValues.test.tsx',
  'src/components/query/__tests__/QueryResult.test.tsx',
  'src/components/query/__tests__/QueryTableCell.test.tsx',
  'src/components/settings/SpacesTab/__tests__/SpaceAccentPicker.test.tsx',
  'src/components/settings/SpacesTab/__tests__/SpaceDeleteButton.test.tsx',
  'src/components/settings/SpacesTab/__tests__/SpaceNameEditor.test.tsx',
  'src/components/settings/__tests__/AgentAccessTab.test.tsx',
  'src/components/settings/__tests__/JournalTemplateRow.test.tsx',
  'src/components/settings/__tests__/MirrorSection.test.tsx',
  'src/components/templates/__tests__/TemplatesView.test.tsx',
  'src/editor/page-mode/__tests__/PageBlockMenu.test.tsx',
  'src/editor/page-mode/__tests__/PageModeEditor.block-path-paste.test.tsx',
  'src/editor/page-mode/__tests__/PageModeEditor.test.tsx',
  'src/editor/page-mode/__tests__/page-attachments.test.tsx',
  'src/editor/page-mode/__tests__/page-lists.test.tsx',
  'src/editor/page-mode/__tests__/page-mode-parity.test.ts',
  'src/editor/page-mode/__tests__/page-mode.property.test.ts',
  'src/editor/page-mode/__tests__/page-paste-block-path.test.ts',
  'src/editor/page-mode/__tests__/page-rendered.test.tsx',
  'src/editor/page-mode/__tests__/page-tasks.test.tsx',
  'src/hooks/__tests__/inline-query-equivalence.test.ts',
  'src/hooks/__tests__/inline-query-text.test.ts',
  'src/hooks/__tests__/useAppBootRecovery.test.ts',
  'src/hooks/__tests__/useAppSpaceLifecycle.test.ts',
  'src/hooks/__tests__/useJournalBlockCreation.test.ts',
  'src/hooks/__tests__/useQueryExecution.test.ts',
  'src/hooks/__tests__/useSavedPagesViews.test.ts',
  'src/hooks/__tests__/useStarredPages.test.tsx',
  'src/lib/__tests__/ipc-helpers.test.ts',
  'src/lib/__tests__/page-index.test.ts',
  'src/lib/__tests__/saved-views.test.ts',
  'src/lib/__tests__/starred-pages.test.ts',
  'src/lib/__tests__/template-utils.test.ts',
  'src/stores/__tests__/inline-property-commit.test.ts',
  'src/stores/__tests__/page-blocks.crud.test.ts',
  'src/stores/__tests__/page-blocks.duplicate.test.ts',
  'src/stores/__tests__/page-blocks.list-style.test.ts',
  'src/stores/__tests__/page-blocks.page-source.test.ts',
  'src/stores/__tests__/page-blocks.paste.test.ts',
  'src/stores/__tests__/page-blocks.split-indent.test.ts',
  'src/stores/__tests__/page-blocks.split-merge.test.ts',
  'src/stores/__tests__/undo.tag-page.test.ts',
]

const testSources = (): Array<[string, string]> => {
  const files = walkFiles('src', (name) => /\.test\.tsx?$/.test(name))
  // Fail closed: a walk that found nothing would pass both ratchets vacuously.
  expect(files.length, 'the walk over src/ found no test files').toBeGreaterThan(0)
  return files.map((f) => [f, stripComments(readFileSync(f, 'utf8'))])
}

describe('#4668 hand-stubbed invoke ratchet', () => {
  it('the set of files handing invoke a literal only shrinks', () => {
    const live = new Set(
      testSources()
        .filter(([, source]) => callsInvokeMock(source, STUB_CALL))
        .map(([f]) => f),
    )
    const baseline = new Set(DELIBERATE_EXCEPTIONS)

    const added = [...live].filter((f) => !baseline.has(f)).toSorted()
    const stale = [...baseline].filter((f) => !live.has(f)).toSorted()

    // One assertion, not two: a migrate-one-add-one PR drifts BOTH ways at
    // once, and a second `expect` would never run to report the half that
    // motivates listing the files at all.
    expect(
      { added, stale },
      '`added` — new file(s) hand `vi.mocked(invoke)` a literal, which nothing checks ' +
        'against the Rust surface. Stub through `mockInvokeCommands` ' +
        '(src/__tests__/helpers/invoke.ts) instead; it is typed against the generated ' +
        'command return types. If the test genuinely needs a shape the backend cannot ' +
        'produce, add it to DELIBERATE_EXCEPTIONS above WITH its reason.\n' +
        '`stale` — DELIBERATE_EXCEPTIONS entr(ies) no longer hand invoke a literal. Delete ' +
        'them; a stale entry lets the set drift back up and hides the migration that ' +
        'earned it.',
    ).toEqual({ added: [], stale: [] })
  })

  it('the set of files routing invoke by hand only shrinks (#7458)', () => {
    const live = new Set(
      testSources()
        .filter(([, source]) => callsInvokeMock(source, ROUTER_CALL))
        .map(([f]) => f),
    )
    // Fail closed: a detector that matches nothing reports every entry stale,
    // but an empty backlog would then pass. Retire this case with the backlog.
    expect(live.size, 'ROUTER_CALL matched no file: fix the detector').toBeGreaterThan(0)

    const baseline = new Set(ROUTER_BACKLOG)
    const added = [...live].filter((f) => !baseline.has(f)).toSorted()
    const stale = [...baseline].filter((f) => !live.has(f)).toSorted()

    expect(
      { added, stale },
      '`added` — new file(s) route `vi.mocked(invoke)` through a hand-written ' +
        '`mockImplementation((cmd) => …)`, whose answers nothing checks against the Rust ' +
        'surface. Use `mockInvokeCommands({ command: () => … })` ' +
        '(src/__tests__/helpers/invoke.ts) instead. ROUTER_BACKLOG never grows.\n' +
        '`stale` — ROUTER_BACKLOG entr(ies) no longer route invoke by hand. Delete them, ' +
        'so the backlog only shrinks.',
    ).toEqual({ added: [], stale: [] })
  })
})
