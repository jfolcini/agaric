# Session 4692 — a scrollIntoView stub from another file reddened DiffDisplay

Session 4691's `just check-fe` failed twice on `DiffDisplay.test.tsx`'s "scrollIntoView is NOT called when target is fully visible in scrollable ancestor", with `called 3 times`. The file passed alone. This session finds the cause and fixes it.

## The cause

Five test files stubbed `Element.prototype.scrollIntoView = vi.fn()` and never put the original back: `heading-anchor.test.ts`, `external-link.test.ts`, `RichContentRenderer.test.tsx`, `AttachmentRenderer.test.tsx` and `RecordingCard.test.tsx`.

Under the `vmForks` pool each file gets its own happy-dom `Window`, but happy-dom 21 shares its element classes between windows: `new Window().HTMLElement.prototype` is the same object for every window in the process. A vm worker runs file after file in one process, so the stub outlived its file and stayed on the prototype for every later file in that worker.

`vi.spyOn` walks the prototype chain, and when the method it finds is already a mock it returns that mock rather than wrapping it (`@vitest/spy`'s `isMockFunction` early return). DiffDisplay's tests therefore all got the leaked `vi.fn()`:
- "scrolls the active hunk into view" called `mockRestore()` on it. That cleared its calls but left it installed, since it is not a spy with a descriptor to put back.
- The next two tests clicked next three times between them, uncounted by anyone, and the mock recorded all three.
- "is NOT called" got the same mock back from `vi.spyOn`, with three calls already on it.

Machine load had nothing to do with it. It only decided which files shared a worker with DiffDisplay.

## What shipped

Each of the five stubs is now `vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})`, restored when its test ends:
- `onTestFinished(() => scrollIntoView.mockRestore())` in `external-link`, `RichContentRenderer` and `AttachmentRenderer`;
- the `afterEach` that already called `vi.restoreAllMocks()` in `RecordingCard`;
- `mockRestore()` in the `afterEach` beside the `beforeEach` that installs it in `heading-anchor`.

DiffDisplay and its test are unchanged.

## Checks

- **Reproduction without load:** each of the five files paired with `DiffDisplay.test.tsx` in one worker (`--project vm --maxWorkers=1 --sequence.shuffle.files --sequence.seed=N`, picking a seed that orders the stubbing file first). All five failed the DiffDisplay test with `called 3 times`, the failure session 4691 saw. With the stubbing file second, it passed.
- **After the fix:** the same five pairings, same seeds, all pass.
- **Falsification of the rewritten stubs:** with `heading-anchor.ts` no longer calling `target.scrollIntoView`, all 8 tests that assert its `mock.contexts` went red (`expected [] to deeply equal [ <h2> ]`), across all five files.
- **Under load:** 24 busy loops on 16 cores. Ten shuffled seeds of the six files in one worker (load 10–27) all passed. So did `vitest related --run --sequence.shuffle.files src/stores/space.ts`, the selection that failed in session 4691: 525 files and 14,171 tests passed, with load at 46 by the end.
- `npm run typecheck`, oxlint and oxfmt are clean.

## Left as it is

`JournalPage.test.tsx`, `JournalPage.integration.test.tsx`, `EmbedEditInPlace.test.tsx`, `EditableBlock.test.tsx`, `select.test.tsx` and `test-setup.ts` assign a `scrollIntoView` stub only when the method is missing. happy-dom implements it, so those branches never run and leak nothing. Other prototype methods assigned without a restore would leak the same way. This session did not survey them, because none of them fails a test today.
