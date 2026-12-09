# Component test patterns

> Root [`src/__tests__/AGENTS.md`](../../__tests__/AGENTS.md) covers layers, commands, shared setup, naming, and quality standards. This file covers `src/components/__tests__/*.test.tsx`.

## File structure

Every component test starts with this skeleton:

```tsx
import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { axe } from '@/__tests__/helpers/axe'
import { emptyPage } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'

const mockedInvoke = vi.mocked(invoke)

beforeEach(() => {
  vi.clearAllMocks()
  // Reset any global Zustand store you touch — they are module singletons.
  useNavigationStore.setState({ currentView: 'journal', selectedBlockId: null })
  mockedInvoke.mockImplementation(mockInvokeCommands({ list_pages: () => [emptyPage] }))
})
```

Import `axe` from [`src/__tests__/helpers/axe.ts`](../../__tests__/helpers/axe.ts), not `vitest-axe`; the wrapper disables the `aria-hidden-focus` rule that Radix focus-guard sentinels trip.

## Querying

Prefer `getByRole`, then `getByText`, `getByPlaceholderText`, `getByTestId` (mocked sub-components only); `queryBy*` for absence. Scope with `within()` when a role/text appears twice (nav labels render in both sidebar and header): `within(document.querySelector('[data-slot="sidebar"]') as HTMLElement).getByText('Journal')`.

## User interaction

`userEvent`, not `fireEvent`; call `userEvent.setup()` before any DOM op, including `.focus()`. `fireEvent` only for non-user events (`blur`, a debounce-bypassing `change`).

A dnd-kit drag goes through `src/__tests__/helpers/pointer-drag.ts` (`dragToTarget`, `moveOver`, `releasePointer`), which aims at element centres: a hand-picked offset near an edge starts the container's auto-scroll and the drop misses.

## Async patterns

Components that `invoke` on mount, and updates from workers, timers or IPC callbacks (which React 19 does not flush in a bare `await` tick), need one of:

```tsx
expect(await screen.findByText('Loaded')).toBeInTheDocument()            // sync getBy → findBy
await waitFor(() => {                                                      // observable end state
  expect(container.querySelector('[data-slot="skeleton"]')).not.toBeInTheDocument()
})
await act(async () => { await new Promise((r) => setTimeout(r, 0)) })     // external source
```

Reference sites: `useGraphSimulation.test.ts` (act, worker), `SearchPanel.test.tsx` (act, timers), `BacklinkFilterBuilder.test.tsx` (waitFor, Radix popover). Loading states: `mockedInvoke.mockReturnValueOnce(new Promise(() => {}))`. Debounced inputs (SearchPanel, 300 ms): submit the form directly, or advance fake timers inside `act()`.

## Accessibility — every file gets an axe audit

Required by the `axe-presence` prek hook, including in a file split off an existing one:

```tsx
it('has no a11y violations', async () => {
  const { container } = render(<MyComponent />)
  await waitFor(async () => {
    expect(await axe(container)).toHaveNoViolations()
  })
})
```

One audit per distinct visual state (focused / unfocused, open / closed). axe cannot see focus loss: every dialog, menu, or popover test that closes it (confirm, cancel, Escape) asserts `document.activeElement` is back on the trigger. A dialog opened from a store or a shortcut has no `Dialog.Trigger`, so Radix returns focus to `<body>`: handle `onCloseAutoFocus` and focus the captured opener while focus is still on `<body>`, so a close that navigated keeps its focus (`CommandPalette.tsx`). The vitest DOM does not reproduce Radix's close-time focus, so pin it with `toBeFocused()` in Playwright.

Informative text never fades through `opacity-*` or a `/NN` alpha on its colour token: `text-muted-foreground` already sits near 4.5:1. The vitest DOM computes no colour, so only an axe run in Playwright measures it (`e2e/closed-task-contrast.spec.ts`).

## Mocking

### Tauri IPC

