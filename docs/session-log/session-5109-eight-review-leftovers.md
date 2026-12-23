# Session 5109 — Eight review leftovers

Eight small faults that the reviews of #7674, #7578, #7721, #7716, #7719, #7629, #7482 and #7678 had left open. Each premise was read in the code first; all eight faults are real, and one suggested fix was not right (#7719).

**What changed**

- *Add tag* and *Add property*: `Enter` on the name of one that is already there adds nothing. The pickers leave out what is there, so the first match was another one (`work` added `homework`). Another tag or property of exactly the typed name still wins, and a part of a name still takes the first match.
- The Agenda's *Overdue* date filter leaves out cancelled tasks, alone and with a range, as the *Overdue* group does.
- A page left before its first block is created takes no focus back. The block is still written to the page's store.
- Search on a phone draws its spinner in the field, before the clear button.
- In the week's list, a note block that goes does not hand the focus to a task.
- *Sync now* on a device's row says *Already syncing with …*.
- The Search hint and the *Add filter* menu suggest `path:2026-01-*`. No journal page is titled `Journal/…`.
- One Dark Pro's links are at lightness 0.77.

**Decisions and traps**

- `AddPropertyPopover` gets the held keys from its caller, not from the space's definitions: a key can be on a block with no definition.
- *Overdue* and the group still differ on a block with a date and no task state: the group lists it, the filter does not. `neq` needs a state, and #720 pinned it on purpose.
- The page's store outlives its view, so its own `rootParentId` cannot tell that the user has left. The hook holds the store on screen in a ref, as `use-block-zoom-empty-seed.ts` does. Only the focus waits on it: page mode unmounts the tree and still needs the block.
- #7719 asked for `closest('li[tabindex], section')`. The *Overdue* heading of the Agenda is an `<li>` with no `tabindex`, so its focus would be lost with it, and a note block would fall through to its day's `<section>`. `useKeepListFocus` leaves out what sits in a `.block-tree` inside the list instead. Inside the list, because a query's results sit in a block themselves.
- *Sync all* on the devices page stays silent about a busy device: its first call wakes a round with every device, so a later one can be busy because of the same press.
- 0.75, the figure in #7678, clears the muted and accent surfaces and not the canvas cards; amber still fails at 0.76.

**Edited assertions:** the two *Overdue* payload tests in `agenda-filters.test.ts` expected two filters and now expect three, one per closed state. `search-help.spec.ts` and `settings-phone.spec.ts` pin the hint's new text.

**Red first**, on `main`'s code unless a break is named:

| Test | Red |
| --- | --- |
| `PageTagSection.test.tsx`, `AddPropertyPopover.test.tsx`: Enter on a held name | `homework` added |
| `BlockPropertyDrawer`, `PagePropertyTable`, `TagPropertiesSection` tests, each with its `heldKeys` taken out | the other property added |
| `agenda-filters.test.ts`: both payloads, and the residual | two filters, not three; `overdue-cancelled` listed |
| `agenda-filter-builder.spec.ts` on the bridge: *Overdue* alone and with *Today* | *Design new dashboard*, cancelled, listed |
| `use-block-auto-create-first-block.test.ts`: view closed; other page opened | `NEW_1` focused |
| `SearchPanel.toggles.test.tsx`: the field says that it loads | no spinner |
| `useListKeyboardNavigation.test.ts`: a note block, and its day, removed | `task-1` and `task-3` focused |
| `DeviceManagement.test.tsx`: busy by the answer, by the channel | no toast |
| `FilterHelperPopover.test.tsx`: the hint in each language, and the menu's example, with `Journal/*` put back | no journal page found |
| `theme-contrast.test.ts`: One Dark Pro's links | 4.02 to 4.43 on nine surfaces |

Each guard was also broken alone with `just falsify`: the exact name first, the two halves of the page check, the containment check in `useKeepListFocus`, the phone-only spinner and the channel's state all go red. Stryker on `agenda-filters` leaves two survivors, both in `unionRanges` and older than this session (`<` against `<=` on equal dates).

**Ran:** typecheck, lint, the vitest files of what changed, and 24 related specs on the mock and on the bridge. The full lanes are CI's.
