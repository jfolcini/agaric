# Session 5477 — unit tests that depend on their order

The maintainer asked for no unreliable and no slow test. This is the first half for Vitest: what fails by chance, or passes only because of the test before it. The slow ones are a pull request of their own.

CI's own red runs held no unreliable Vitest test: each was a fault of its pull request, or of the app and since fixed. Full runs in a shuffled order (`--sequence.shuffle`) with a busy processor failed 38 and 59 tests, all by order. The app was not at fault in any of them.

**Two causes made most of them, and `src/test-setup.ts` now takes them away before every test:**

- Zustand stores and storage outlived their test. `create` from `zustand` is wrapped, so a new store is covered without a line of its own. The resolve store writes to its maps in place, also to those `getInitialState()` hands back, so the reset gives out copies.
- `vi.clearAllMocks()` keeps what a test had a mock do (`mockReturnValue`, `mockRejectedValue`). `restoreMockImplementations` gives each mock back what its file loaded with.

That showed the reverse too: about twenty tests passed only on what an earlier one had left. Each now sets up what it needs.

**The rest, one by one:** an unrestored spy on `ReactRenderer.prototype.render`; toasts that Sonner shows again to the next `Toaster`; a sheet left open, which moves the focus a timer turn after it goes; a page store made at file level; a cut the clipboard module remembers; lazy chunks, which only the first test of a file waits for; a clipboard spied on before `userEvent.setup()` put its own in place; a mock calendar that kept the props of whichever calendar of the row loaded last; a drop's scroll, a frame late; what `keyboard-config` last read; and a Mac `navigator.platform` that was never taken back, as `getOwnPropertyDescriptor(navigator, …)` finds nothing to restore (spy on the getter instead).

Two of them look like faults of the app and are not. A page just made keeps what is typed for its editor for up to five seconds (`type-ahead.ts`): with the editor stubbed, the next test's keys were lost. React's first root puts a `selectionchange` listener on the document for good: `listenersLeftBy` blamed it on whichever hook ran first in its file, so four such tests failed alone.

**A wall-clock limit:** the link scan's test allowed 1,000 ms. It now pins `MAX_LINK_SCAN` itself, for links and pictures; the old test stayed green with the limit taken away.

Traps:

- Setting `currentSpaceId` swaps in that space's own tabs, journal date and mode. A test sets the space first and those after it.
- `--sequence.shuffle` and `--sequence.shuffle.tests` give different orders for one seed, so repeat a red run with the flag it ran with.
- Seeds find such tests slowly: eight full runs in, a new seed still showed some. A test that needs an earlier one shows at once when every test is the first of its file. Two probes did that for one cause each (mocks, which stayed; every `React.lazy` loading again, which did not, as it found two files), and `runTestSpecifications` of `vitest/node`, with one `testLines` per file and round, runs each test alone in one process.
- `mockReset: true` in the config is no substitute: 198 tests lose what their mock factories seed.
- The two tests of a left-over queue in `BlockPropertyEditor` need their order, so their `describe` is `{ shuffle: false }`.
- The fixed waits that remain (`BlockTree.scoped-property-invalidation`, `RescheduleDragSourceProvider`, `QueryBoard`, `usePageProperties`, `PageModeEditor`, `graph-reduced-motion`, `menu-sheet`, `matcher`) were read and stay: each is a timer that runs after the one it waits for, or shows that nothing came.

**Suites run:** the whole Vitest suite in its normal order (Pacific/Chatham, as CI), and eight times shuffled with a busy processor, over four time zones and dates from today to October. The last ones still failed tests; each passes on the seed that failed it. The changed files again after that. No Rust and no end-to-end test: the change is in unit tests alone.