Stub per command with `mockInvokeCommands` ([root § Shared setup](../../__tests__/AGENTS.md#shared-setup-srctest-setupts)). The `ipc-error-path-coverage` prek hook requires every test file for a component that invokes Tauri to carry at least one `mockRejectedValue*` / `Promise.reject` / `throw` test.

### Component mocks

TipTap does not render in the test DOM; mock it and other heavy children at module level:

```tsx
vi.mock('@tiptap/react', () => ({
  EditorContent: ({ editor }: { editor: unknown }) =>
    editor != null ? <div data-testid="editor-content">TipTap Editor</div> : null,
}))
```

A mock of a third-party library fails with the shape the library really throws, read from its source: `html5-qrcode` reports a `getUserMedia` failure as a string, and an `Error`-shaped mock hid a mapping that never matched.

### Virtualized lists (`@tanstack/react-virtual`)

The test DOM gives the scroll container zero height, so the real `useVirtualizer` renders no rows. `vi.mock('@tanstack/react-virtual', () => mockReactVirtual())` from [`src/__tests__/mocks/react-virtual.ts`](../../__tests__/mocks/react-virtual.ts) renders every row; `{ windowSize: 80 }` mounts the first N (getter accepted); `{ scrollToOffset }` captures calls — pass `vi.hoisted` spies.

### Toast (sonner) and Radix Select

Both are mocked globally. To assert on toasts, `vi.mocked(toast.error)` from a direct `sonner` import (tests may; production code goes through `@/lib/notify`, enforced by `no-direct-sonner-import`). A per-file `vi.mock` of either overrides the shared one.

## Changing components

- **Adding an enum value** (property type, task state): grep every site that lists its siblings and drive the add flow in a test; prefer one exported set over repeated literals.
- **The React Compiler is off under vitest** (`vite.config.ts`), so what it memoises looks right in a unit test and stale in the app: a `react/*` lint fix, a store `getState()` or ref read during render (read it in the handler and keep it in state), a `Date.now()` inside a render-time call (take `now` from `useMinuteClock`), a value read through a store's stable function (`useResolveStore((s) => s.resolveTitle)`: subscribe to the value, as `useRefTitle` does). Verify with e2e ([`docs/architecture/frontend.md` § The hazard](../../../docs/architecture/frontend.md#the-hazard-a-reactrefs-fix-can-switch-the-react-compiler-on-4469)).
- **A heavy module (`ui/command`, TipTap) reaches a boot-path component (`TabBar`, `BlockTree`) only through `lazy()`**: `BlockTree.lazy-editor-import-graph.test.ts` fails a static import, and a vitest run of the component alone skips it. A preloaded overlay uses `lazyWithPreload` (`src/lib/lazy-with-preload.ts`): a `lazy(() => loadX().then(…))` factory returns a new promise, so the first render always suspends.
- **React bubbles a portal's events to its ancestors in the React tree**, outside their DOM. An ancestor handler that acts on a press or key checks `e.currentTarget.contains(e.target as Node)` first (`CanvasView.tsx`, `SelectionToolbar.tsx`), or a dialog or menu portalled from inside it triggers it.
- **IME and touch behaviour** cannot be verified in happy-dom or desktop Chromium: unit-test the math, and say in the PR that device verification is pending.

## Test-asserted production patterns

Production-code rules pinned by tests here; each fixed a shipped bug. Optimistic rollback rules are in [`src/stores/AGENTS.md`](../../stores/AGENTS.md).

1. **Capture editor / store state before any `await`** — the user may have typed or moved by the time it resolves.
2. **Re-entrancy guard on async handlers** via a hook-level `useRef` (`if (inProgress.current) return`); double Enter / double click must not duplicate.
3. **`flushSync()` around `edit()` + `splitBlock()` in editor blur**, so the store update lands before React unmounts the editor.
4. **`onPointerDown` (with `onClick` keyboard fallback)** for buttons that must fire before a focus/blur cycle, e.g. delete in a hover gutter.
5. **Capture-phase keydown on `parentElement`** for handlers that must beat ProseMirror (Enter for block split); they yield while a suggestion popup is open.
6. **Blur splitting uses `shouldSplitOnBlur()`**, not `content.includes('\n')` — code blocks contain newlines. `useEditorBlur`'s early-persist path checks it too, or `edit()` and `splitBlock()` both run.
7. **Editor-area overlays carry `data-editor-portal=""`** on their outermost portal element (`EDITOR_PORTAL_SELECTOR`, `src/editor/editor-portal.ts`), or clicking them fires `handleBlur`.
8. **`Dialog` for modals with text inputs; `AlertDialog` only for confirm/cancel** — its focus trap makes input `autoFocus` unreliable.
9. **`null`, not `undefined`, for Rust `Option<T>` args.** `commands.*` passes what you give it; only a few `@/lib/ipc-helpers` wrappers (`createBlock`) normalize with `?? null`.
10. **Fetched state carries the key it was fetched for** (space, page, date range) and is compared in render. `JournalPage` and the page property table stay mounted across a switch, so state that does not carry its key renders, or acts on, the old key's data in the first render after a switch. Test the switch while mounted.
11. **A `BlockTree` listener runs once per mounted tree**, and the journal week and stream views mount one per day. Subscribe only to ids the tree's page store owns; a clipboard or selection handler acts only in the tree that owns the selection anchor; context-bag handlers read changing values from refs. Test with two trees mounted, and pin per-row render counts (`src/components/editor/__tests__/BlockTree.focus-renders.test.tsx`).
12. **A block's page is `block.page_id`, never `parent_id`.** A content block's parent is a block, which `load_page_subtree` accepts and answers with an empty subtree. Fixtures give every content block a `page_id`.
13. **A control that belongs to one block (a chip, a `+N` badge) calls its `BlockActions` callback with its own id** (`onShowProperties(blockId)`, `onOpenDatePicker(blockId, mode)`), never a command-bus event (`dispatchBlockCommand`), which acts on the focused block. Test it on a block other than the one being edited.
