# Session 4914 — The seven leads of session 4907

Session 4907 left seven leads unverified. Each now has a test that failed on `main`'s code first; none was dropped.

- **Create under** (`PagesTreeSection.tsx`): opens the New page dialog on the row's path, as the Pages view does.
- **Embeds** (`use-embed-target.ts`, `EmbedContainer.tsx`): a lookup that failed settled as *Source unavailable*, the text for a purged block, and stayed so. It is now its own state with Retry. `not_found` from `get_block` still means purged. An error the backend answered with, unlike a thrown one, was not logged; both are now.
- **Remove old history** (`CompactionCard.tsx`): a failed load shows the shared error card with Retry, and no toast beside it (docs/UX.md: a load failure is reported once). A failed refresh after a compaction shows it too, since the numbers from before are wrong.
- **Confirm dialogs** (`ConfirmDialog.tsx`): Escape, an outside tap and the sheet's swipe wait for the action, as the disabled Cancel button did.
- **Android's Back** (`back-handlers.ts`): it recognised an overlay by Radix's `data-state="open"`, which the template picker does not carry; neither do the property value popup and the block menu on a tablet, so Back left the page under them. A dialog or menu now counts unless it says it is closing. Listboxes keep the old rule, because the graph and the search results are listboxes. The property key popup had no role at all and got one.
- **Blocked by** (`DependencyIndicator.tsx`): the title is stored with the blocker it names. It showed when the properties were read again in place, as after a sync with the agenda open.
- **Stream** (`useStreamDates.ts`): a space switch blanks the last space's days and shows the skeleton. It takes both spaces on Stream to see it: each space keeps its own journal view, so a switch between two different ones remounts. The remembered window goes too, or a window grown in the second space would make the way back fetch only its older days.

Old assertions replaced: two in `CompactionCard.test.tsx` pinned the load toast, and one each in `PageModeEditor.test.tsx` and `page-rendered.test.tsx` pinned *Source unavailable* for an embed whose read failed. Those two now hold both cases apart: a missing block has no Retry, a failed read has one.

Traps for a spec: `toBeVisible` passes on a dialog that is closing, until its exit animation ends, so the Escape spec passed on `main` until it read `data-state`. Android's Back reaches the app through a plugin channel the app hands over at launch; `android-phone.spec.ts` keeps it by an init script, which needs no change to the mock.

Mutants: Stryker on the changed lines, in a throwaway worktree with temporary modules, as session 4894 did: 85 mutants, 81 killed or timed out, 4 equivalent and recorded in `mutation-accepted.tsv`.
