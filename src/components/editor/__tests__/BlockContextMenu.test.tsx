/**
 * Tests for BlockContextMenu component.
 *
 * Validates:
 *  - Renders all menu items when callbacks are wired
 *  - Clicking Delete calls onDelete
 *  - Clicking Indent calls onIndent
 *  - Clicking Dedent calls onDedent
 *  - Clicking Set as TODO calls onToggleTodo
 *  - Clicking Set priority P1 calls onTogglePriority
 *  - Clicking Move Up calls onMoveUp
 *  - Clicking Move Down calls onMoveDown
 *  - Clicking Collapse/Expand calls onToggleCollapse
 *  - State-aware labels for TODO and Priority
 *  - Keyboard navigation (ArrowDown/Up, Home, End, Enter)
 *  - Shortcut hints rendered
 *  - Separators between groups
 *  - Collapse/Expand only shown when hasChildren
 *  - Clicking outside closes the menu
 *  - Pressing Escape closes the menu
 *  - Menu is rendered via portal (into document.body)
 *  - Position is correctly applied
 *  - a11y: axe audit passes
 */

import { invoke } from '@tauri-apps/api/core'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import type { BlockActions } from '@/components/block-tree/use-block-actions'
import { BlockContextMenu, type BlockContextMenuProps } from '@/components/editor/BlockContextMenu'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useOpenLinkInNewTab } from '@/hooks/useOpenInBackgroundTab'
import { SidePaneProvider, useSidePane } from '@/hooks/useSidePane'
import { registerActiveDraftFlush } from '@/lib/active-draft-flush'
import { openAttachmentLink } from '@/lib/attachment-utils'
import type { NavigateToPageFn } from '@/lib/block-events'
import { writeCopy, writeText } from '@/lib/clipboard'
import { t } from '@/lib/i18n'
import { resetAllShortcuts, setCustomShortcut } from '@/lib/keyboard-config'
import { logger } from '@/lib/logger'
import { openUrl } from '@/lib/open-url'
import { __resetPlatformCacheForTests, isMac } from '@/lib/platform'
import { PREFERENCES, removePreference, writePreference } from '@/lib/preferences'
import { overlayBackHandler } from '@/stores/back-handlers'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore, PageBlockContext } from '@/stores/page-blocks'
import { useTabsStore } from '@/stores/tabs'

vi.mock('@floating-ui/dom', () => ({
  // Base impl resolves anchor coords AND runs any size() middleware's `apply`
  // against the real floating element with a short available height, so the
  // #987 max-height/scroll wiring is exercised exactly as in production
  // (the real computePosition invokes size's apply during layout).
  computePosition: vi.fn(
    (_ref: unknown, floating: HTMLElement, opts?: { middleware?: unknown[] }) => {
      for (const m of opts?.middleware ?? []) {
        if (m && typeof m === 'object' && '_sizeApply' in m) {
          ;(m as { _sizeApply: (a: unknown) => void })._sizeApply({
            availableHeight: 150,
            elements: { floating },
          })
        }
      }
      return Promise.resolve({ x: 0, y: 0 })
    },
  ),
  flip: vi.fn(() => ({})),
  shift: vi.fn(() => ({})),
  offset: vi.fn(() => ({})),
  size: vi.fn((opts: { apply: (a: unknown) => void }) => ({ _sizeApply: opts.apply })),
  // `autoUpdate(reference, floating, update)` invokes `update` once
  // synchronously and returns a cleanup function. Mirror that behavior
  // in the test mock so positioning is exercised exactly as in
  // production but without the resize/scroll listeners.
  autoUpdate: vi.fn((_ref: unknown, _floating: unknown, update: () => void) => {
    update()
    return () => {}
  }),
}))

// Mock the clipboard wrapper used by the "Copy URL" menu item so the test
// does not depend on `@tauri-apps/plugin-clipboard-manager` IPC.
vi.mock('@/lib/clipboard', () => ({
  writeText: vi.fn().mockResolvedValue(undefined),
  writeCopy: vi.fn().mockResolvedValue(undefined),
  rememberCopy: vi.fn(),
}))
const mockedWriteText = vi.mocked(writeText)
const mockedWriteCopy = vi.mocked(writeCopy)

// Mock the openUrl wrapper used by the "Open link" menu item so the test does
// not depend on `@tauri-apps/plugin-opener` IPC.
vi.mock('@/lib/open-url', () => ({
  openUrl: vi.fn().mockResolvedValue(true),
}))
const mockedOpenUrl = vi.mocked(openUrl)

vi.mock('@/lib/attachment-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/attachment-utils')>()),
  openAttachmentLink: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: vi.fn(() => false) }))

const mockedOpenAttachmentLink = vi.mocked(openAttachmentLink)

/** What has the focus: a key a user presses goes there. */
const focused = (): Element => document.activeElement ?? document.body

beforeEach(() => {
  vi.clearAllMocks()
  mockedWriteText.mockResolvedValue(undefined)
  mockedWriteCopy.mockResolvedValue(undefined)
  mockedOpenUrl.mockResolvedValue(true)
  vi.mocked(useIsTouch).mockReturnValue(false)
  // The menu now reads the global selection from the store when no
  // explicit `selectedBlockIds` prop is passed. Reset it so prop-less tests see
  // an empty (single-block) selection and don't leak between cases.
  useBlockStore.getState().clearSelected()
  // The menu opens from the keyboard here, so it focuses its first row; the
  // pointer opening is `BlockContextMenu opening focus` below.
  fireEvent.keyDown(document.body, { key: 'ContextMenu' })
})

// A2 — the menu now takes a single `actions: BlockActions` bag instead
// of ~15 individual callback props. To keep the (many) existing test call sites
// readable, `renderMenu` still accepts the action callbacks FLAT (e.g.
// `renderMenu({ onMerge: vi.fn() })`) and folds them into the bag internally;
// the returned `props` re-expose those callbacks flat too, so assertions like
// `expect(props.onDelete).toHaveBeenCalledWith(...)` keep working.
const ACTION_KEYS = [
  'onOpenLinkInNewTab',
  'onDelete',
  'onIndent',
  'onDedent',
  'onToggleTodo',
  'onTogglePriority',
  'onToggleCollapse',
  'onMoveUp',
  'onMoveDown',
  'onMerge',
  'onShowHistory',
  'onShowProperties',
  'onZoomIn',
  'onTurnInto',
  'onDuplicate',
  'onBatchDelete',
  'onOpenDatePicker',
  'onSetDueDate',
  'onSelect',
] as const satisfies ReadonlyArray<keyof BlockActions>

type ActionKey = (typeof ACTION_KEYS)[number]
const ACTION_KEY_SET = new Set<string>(ACTION_KEYS)

// Structural / non-action props of the menu.
type StructuralOverrides = Omit<BlockContextMenuProps, 'actions'>
// Flat-action overrides: any BlockActions key, individually settable.
type ActionOverrides = { [K in ActionKey]?: BlockActions[K] | undefined }
type MenuOverrides = { [K in keyof StructuralOverrides]?: StructuralOverrides[K] | undefined } & {
  [K in keyof ActionOverrides]?: ActionOverrides[K]
} & { actions?: BlockActions | undefined }

/**
 * `wrap` (optional) — wraps the menu in extra providers. Used by the
 * content-copy and bulk-mode suites to supply a `PageBlockContext`; every other
 * call site renders the menu bare.
 */
/** A menu row's trailing hint, by its whole text: its keycaps and any note. */
function rowHint(menu: HTMLElement, text: string): HTMLElement | null {
  return within(menu).queryByText(
    (_, el) => el?.parentElement?.getAttribute('role') === 'menuitem' && el.textContent === text,
  )
}

/** Open *Copy as*, for the rows under it. */
function openCopyAs(): void {
  fireEvent.click(screen.getByText(t('contextMenu.copyAs')))
}

function renderMenu(
  overrides: MenuOverrides = {},
  wrap: (children: React.ReactElement) => React.ReactElement = (c) => c,
) {
  const structuralDefaults = {
    blockId: 'BLOCK_01' as string,
    position: { x: 100, y: 200 },
    onClose: vi.fn(),
    hasChildren: true,
    isCollapsed: false,
    todoState: null as string | null,
    priority: null as string | null,
  }
  const actionDefaults: BlockActions = {
    onDelete: vi.fn(),
    onIndent: vi.fn(),
    onDedent: vi.fn(),
    onToggleTodo: vi.fn(),
    onTogglePriority: vi.fn(),
    onToggleCollapse: vi.fn(),
    onMoveUp: vi.fn(),
    onMoveDown: vi.fn(),
  }

  // Split the flat overrides into action vs. structural buckets.
  const actionOverrides: Partial<BlockActions> = {}
  const structuralOverrides: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(overrides)) {
    if (key === 'actions') continue
    if (ACTION_KEY_SET.has(key)) {
      ;(actionOverrides as Record<string, unknown>)[key] = value
    } else {
      structuralOverrides[key] = value
    }
  }

  // Build the action bag (defaults + per-action overrides + an explicit
  // `actions` bag override, the last winning). Drop keys explicitly set to
  // undefined so a missing action is truly absent from the bag.
  const actions: BlockActions = {
    ...actionDefaults,
    ...actionOverrides,
    ...overrides.actions,
  }
  for (const key of Object.keys(actions) as (keyof BlockActions)[]) {
    if (actions[key] === undefined) {
      delete actions[key]
    }
  }

  const structural = { ...structuralDefaults, ...structuralOverrides }
  for (const key of Object.keys(structural) as (keyof typeof structural)[]) {
    if (structural[key] === undefined) {
      delete structural[key]
    }
  }

  const finalProps = { ...structural, actions } as BlockContextMenuProps
  const result = render(wrap(<BlockContextMenu {...finalProps} />))
  // Re-expose the action callbacks flat on `props` so existing assertions
  // (`props.onDelete`, `props.onMerge`, …) keep working unchanged.
  return { ...result, props: { ...finalProps, ...actions } }
}

/**
 * Bulk mode spans only selected blocks the page store holds, so a bulk
 * test mounts the menu under a page holding `ids` (pass as `renderMenu`'s `wrap`).
 */
function onPageHolding(ids: string[]) {
  const store = createPageBlockStore('PAGE_1')
  store.setState({ blocks: ids.map((id) => makeBlock({ id })) })
  return (children: React.ReactElement) => (
    <PageBlockContext.Provider value={store}>{children}</PageBlockContext.Provider>
  )
}

// Move up / Move down / Duplicate / Merge are collapsed behind a "Move &
// arrange" disclosure toggle. Expand it so the nested rows become reachable.
async function expandMoveArrange(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.moveArrange')) }))
}

describe('BlockContextMenu', () => {
  it('renders all menu items when all callbacks are wired', async () => {
    const user = userEvent.setup()
    renderMenu()

    const menu = screen.getByRole('menu')
    // Top-level rows.
    expect(within(menu).getByText(t('contextMenu.delete'), { ignore: 'kbd' })).toBeInTheDocument()
    expect(within(menu).getByText(t('contextMenu.collapse'))).toBeInTheDocument()
    expect(within(menu).getByText(t('contextMenu.setTodo'))).toBeInTheDocument()
    expect(within(menu).getByText(t('contextMenu.setPriority1'))).toBeInTheDocument()
    // Indent / Dedent / Move up / Move down are nested under the "Move &
    // arrange" disclosure toggle and surface only when it expands.
    expect(within(menu).getByText(t('contextMenu.moveArrange'))).toBeInTheDocument()
    expect(within(menu).queryByText(t('contextMenu.indent'))).not.toBeInTheDocument()
    expect(within(menu).queryByText(t('contextMenu.dedent'))).not.toBeInTheDocument()
    expect(within(menu).queryByText(t('contextMenu.moveUp'))).not.toBeInTheDocument()
    expect(within(menu).queryByText(t('contextMenu.moveDown'))).not.toBeInTheDocument()

    await expandMoveArrange(user)
    expect(within(menu).getByText(t('contextMenu.indent'))).toBeInTheDocument()
    expect(within(menu).getByText(t('contextMenu.dedent'))).toBeInTheDocument()
    expect(within(menu).getByText(t('contextMenu.moveUp'))).toBeInTheDocument()
    expect(within(menu).getByText(t('contextMenu.moveDown'))).toBeInTheDocument()
  })

  it('clicking Delete calls onDelete with blockId and closes menu', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu()

    await user.click(screen.getByText(t('contextMenu.delete'), { ignore: 'kbd' }))

    expect(props.onDelete).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onClose).toHaveBeenCalled()
  })

  it('clicking Indent calls onIndent with blockId and closes menu', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu()

    // Indent is nested under the "Move & arrange" disclosure.
    await expandMoveArrange(user)
    await user.click(screen.getByText(t('contextMenu.indent')))

    expect(props.onIndent).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onClose).toHaveBeenCalled()
  })

  it('clicking Dedent calls onDedent with blockId and closes menu', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu()

    // Dedent is nested under the "Move & arrange" disclosure.
    await expandMoveArrange(user)
    await user.click(screen.getByText(t('contextMenu.dedent')))

    expect(props.onDedent).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onClose).toHaveBeenCalled()
  })

  it('clicking Set as TODO calls onToggleTodo with blockId and closes menu', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu()

    await user.click(screen.getByText(t('contextMenu.setTodo')))

    expect(props.onToggleTodo).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onClose).toHaveBeenCalled()
  })

  it('clicking Set priority P1 calls onTogglePriority with blockId and closes menu', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu()

    await user.click(screen.getByText(t('contextMenu.setPriority1')))

    expect(props.onTogglePriority).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onClose).toHaveBeenCalled()
  })

  it.each(['1', '2'])('at priority %s, No priority takes it off in one step', async (priority) => {
    const onTogglePriority = vi.fn()
    const { props } = renderMenu({ priority, onTogglePriority })

    await userEvent.setup().click(screen.getByText(t('blockContext.noPriority')))

    const [id, next] = onTogglePriority.mock.calls[0] ?? []
    expect([id, next(priority)]).toEqual(['BLOCK_01', null])
    expect(props.onClose).toHaveBeenCalled()
  })

  it.each([null, '3'])('at priority %s, there is no second entry for none', (priority) => {
    renderMenu({ priority })
    expect(screen.queryByText(t('blockContext.noPriority'))).not.toBeInTheDocument()
  })

  it('clicking Move Up calls onMoveUp with blockId and closes menu', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu()

    // Move up is nested under the "Move & arrange" disclosure.
    await expandMoveArrange(user)
    await user.click(screen.getByText(t('contextMenu.moveUp')))

    expect(props.onMoveUp).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onClose).toHaveBeenCalled()
  })

  it('clicking Move Down calls onMoveDown with blockId and closes menu', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu()

    // Move down is nested under the "Move & arrange" disclosure.
    await expandMoveArrange(user)
    await user.click(screen.getByText(t('contextMenu.moveDown')))

    expect(props.onMoveDown).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onClose).toHaveBeenCalled()
  })

  it('clicking Collapse calls onToggleCollapse with blockId and closes menu', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu({ hasChildren: true, isCollapsed: false })

    await user.click(screen.getByText(t('contextMenu.collapse')))

    expect(props.onToggleCollapse).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onClose).toHaveBeenCalled()
  })

  it('clicking Expand calls onToggleCollapse when isCollapsed is true', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu({ hasChildren: true, isCollapsed: true })

    await user.click(screen.getByText(t('contextMenu.expand')))

    expect(props.onToggleCollapse).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onClose).toHaveBeenCalled()
  })

  // ── State-aware labels ──────────────────────────────────────────

  it('shows "TODO → DOING" when todoState is TODO', () => {
    renderMenu({ todoState: 'TODO' })
    expect(screen.getByText(t('contextMenu.todoToDoing'))).toBeInTheDocument()
  })

  it('shows "DOING → DONE" when todoState is DOING', () => {
    renderMenu({ todoState: 'DOING' })
    expect(screen.getByText(t('contextMenu.doingToDone'))).toBeInTheDocument()
  })

  it('shows "DONE → CANCELLED" when todoState is DONE', () => {
    renderMenu({ todoState: 'DONE' })
    expect(screen.getByText(t('contextMenu.doneToCancelled'))).toBeInTheDocument()
  })

  it('shows "CANCELLED → Clear" when todoState is CANCELLED', () => {
    renderMenu({ todoState: 'CANCELLED' })
    expect(screen.getByText(t('contextMenu.cancelledToClear'))).toBeInTheDocument()
  })

  it('shows "Priority P1 → P2" when priority is 1', () => {
    renderMenu({ priority: '1' })
    expect(screen.getByText(t('contextMenu.priority1To2'))).toBeInTheDocument()
  })

  it('shows "Priority P2 → P3" when priority is 2', () => {
    renderMenu({ priority: '2' })
    expect(screen.getByText(t('contextMenu.priority2To3'))).toBeInTheDocument()
  })

  it('shows "Priority P3 → Clear" when priority is 3', () => {
    renderMenu({ priority: '3' })
    expect(screen.getByText(t('contextMenu.priority3ToClear'))).toBeInTheDocument()
  })

  it('says a priority outside 1 to 3 will be taken away', () => {
    renderMenu({ priority: 'A' })
    expect(screen.getByRole('menuitem', { name: /^No priority/ })).toBeInTheDocument()
    expect(screen.queryByText(t('contextMenu.setPriority1'))).not.toBeInTheDocument()
  })

  // ── Collapse/Expand visibility ─────────────────────────────────

  it('does not show Collapse/Expand when hasChildren is false', () => {
    renderMenu({ hasChildren: false })
    expect(screen.queryByText(t('contextMenu.collapse'))).not.toBeInTheDocument()
    expect(screen.queryByText(t('contextMenu.expand'))).not.toBeInTheDocument()
  })

  it('shows Collapse when hasChildren is true and isCollapsed is false', () => {
    renderMenu({ hasChildren: true, isCollapsed: false })
    expect(screen.getByText(t('contextMenu.collapse'))).toBeInTheDocument()
  })

  it('shows Expand when hasChildren is true and isCollapsed is true', () => {
    renderMenu({ hasChildren: true, isCollapsed: true })
    expect(screen.getByText(t('contextMenu.expand'))).toBeInTheDocument()
  })

  it('shows Zoom in for a leaf block (hasChildren false) when onZoomIn is provided', () => {
    renderMenu({ hasChildren: false, onZoomIn: vi.fn() })
    expect(screen.getByText(t('contextMenu.zoomIn'))).toBeInTheDocument()
    expect(screen.queryByText(t('contextMenu.collapse'))).not.toBeInTheDocument()
    expect(screen.queryByText(t('contextMenu.expand'))).not.toBeInTheDocument()
  })

  // ── Keyboard navigation ─────────────────────────────────────────

  it('ArrowDown moves focus to next item', () => {
    renderMenu()

    const items = screen.getAllByRole('menuitem')
    // First item should be focused initially
    expect(items[0]).toHaveFocus()

    fireEvent.keyDown(focused(), { key: 'ArrowDown' })
    expect(items[1]).toHaveFocus()
  })

  it('a letter moves focus to the next item that starts with it, and the arrows go on from there', () => {
    renderMenu({ onTurnInto: vi.fn() })
    const menu = screen.getByRole('menu')
    fireEvent.keyDown(menu, { key: 't' })
    // The row's name ends in its shortcut.
    const turnInto = screen.getByRole('menuitem', { name: /^Turn into/ })
    expect(turnInto).toHaveFocus()
    const items = screen.getAllByRole('menuitem')
    fireEvent.keyDown(turnInto, { key: 'ArrowDown' })
    expect(items[items.indexOf(turnInto) + 1]).toHaveFocus()
  })

  it('ArrowUp moves focus to previous item (wraps)', () => {
    renderMenu()

    const items = screen.getAllByRole('menuitem')
    // First item focused, ArrowUp wraps to last
    fireEvent.keyDown(focused(), { key: 'ArrowUp' })
    expect(items.at(-1)).toHaveFocus()
  })

  it('Home moves focus to first item', () => {
    renderMenu()

    const menu = screen.getByRole('menu')
    // Move down a couple times first
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    fireEvent.keyDown(menu, { key: 'ArrowDown' })

    fireEvent.keyDown(menu, { key: 'Home' })
    const items = screen.getAllByRole('menuitem')
    expect(items[0]).toHaveFocus()
  })

  it('End moves focus to last item', () => {
    renderMenu()

    fireEvent.keyDown(focused(), { key: 'End' })
    const items = screen.getAllByRole('menuitem')
    expect(items.at(-1)).toHaveFocus()
  })

  it('ArrowDown wraps from last item to first', () => {
    renderMenu()

    const menu = screen.getByRole('menu')
    const items = screen.getAllByRole('menuitem')
    // Move to last item
    fireEvent.keyDown(menu, { key: 'End' })
    expect(items.at(-1)).toHaveFocus()

    // ArrowDown should wrap to first
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(items[0]).toHaveFocus()
  })

  it('Enter activates the focused menu item', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu()

    // With no copy wired the menu starts with Copy link.
    await user.keyboard('{Enter}')

    await waitFor(() => expect(props.onClose).toHaveBeenCalled())
    expect(mockedWriteCopy).toHaveBeenCalledWith(
      expect.objectContaining({ documentText: '((BLOCK_01))' }),
    )
  })

  it('#217 A1 — destructive Delete is the last item, never the first', () => {
    renderMenu()
    const items = screen.getAllByRole('menuitem')
    expect(items.length).toBeGreaterThan(1)
    // Delete sits at the bottom so it can't be mis-clicked / Enter-activated
    // on open; the first item is a non-destructive action.
    expect(items.at(-1)).toHaveTextContent(t('contextMenu.delete'))
    // Only the red hover: beside the plain one, the order of the CSS would decide.
    expect(items.at(-1)).toHaveClass('hover:bg-destructive/10')
    expect(items.at(-1)).not.toHaveClass('hover:bg-accent')
    expect(items[0]).not.toHaveTextContent(t('contextMenu.delete'))
  })

  // ── Shortcut hints ──────────────────────────────────────────────

  it('renders shortcut hints for top-level items', async () => {
    // Wire the actions whose hints were previously missing
    // (merge, zoom-in) so we can assert their newly-added shortcut hints too.
    const user = userEvent.setup()
    renderMenu(
      {
        onMerge: vi.fn(),
        onZoomIn: vi.fn(),
        onShowHistory: vi.fn(),
        selectedBlockIds: ['BLOCK_01'],
      },
      onPageHolding(['BLOCK_01']),
    )

    const menu = screen.getByRole('menu')
    // Hints on rows that stay top-level (tasks, view, history, delete).
    expect(within(menu).getByText('Ctrl+.')).toBeInTheDocument()
    expect(rowHint(menu, 'Ctrl+Enter/Ctrl+L')).toBeInTheDocument()
    // Alternation notation, no longer the ambiguous "1-3".
    expect(rowHint(menu, 'Ctrl+Shift+1/2/3')).toBeInTheDocument()
    expect(rowHint(menu, 'Ctrl+Shift+1-3')).not.toBeInTheDocument()
    // The key of a selected block.
    expect(rowHint(menu, 'Delete/Backspace')).toBeInTheDocument()
    // Zoom-in hint (Alt+.).
    expect(within(menu).getByText('Alt+.')).toBeInTheDocument()
    // Block-history keyboard binding hint.
    expect(within(menu).getByText('Ctrl+Shift+Y')).toBeInTheDocument()

    // Indent / Dedent moved behind the "Move & arrange" disclosure; their hints
    // surface once it expands.
    expect(within(menu).queryByText('Tab')).not.toBeInTheDocument()
    expect(within(menu).queryByText('Shift+Tab')).not.toBeInTheDocument()
    await expandMoveArrange(user)
    expect(within(menu).getByText('Tab')).toBeInTheDocument()
    expect(within(menu).getByText('Shift+Tab')).toBeInTheDocument()
  })

  it('hints no key for Delete on a block that is not selected: there they edit its text', () => {
    renderMenu({ selectedBlockIds: ['OTHER'] }, onPageHolding(['BLOCK_01', 'OTHER']))
    const menu = screen.getByRole('menu')
    expect(within(menu).getByText(t('contextMenu.delete'))).toBeInTheDocument()
    expect(rowHint(menu, 'Delete/Backspace')).toBeNull()
  })

  it('hints Backspace for Delete where the menu names its rows: a selection has no key there', () => {
    renderMenu({ actionIds: new Set(['delete']) })
    expect(rowHint(screen.getByRole('menu'), 'Backspace (when empty)')).toBeInTheDocument()
  })

  it('hints a key set for Indent, and no key for Dedent while Tab does not indent', async () => {
    setCustomShortcut('indentBlock', 'Ctrl + Alt + J')
    writePreference(PREFERENCES.tabIndentsBlocks, false)
    onTestFinished(() => {
      resetAllShortcuts()
      removePreference(PREFERENCES.tabIndentsBlocks)
    })
    const user = userEvent.setup()
    renderMenu()
    await expandMoveArrange(user)

    const row = (label: string) =>
      within(screen.getByRole('menu')).getByText(label).closest('[role="menuitem"]') as HTMLElement
    expect(row(t('contextMenu.indent')).querySelector('kbd')).toHaveTextContent('Ctrl+Alt+J')
    expect(row(t('contextMenu.dedent')).querySelector('kbd')).toBeNull()
  })

  // The hints are no longer hardcoded literals; they are sourced from
  // the keyboard catalog via `getShortcutKeys(id)`, so a user rebind shows up
  // immediately and the platform modifier glyph (⌘ on macOS) is respected.
  describe('#1728 — shortcut hints reflect the live catalog binding', () => {
    const originalUserAgentData = Object.getOwnPropertyDescriptor(navigator, 'userAgentData')

    afterEach(() => {
      // Drop any override + platform spoofing so later tests see defaults.
      resetAllShortcuts()
      if (originalUserAgentData) {
        Object.defineProperty(navigator, 'userAgentData', originalUserAgentData)
      } else {
        // jsdom has no userAgentData by default; remove the spoof we set.
        Reflect.deleteProperty(navigator, 'userAgentData')
      }
      __resetPlatformCacheForTests()
    })

    it('reflects a user rebind of a context-menu action', async () => {
      // Indent block has no default key; its row shows Tab until it gets one.
      const user = userEvent.setup()
      setCustomShortcut('indentBlock', 'Alt + Shift + Arrow Right')
      renderMenu()
      const menu = screen.getByRole('menu')
      // Indent lives behind the "Move & arrange" disclosure; expand to reveal it.
      await expandMoveArrange(user)
      // The key given to it is shown in Tab's place.
      expect(within(menu).getByText('Alt+Shift+→')).toBeInTheDocument()
      expect(within(menu).queryByText('Tab')).not.toBeInTheDocument()
    })

    it('uses the ⌘ glyph for the Ctrl modifier on macOS', () => {
      // Spoof macOS via UA-CH so `isMac()` holds and `Kbd` draws ⌘ (mirrors platform.test.ts).
      Object.defineProperty(navigator, 'userAgentData', {
        value: { platform: 'macOS' },
        configurable: true,
        writable: true,
      })
      __resetPlatformCacheForTests()
      expect(isMac()).toBe(true)
      renderMenu()
      const menu = screen.getByRole('menu')
      // Collapse/expand hint becomes ⌘. instead of Ctrl+.
      expect(within(menu).getByText('⌘.')).toBeInTheDocument()
      expect(within(menu).queryByText('Ctrl+.')).not.toBeInTheDocument()
    })
  })

  it('#1109 — surfaces the move/merge hints once "Move & arrange" is expanded', async () => {
    // The move/merge shortcut hints (the primary discoverability path
    // for those chords) must NOT be dropped — they relocate behind the
    // "Move & arrange" disclosure and appear when it expands.
    const user = userEvent.setup()
    renderMenu({ onMerge: vi.fn() })

    const menu = screen.getByRole('menu')
    // Collapsed: the nested hints are not yet rendered.
    expect(within(menu).queryByText('Ctrl+Shift+↑')).not.toBeInTheDocument()
    expect(within(menu).queryByText('Ctrl+Shift+↓')).not.toBeInTheDocument()
    expect(rowHint(menu, 'Backspace (at start)')).not.toBeInTheDocument()

    await expandMoveArrange(user)

    expect(within(menu).getByText('Ctrl+Shift+↑')).toBeInTheDocument()
    expect(within(menu).getByText('Ctrl+Shift+↓')).toBeInTheDocument()
    // Merge hint (positional: Backspace at block start).
    expect(rowHint(menu, 'Backspace (at start)')).toBeInTheDocument()
  })

  // Duplicate action: present in the menu and dispatches.
  // Duplicate now lives under the "Move & arrange" disclosure.
  describe('duplicate action (#976)', () => {
    it('renders a Duplicate item when onDuplicate is wired (under Move & arrange)', async () => {
      const user = userEvent.setup()
      renderMenu({ onDuplicate: vi.fn() })
      await expandMoveArrange(user)
      const menu = screen.getByRole('menu')
      expect(within(menu).getByText(t('contextMenu.duplicate'))).toBeInTheDocument()
    })

    // The Duplicate row surfaces its new keyboard binding hint.
    it('shows the Ctrl+Shift+J binding hint on the Duplicate row', async () => {
      const user = userEvent.setup()
      renderMenu({ onDuplicate: vi.fn() })
      await expandMoveArrange(user)
      const menu = screen.getByRole('menu')
      expect(within(menu).getByText('Ctrl+Shift+J')).toBeInTheDocument()
    })

    it('omits Duplicate when onDuplicate is not wired', async () => {
      const user = userEvent.setup()
      renderMenu()
      await expandMoveArrange(user)
      expect(screen.queryByText(t('contextMenu.duplicate'))).not.toBeInTheDocument()
    })

    it('dispatches onDuplicate with the block id on click', async () => {
      const user = userEvent.setup()
      const onDuplicate = vi.fn()
      renderMenu({ onDuplicate, blockId: 'BLOCK_99' })
      await expandMoveArrange(user)
      await user.click(screen.getByText(t('contextMenu.duplicate')))
      expect(onDuplicate).toHaveBeenCalledWith('BLOCK_99')
    })

    it('omits Duplicate in bulk (multi-selection) mode', async () => {
      const user = userEvent.setup()
      renderMenu(
        {
          onDuplicate: vi.fn(),
          blockId: 'BLOCK_01',
          selectedBlockIds: ['BLOCK_01', 'BLOCK_02'],
        },
        onPageHolding(['BLOCK_01', 'BLOCK_02']),
      )
      // Even with the disclosure expanded, Duplicate stays absent in bulk mode.
      await expandMoveArrange(user)
      expect(screen.queryByText(t('contextMenu.duplicate'))).not.toBeInTheDocument()
    })
  })

  // ── Separators ──────────────────────────────────────────────────

  it('renders separators between groups', () => {
    renderMenu()

    const separators = document.querySelectorAll('[data-slot="separator"]')
    // Five groups (clipboard · tasks · move/arrange · view · delete) → 4 separators.
    expect(separators.length).toBe(4)
  })

  // ── Existing tests (updated) ────────────────────────────────────

  it('clicking outside the menu closes it', async () => {
    const { props } = renderMenu()

    // The outside-click listener is registered via requestAnimationFrame
    // so the same pointerdown that opened the menu doesn't immediately
    // close it. Wait one frame before firing, mirroring real usage.
    await new Promise((resolve) => requestAnimationFrame(resolve))

    // Fire pointerdown on document body (outside menu)
    fireEvent.pointerDown(document.body)

    expect(props.onClose).toHaveBeenCalled()
  })

  it('Android’s Back closes the menu', () => {
    const { props } = renderMenu()

    expect(overlayBackHandler()).toBe(true)
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('pressing Escape closes the menu', () => {
    const { props } = renderMenu()

    fireEvent.keyDown(document, { key: 'Escape' })

    expect(props.onClose).toHaveBeenCalled()
  })

  it('pressing Tab closes the menu (WAI-ARIA menu pattern)', () => {
    const { props } = renderMenu()

    // Tab is handled on the menu element (roving-tabindex list), not the
    // document, so fire it on the menu itself.
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Tab' })

    expect(props.onClose).toHaveBeenCalled()
  })

  it('pressing Shift+Tab closes the menu', () => {
    const { props } = renderMenu()

    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Tab', shiftKey: true })

    expect(props.onClose).toHaveBeenCalled()
  })

  it('gives the focus back to what had it, and keeps its Escape from the page', async () => {
    const onPage = vi.fn()
    document.addEventListener('keydown', onPage)
    render(<button type="button">Written here</button>)
    const opener = screen.getByRole('button', { name: 'Written here' })
    opener.focus()
    const { props, unmount } = renderMenu()

    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })
    document.removeEventListener('keydown', onPage)
    expect(props.onClose).toHaveBeenCalledTimes(1)
    expect(onPage).not.toHaveBeenCalled()
    unmount()

    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('menu is rendered via portal into document.body', () => {
    renderMenu()

    // The menu should be a direct child of document.body (portal)
    const menu = screen.getByRole('menu')
    expect(menu.parentElement).toBe(document.body)
  })

  it('menu container has .block-context-menu class', () => {
    renderMenu()

    const menu = screen.getByRole('menu')
    expect(menu.classList.contains('block-context-menu')).toBe(true)
  })

  it('position is correctly applied as CSS style', async () => {
    const { computePosition } = await import('@floating-ui/dom')
    const mockedComputePosition = vi.mocked(computePosition)
    mockedComputePosition.mockResolvedValueOnce({
      x: 150,
      y: 300,
      placement: 'bottom-start',
      strategy: 'absolute',
      middlewareData: {},
    })

    renderMenu({ position: { x: 150, y: 300 } })

    const menu = screen.getByRole('menu')
    await waitFor(() => {
      expect(menu.style.left).toBe('150px')
      expect(menu.style.top).toBe('300px')
    })
  })

  it('caps menu height and enables scrolling when the viewport is short (#987)', async () => {
    renderMenu()

    const menu = screen.getByRole('menu')
    await waitFor(() => {
      // size() apply ran with availableHeight=150 (see the floating-ui mock).
      expect(menu.style.maxHeight).toBe('150px')
      expect(menu.style.overflowY).toBe('auto')
    })
  })

  it('renders only Copy link and Copy as, which need no action, when no bag actions are wired (#1445)', () => {
    renderMenu({
      onDelete: undefined,
      onIndent: undefined,
      onDedent: undefined,
      onToggleTodo: undefined,
      onTogglePriority: undefined,
      onToggleCollapse: undefined,
      onMoveUp: undefined,
      onMoveDown: undefined,
      hasChildren: false,
    })

    const menu = screen.getByRole('menu')
    expect(within(menu).getByText(t('pageBrowser.rowMenu.copyLink'))).toBeInTheDocument()
    expect(within(menu).getByText(t('contextMenu.copyAs'))).toBeInTheDocument()
    expect(
      within(menu).queryByText(t('contextMenu.delete'), { ignore: 'kbd' }),
    ).not.toBeInTheDocument()
    expect(within(menu).queryByText(t('contextMenu.indent'))).not.toBeInTheDocument()
    expect(screen.getAllByRole('menuitem')).toHaveLength(2)
  })

  it('has no a11y violations', async () => {
    const { container } = renderMenu()

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('menu items have role="menuitem"', () => {
    renderMenu()

    const items = screen.getAllByRole('menuitem')
    // Indent / Dedent / Move up / Move down live behind the collapsed "Move &
    // arrange" disclosure. So the default (collapsed) menu shows 7 rows: Copy
    // link, Copy as (toggle), Set as TODO, Set priority P1, Move & arrange
    // (toggle), Collapse, Delete.
    expect(items.length).toBe(7)
  })

  it('menu has aria-label', () => {
    renderMenu()

    const menu = screen.getByRole('menu')
    expect(menu).toHaveAttribute('aria-label', t('contextMenu.blockActions'))
  })

  it('#1000 — interactive menu items carry the focus-visible ring (WCAG 2.4.7)', () => {
    renderMenu()

    const items = screen.getAllByRole('menuitem')
    // Every actionable row uses the app-wide `focus-ring-visible` recipe (a
    // visible ring, decoupled from hover) and draws the ring inside (`-outline-offset-3`)
    // so it doesn't clip at the popover edge / separators. The redundant
    // `focus-visible:outline-none` is folded into the utility and removed.
    for (const item of items) {
      expect(item.className).toContain('focus-ring-visible')
      expect(item.className).toContain('focus-visible:-outline-offset-3')
      expect(item).not.toHaveClass('focus-visible:outline-none')
      expect(item.className).not.toContain('focus-visible:bg-accent')
    }
  })

  // ── History menu item ─────────────────────────────────────────────

  it('does not render History item when onShowHistory is not provided', () => {
    renderMenu({ onShowHistory: undefined })

    expect(screen.queryByText(t('contextMenu.history'))).not.toBeInTheDocument()
  })

  it('renders History item when onShowHistory is provided', () => {
    renderMenu({ onShowHistory: vi.fn() })

    expect(screen.getByText(t('contextMenu.history'))).toBeInTheDocument()
  })

  it('clicking History calls onShowHistory with blockId and closes menu', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu({ onShowHistory: vi.fn() })

    await user.click(screen.getByText(t('contextMenu.history')))

    expect(props.onShowHistory).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onClose).toHaveBeenCalled()
  })

  it('renders 5 separators when History group is present', () => {
    renderMenu({ onShowHistory: vi.fn() })

    const separators = document.querySelectorAll('[data-slot="separator"]')
    // Link group always present + History group: 6 groups → 5 separators.
    expect(separators.length).toBe(5)
  })

  // ── Merge menu item ──────────────────────────────────────────────

  it('renders Merge item when onMerge is provided (under Move & arrange)', async () => {
    const user = userEvent.setup()
    renderMenu({ onMerge: vi.fn() })

    await expandMoveArrange(user)
    expect(screen.getByText(t('contextMenu.merge'))).toBeInTheDocument()
  })

  it('does not render Merge item when onMerge is not provided', async () => {
    const user = userEvent.setup()
    renderMenu({ onMerge: undefined })

    await expandMoveArrange(user)
    expect(screen.queryByText(t('contextMenu.merge'))).not.toBeInTheDocument()
  })

  it('clicking Merge calls onMerge with blockId and closes menu', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu({ onMerge: vi.fn() })

    await expandMoveArrange(user)
    await user.click(screen.getByText(t('contextMenu.merge')))

    expect(props.onMerge).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onClose).toHaveBeenCalled()
  })

  // ── Error paths ───────────────────────────────────────────────────
  //
  // The menu's only IPC is the content-copy rows' `get_blocks_source` (its
  // rejection path is in that suite, below). The other async operation that can
  // fail is computePosition from @floating-ui/dom, called in a useEffect with
  // .then() but no .catch().  When it fails, setComputedPos is never called
  // and the menu gracefully stays at the initial `position` prop.
  //
  // We use mockImplementationOnce returning a non-settling thenable (same
  // observable effect as a rejection: the onFulfilled handler never fires)
  // so there is no unhandled-rejection noise in the test runner.

  /**
   * A thenable that never settles — the `.then(onFulfilled)` callback is never
   * invoked, which mirrors the observable effect of a rejected promise when the
   * consumer has no `.catch()` handler.  Unlike a real `Promise.reject`, this
   * does not trigger Node's unhandled-rejection tracking.
   */
  function failedPositioning() {
    const thenable: Record<string, () => typeof thenable> = {}
    // Define the promise-like methods via computed keys so no static `then`
    // member is declared (avoids unicorn/no-thenable) while preserving the
    // never-settling-thenable behaviour at runtime.
    for (const key of ['then', 'catch', 'finally']) {
      thenable[key] = () => thenable
    }
    return thenable as unknown as ReturnType<typeof import('@floating-ui/dom').computePosition>
  }

  it('falls back to initial position when computePosition rejects', async () => {
    const { computePosition } = await import('@floating-ui/dom')
    vi.mocked(computePosition).mockImplementationOnce(() => failedPositioning())

    renderMenu({ position: { x: 120, y: 250 } })

    const menu = screen.getByRole('menu')
    // computePosition failed → setComputedPos never called → stays at initial position
    await waitFor(() => {
      expect(menu.style.left).toBe('120px')
      expect(menu.style.top).toBe('250px')
    })
  })

  it('menu items remain functional when computePosition rejects', async () => {
    const { computePosition } = await import('@floating-ui/dom')
    vi.mocked(computePosition).mockImplementationOnce(() => failedPositioning())

    const user = userEvent.setup()
    const { props } = renderMenu({ position: { x: 100, y: 200 } })

    // Menu should still be interactive even though positioning failed
    await user.click(screen.getByText(t('contextMenu.delete'), { ignore: 'kbd' }))

    expect(props.onDelete).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onClose).toHaveBeenCalled()
  })

  it('keyboard navigation works when computePosition rejects', async () => {
    const { computePosition } = await import('@floating-ui/dom')
    vi.mocked(computePosition).mockImplementationOnce(() => failedPositioning())

    const user = userEvent.setup()
    const { props } = renderMenu()

    const items = screen.getAllByRole('menuitem')
    expect(items[0]).toHaveFocus()

    // Past Copy link and Copy as, to the Tasks group's TODO cycle.
    fireEvent.keyDown(focused(), { key: 'ArrowDown' })
    fireEvent.keyDown(focused(), { key: 'ArrowDown' })
    expect(items[2]).toHaveFocus()

    await user.keyboard('{Enter}')

    expect(props.onToggleTodo).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onClose).toHaveBeenCalled()
  })

  // ── Open in new tab, on a [[link]] / ((ref)) chip ───────────────

  it('"Open in new tab" opens the chip’s target and closes the menu', () => {
    const onOpenLinkInNewTab = vi.fn()
    const { props } = renderMenu({ pageLinkId: 'TARGET_01', onOpenLinkInNewTab })

    fireEvent.click(screen.getByRole('menuitem', { name: t('tabs.openInNewTab') }))

    expect(onOpenLinkInNewTab.mock.calls).toEqual([['TARGET_01']])
    expect(props.onClose).toHaveBeenCalled()
  })

  it.each([
    ['a page link', '[[TARGET_01|the harbour]]', true],
    ['a block reference', '((TARGET_01))', false],
  ])('on %s, "Copy page link" is there only for a page', async (_chip, content, offered) => {
    const store = createPageBlockStore('PAGE_1')
    store.setState({ blocks: [makeBlock({ id: 'BLOCK_01', content: `See ${content}` })] })
    renderMenu({ pageLinkId: 'TARGET_01' }, (children) => (
      <PageBlockContext.Provider value={store}>{children}</PageBlockContext.Provider>
    ))

    const pageLink = screen.queryByRole('menuitem', { name: t('palette.actionCopyPageLink') })
    expect(pageLink !== null).toBe(offered)
    expect(
      screen.getByRole('menuitem', {
        name: t(offered ? 'palette.actionCopyBlockLink' : 'pageBrowser.rowMenu.copyLink'),
      }),
    ).toBeInTheDocument()
    if (pageLink === null) return
    fireEvent.click(pageLink)
    await waitFor(() => expect(mockedWriteText.mock.calls).toEqual([['[[TARGET_01]]']]))
  })

  it.each([
    ['opened off a chip', { pageLinkId: undefined, onOpenLinkInNewTab: vi.fn() }],
    ['no tab can open (mobile)', { pageLinkId: 'TARGET_01', onOpenLinkInNewTab: undefined }],
  ])('has no "Open in new tab" when %s', (_case, overrides) => {
    renderMenu(overrides)

    expect(screen.queryByText(t('tabs.openInNewTab'))).not.toBeInTheDocument()
  })

  // ── Open link menu item ──────────────────────────────────

  it('renders "Open link" item when linkUrl is provided', () => {
    renderMenu({ linkUrl: 'https://example.com' })

    expect(screen.getByText(t('contextMenu.openLink'))).toBeInTheDocument()
  })

  it('does not render "Open link" item when linkUrl is undefined', () => {
    renderMenu({ linkUrl: undefined })

    expect(screen.queryByText(t('contextMenu.openLink'))).not.toBeInTheDocument()
  })

  it('clicking "Open link" calls openUrl with the href and closes the menu', async () => {
    const { props } = renderMenu({ linkUrl: 'https://example.com/page' })

    fireEvent.click(screen.getByText(t('contextMenu.openLink')))

    await waitFor(() => {
      expect(mockedOpenUrl).toHaveBeenCalledWith('https://example.com/page')
    })
    expect(props.onClose).toHaveBeenCalled()
  })

  it('"Open link" surfaces an error toast and closes when openUrl reports failure', async () => {
    const errorSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    mockedOpenUrl.mockResolvedValueOnce(false)
    const { props } = renderMenu({ linkUrl: 'https://example.com/page' })

    fireEvent.click(screen.getByText(t('contextMenu.openLink')))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(t('contextMenu.actionFailed'))
    })
    expect(props.onClose).toHaveBeenCalled()
    errorSpy.mockRestore()
  })

  it('"Open link" follows the clipboard rows when linkUrl is provided', () => {
    renderMenu({ linkUrl: 'https://example.com' })

    const items = screen.getAllByRole('menuitem')
    expect(items[1]).toHaveTextContent(t('contextMenu.copyAs'))
    expect(items[2]).toHaveTextContent(t('contextMenu.openLink'))
  })

  // ── #2960 — disallowed-scheme linkUrl is not offered / not opened ───

  it.each(['javascript:alert(1)', 'file:///etc/passwd'])(
    'does not render "Open link" item when linkUrl has a disallowed scheme (%s)',
    (disallowedUrl) => {
      renderMenu({ linkUrl: disallowedUrl })

      expect(screen.queryByText(t('contextMenu.openLink'))).not.toBeInTheDocument()
      expect(mockedOpenUrl).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['its row in blocks', 'li', 'data-block-id'],
    ['its node in page mode', 'div', 'data-page-block-id'],
  ])(
    '"Open link" on a same-page `#slug` link scrolls to its heading from %s, not through openUrl',
    (_where, tag, idAttribute) => {
      const scope = document.createElement('div')
      scope.setAttribute('data-anchor-scope', '')
      const block = document.createElement(tag)
      block.setAttribute(idAttribute, 'BLOCK_01')
      const heading = document.createElement('h2')
      heading.textContent = 'Action items'
      scope.append(block, heading)
      document.body.append(scope)
      const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView')
      try {
        const { props } = renderMenu({ linkUrl: '#action-items' })

        fireEvent.click(screen.getByText(t('contextMenu.openLink')))

        expect(scrollIntoView.mock.contexts).toEqual([heading])
        expect(mockedOpenUrl).not.toHaveBeenCalled()
        expect(props.onClose).toHaveBeenCalled()
      } finally {
        scrollIntoView.mockRestore()
        scope.remove()
      }
    },
  )

  it('"Open link" on an `attachment:` link downloads the attachment, not through openUrl', () => {
    const { props } = renderMenu({ linkUrl: 'attachment:ATT_01' })

    fireEvent.click(screen.getByText(t('contextMenu.openLink')))

    expect(mockedOpenAttachmentLink).toHaveBeenCalledWith('ATT_01')
    expect(mockedOpenUrl).not.toHaveBeenCalled()
    expect(props.onClose).toHaveBeenCalled()
  })

  it('renders and opens "Open link" for an allowed https linkUrl', async () => {
    const { props } = renderMenu({ linkUrl: 'https://example.com/page' })

    expect(screen.getByText(t('contextMenu.openLink'))).toBeInTheDocument()
    fireEvent.click(screen.getByText(t('contextMenu.openLink')))

    await waitFor(() => {
      expect(mockedOpenUrl).toHaveBeenCalledWith('https://example.com/page')
    })
    expect(props.onClose).toHaveBeenCalled()
  })

  // ── Copy URL menu item ──────────────────────────────────────────

  it('renders "Copy URL" item when linkUrl is provided', () => {
    renderMenu({ linkUrl: 'https://example.com' })

    expect(screen.getByText(t('contextMenu.copyUrl'))).toBeInTheDocument()
  })

  it('does not render "Copy URL" item when linkUrl is undefined', () => {
    renderMenu({ linkUrl: undefined })

    expect(screen.queryByText(t('contextMenu.copyUrl'))).not.toBeInTheDocument()
  })

  it('clicking "Copy URL" copies to clipboard and shows toast', async () => {
    const { props } = renderMenu({ linkUrl: 'https://example.com/page' })

    fireEvent.click(screen.getByText(t('contextMenu.copyUrl')))

    await waitFor(() => {
      expect(mockedWriteText).toHaveBeenCalledWith('https://example.com/page')
    })
    expect(props.onClose).toHaveBeenCalled()
  })

  it('"Copy URL" appears right after "Open link" in the link group when linkUrl is provided', () => {
    renderMenu({ linkUrl: 'https://example.com' })

    const items = screen.getAllByRole('menuitem')
    const at = items.findIndex((item) => item.textContent === t('contextMenu.openLink'))
    expect(items[at + 1]).toHaveTextContent(t('contextMenu.copyUrl'))
  })

  // ── Copy block / page reference menu items ───────────────

  describe('Copy as: block and page reference (#1445)', () => {
    it('renders "Block reference" even when not on a link', () => {
      renderMenu()
      openCopyAs()
      expect(screen.getByText(t('contextMenu.copyBlockRef'))).toBeInTheDocument()
    })

    it('renders "Page reference" when pageRefId is provided', () => {
      renderMenu({ pageRefId: 'PAGE_01' })
      openCopyAs()
      expect(screen.getByText(t('contextMenu.copyPageRef'))).toBeInTheDocument()
    })

    it('does not render "Page reference" when pageRefId is undefined', () => {
      renderMenu({ pageRefId: undefined })
      openCopyAs()
      expect(screen.queryByText(t('contextMenu.copyPageRef'))).not.toBeInTheDocument()
    })

    it('clicking "Block reference" writes ((ULID)) and shows toast + closes', async () => {
      const { props } = renderMenu({ blockId: 'BLOCK_42' })
      openCopyAs()

      fireEvent.click(screen.getByText(t('contextMenu.copyBlockRef')))

      await waitFor(() => {
        expect(mockedWriteText).toHaveBeenCalledWith('((BLOCK_42))')
      })
      expect(toast.success).toHaveBeenCalledWith(t('contextMenu.blockRefCopied'))
      expect(props.onClose).toHaveBeenCalled()
    })

    it('clicking "Page reference" writes [[ULID]] (not a bare ULID) and shows toast + closes', async () => {
      const { props } = renderMenu({ blockId: 'BLOCK_42', pageRefId: 'PAGE_07' })
      openCopyAs()

      fireEvent.click(screen.getByText(t('contextMenu.copyPageRef')))

      await waitFor(() => {
        expect(mockedWriteText).toHaveBeenCalledWith('[[PAGE_07]]')
      })
      // Must NOT replicate the palette "copy id" bug that copies a bare ULID.
      expect(mockedWriteText).not.toHaveBeenCalledWith('PAGE_07')
      expect(toast.success).toHaveBeenCalledWith(t('contextMenu.pageRefCopied'))
      expect(props.onClose).toHaveBeenCalled()
    })

    it('page reference uses the containing page id when the target is not itself a page', async () => {
      // SortableBlock resolves pageRefId to the CONTAINING page when the block
      // is an ordinary block (block_type !== 'page'); the menu copies exactly
      // that id wrapped in [[…]]. Here blockId is the block, pageRefId its page.
      renderMenu({ blockId: 'CHILD_BLOCK', pageRefId: 'CONTAINING_PAGE' })
      openCopyAs()

      fireEvent.click(screen.getByText(t('contextMenu.copyPageRef')))

      await waitFor(() => {
        expect(mockedWriteText).toHaveBeenCalledWith('[[CONTAINING_PAGE]]')
      })
      // The block's own id is the block ref, never the page ref.
      expect(mockedWriteText).not.toHaveBeenCalledWith('[[CHILD_BLOCK]]')
    })

    it('surfaces an error toast and still closes when the clipboard write fails', async () => {
      const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {})
      mockedWriteText.mockRejectedValueOnce(new Error('clipboard boom'))
      const { props } = renderMenu({ blockId: 'BLOCK_42' })
      openCopyAs()

      fireEvent.click(screen.getByText(t('contextMenu.copyBlockRef')))

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(t('palette.copyFailed'))
      })
      expect(props.onClose).toHaveBeenCalled()
      errorSpy.mockRestore()
    })

    it('has no a11y violations with both reference items present', async () => {
      const { container } = renderMenu({ pageRefId: 'PAGE_01' })
      openCopyAs()
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // ── Floating UI safeguards ───────────────────────────
  //
  // These tests cover the four AGENTS.md §"Floating UI lifecycle
  // logging" requirements: autoUpdate, isConnected stale-unmount
  // guard, rAF-deferred outside-click registration, and
  // computePosition rejection fallback.

  describe('floating-ui lifecycle safeguards', () => {
    it('safeguard #1 — registers an autoUpdate cleanup so the menu reflows on scroll/resize', async () => {
      const { autoUpdate, computePosition } = await import('@floating-ui/dom')
      const mockedAutoUpdate = vi.mocked(autoUpdate)
      const mockedComputePosition = vi.mocked(computePosition)
      mockedAutoUpdate.mockClear()
      mockedComputePosition.mockClear()

      const { unmount } = renderMenu({ position: { x: 100, y: 200 } })

      // autoUpdate should be invoked on mount with (virtualReference,
      // floatingElement, updateCallback).
      expect(mockedAutoUpdate).toHaveBeenCalledTimes(1)
      const [, floatingArg, updateCb] = mockedAutoUpdate.mock.calls[0] as [
        unknown,
        HTMLElement,
        () => void,
      ]
      expect(floatingArg).toBeInstanceOf(HTMLElement)
      expect(typeof updateCb).toBe('function')

      // The first synchronous tick from our mock invoked the update,
      // which calls computePosition once.
      expect(mockedComputePosition).toHaveBeenCalledTimes(1)

      // Manually re-invoking the update (simulating a scroll/resize
      // event under real autoUpdate) calls computePosition again —
      // the menu reflows.
      updateCb()
      expect(mockedComputePosition).toHaveBeenCalledTimes(2)

      // The cleanup function returned by autoUpdate is honoured on
      // unmount. (Our mock returns a no-op so we just assert no throw.)
      expect(() => unmount()).not.toThrow()
    })

    it('safeguard #2 — bails with logger.warn when the trigger is unmounted before the update fires', async () => {
      const { autoUpdate, computePosition } = await import('@floating-ui/dom')
      const mockedAutoUpdate = vi.mocked(autoUpdate)
      const mockedComputePosition = vi.mocked(computePosition)

      // Replace the default autoUpdate mock with one that does NOT
      // synchronously invoke the update — we want to drive it manually
      // after detaching the trigger from the DOM.
      let captured: (() => void) | null = null
      mockedAutoUpdate.mockImplementationOnce(((_ref, _floating, update) => {
        captured = update as () => void
        return () => {}
      }) as typeof autoUpdate)

      const triggerEl = document.createElement('button')
      document.body.append(triggerEl)
      const triggerRef = { current: triggerEl }

      const { logger: loggerMod } = await import('@/lib/logger')
      const warnSpy = vi.spyOn(loggerMod, 'warn').mockImplementation(() => {})
      mockedComputePosition.mockClear()

      renderMenu({ triggerRef })

      // Detach the trigger before the update tick runs.
      triggerEl.remove()
      expect(triggerEl.isConnected).toBe(false)

      // Drive the deferred update — should bail loudly.
      expect(captured).not.toBeNull()
      ;(captured as unknown as () => void)()

      expect(warnSpy).toHaveBeenCalledWith(
        'BlockContextMenu',
        'trigger unmounted, skipping update',
        expect.objectContaining({ blockId: 'BLOCK_01' }),
      )
      // computePosition must NOT run when the guard fires.
      expect(mockedComputePosition).not.toHaveBeenCalled()

      warnSpy.mockRestore()
    })

    it('safeguard #3 — outside-click handler does not fire on the SAME click that opened the menu', () => {
      const { props } = renderMenu()

      // Fire a pointerdown synchronously, BEFORE the next animation
      // frame: this simulates the same user gesture that triggered
      // mounting the menu (the regression we are guarding against).
      fireEvent.pointerDown(document.body)

      expect(props.onClose).not.toHaveBeenCalled()
    })

    it('safeguard #4 — falls back to anchor coords and warns when computePosition rejects', async () => {
      const { autoUpdate, computePosition } = await import('@floating-ui/dom')
      const mockedAutoUpdate = vi.mocked(autoUpdate)
      const mockedComputePosition = vi.mocked(computePosition)

      // Use a real (rejecting) promise so the .catch fires.
      const positioningError = new Error('boom')
      mockedComputePosition.mockRejectedValueOnce(positioningError)

      // Restore eager autoUpdate semantics for this test (mock is
      // shared across tests — the previous test replaced it).
      mockedAutoUpdate.mockImplementation(((_ref, _floating, update) => {
        update()
        return () => {}
      }) as typeof autoUpdate)

      const { logger: loggerMod } = await import('@/lib/logger')
      const warnSpy = vi.spyOn(loggerMod, 'warn').mockImplementation(() => {})

      renderMenu({ position: { x: 175, y: 325 } })

      // Wait for the rejected promise's catch handler to run.
      await waitFor(() => {
        expect(warnSpy).toHaveBeenCalledWith(
          'BlockContextMenu',
          'positioning failed, falling back to anchor coords',
          expect.objectContaining({ x: 175, y: 325 }),
          positioningError,
        )
      })

      // The menu should still be positioned at the original anchor
      // coordinates passed in via the `position` prop.
      const menu = screen.getByRole('menu')
      await waitFor(() => {
        expect(menu.style.left).toBe('175px')
        expect(menu.style.top).toBe('325px')
      })

      warnSpy.mockRestore()
    })
  })

  // ── hardening cluster ──────────────────────────────────
  //
  // 1. Action errors keep the menu open + surface as toast + log.
  // 2. First-item focus refires when the visible item set changes.
  // 3. Close-fallback uses `data-context-trigger="true"` (not `[role="button"]`).

  describe('action error handling', () => {
    it('synchronous action throw keeps menu open and shows toast', async () => {
      const user = userEvent.setup()
      const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {})
      const onClose = vi.fn()
      const onDelete = vi.fn(() => {
        throw new Error('sync boom')
      })

      renderMenu({ onClose, onDelete })

      await user.click(screen.getByText(t('contextMenu.delete'), { ignore: 'kbd' }))

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(t('contextMenu.actionFailed'))
      })
      expect(toast.error).toHaveBeenCalledTimes(1)
      expect(errorSpy).toHaveBeenCalledTimes(1)
      expect(errorSpy).toHaveBeenCalledWith(
        'BlockContextMenu',
        'action failed',
        expect.objectContaining({ blockId: 'BLOCK_01' }),
        expect.any(Error),
      )
      expect(onClose).not.toHaveBeenCalled()

      errorSpy.mockRestore()
    })

    it('asynchronous action rejection keeps menu open and shows toast', async () => {
      const user = userEvent.setup()
      const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {})
      const onClose = vi.fn()
      const onIndent = vi.fn(() => Promise.reject(new Error('async boom')))

      renderMenu({ onClose, onIndent })

      // Indent is nested under the "Move & arrange" disclosure.
      await expandMoveArrange(user)
      await user.click(screen.getByText(t('contextMenu.indent')))

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(t('contextMenu.actionFailed'))
      })
      expect(toast.error).toHaveBeenCalledTimes(1)
      expect(errorSpy).toHaveBeenCalledTimes(1)
      expect(errorSpy).toHaveBeenCalledWith(
        'BlockContextMenu',
        'action failed',
        expect.objectContaining({ blockId: 'BLOCK_01' }),
        expect.any(Error),
      )
      expect(onClose).not.toHaveBeenCalled()

      errorSpy.mockRestore()
    })

    it('successful action calls onClose and does not show error toast', async () => {
      const user = userEvent.setup()
      const onClose = vi.fn()
      const onDelete = vi.fn(() => Promise.resolve())

      renderMenu({ onClose, onDelete })

      await user.click(screen.getByText(t('contextMenu.delete'), { ignore: 'kbd' }))

      await waitFor(() => {
        expect(onClose).toHaveBeenCalledTimes(1)
      })
      expect(onDelete).toHaveBeenCalledWith('BLOCK_01')
      expect(toast.error).not.toHaveBeenCalled()
    })
  })

  describe('first-item focus refires on item-set change', () => {
    it('refocuses the first item when the visible set grows (hasChildren toggle)', async () => {
      // Render initially without children — no Collapse/Expand item is shown.
      const { rerender, props } = renderMenu({ hasChildren: false })

      const initialItems = screen.getAllByRole('menuitem')
      expect(initialItems[0]).toHaveFocus()
      const initialCount = initialItems.length

      // Re-render with hasChildren=true — Collapse joins the visible set.
      rerender(<BlockContextMenu {...(props as BlockContextMenuProps)} hasChildren />)

      await waitFor(() => {
        expect(screen.getAllByRole('menuitem').length).toBe(initialCount + 1)
      })

      // Focus must land on the (current) first item — not on a stale ref.
      const updatedItems = screen.getAllByRole('menuitem')
      expect(updatedItems[0]).toHaveFocus()
    })

    it('refocuses the first item when the rows above it appear (Cut becomes first)', async () => {
      const { rerender, props } = renderMenu()

      const initialItems = screen.getAllByRole('menuitem')
      expect(initialItems[0]).toHaveTextContent(t('pageBrowser.rowMenu.copyLink'))
      expect(initialItems[0]).toHaveFocus()

      const { actions, ...rest } = props as BlockContextMenuProps
      rerender(
        <BlockContextMenu {...rest} actions={{ ...actions, onCopy: vi.fn(), onPaste: vi.fn() }} />,
      )

      // Cut, Copy and Paste join.
      await waitFor(() => {
        expect(screen.getAllByRole('menuitem').length).toBe(initialItems.length + 3)
      })
      const updatedItems = screen.getAllByRole('menuitem')
      expect(updatedItems[0]).toHaveTextContent(t('pageHeader.cut'))
      expect(updatedItems[0]).toHaveFocus()
    })
  })

  // ── "Turn into" context-menu UX ──────────────────
  describe('Turn into submenu UX (#999/#1001/#1003)', () => {
    const TEXT = t('contextMenu.turnIntoType.paragraph')

    function expandTurnInto() {
      const toggle = screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.turnInto')) })
      fireEvent.click(toggle)
      return toggle
    }

    it('#1003 — the toggle exposes aria-expanded and aria-controls, toggling with the submenu', () => {
      renderMenu({ onTurnInto: vi.fn(), activeBlockType: 'h1' })

      const toggle = screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.turnInto')) })
      // Collapsed by default.
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      const controls = toggle.getAttribute('aria-controls')
      expect(controls).toBeTruthy()
      // No options rendered yet.
      expect(screen.queryByText(TEXT)).not.toBeInTheDocument()

      fireEvent.click(toggle)

      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      // The expanded options live in their own labelled group, linked via id.
      const group = screen.getByRole('group', { name: t('contextMenu.turnInto') })
      expect(group.id).toBe(controls)
      expect(within(group).getByText(TEXT)).toBeInTheDocument()

      // Collapses again.
      fireEvent.click(toggle)
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByText(TEXT)).not.toBeInTheDocument()
    })

    it('ends in Page, for the one block of the menu', () => {
      const onTurnIntoPage = vi.fn()
      renderMenu({ onTurnInto: vi.fn(), actions: { onTurnIntoPage } })
      expandTurnInto()
      fireEvent.click(screen.getByRole('menuitem', { name: t('contextMenu.turnIntoType.page') }))
      expect(onTurnIntoPage).toHaveBeenCalledExactlyOnceWith('BLOCK_01')
    })

    it('#999 — child type rows carry the row-level indent class (not a per-icon ml-3)', () => {
      renderMenu({ onTurnInto: vi.fn(), activeBlockType: 'h1' })
      expandTurnInto()

      // Unchecked option (paragraph): an actionable button, indented at the row.
      const option = screen.getByRole('menuitem', { name: new RegExp(`^${TEXT}`) })
      expect(option.className).toContain('pl-8')
      // The old ad-hoc per-icon indent must be gone.
      expect(option.querySelector('.ml-3')).toBeNull()
    })

    it('#999/#1001 — the active type renders an indented, ring-less lucide Check (no bare ✓)', () => {
      // h1 is active → its row is the non-interactive indicator.
      renderMenu({ onTurnInto: vi.fn(), activeBlockType: 'h1' })
      expandTurnInto()

      const h1Label = t('contextMenu.turnIntoType.h1')
      const indicator = screen.getByText(h1Label).closest('[role="menuitem"]')
      expect(indicator).not.toBeNull()
      const row = indicator as HTMLElement
      // aria-current marks the active type; no bare unicode tick.
      expect(row).toHaveAttribute('aria-current', 'true')
      expect(row.textContent).not.toContain('✓')
      // Renders a lucide svg icon (the Check), and is indented at the row level.
      expect(row.querySelector('svg')).not.toBeNull()
      expect(row.className).toContain('pl-8')
      // The non-interactive indicator stays ring-less: nothing can focus it.
      expect(row).not.toHaveAttribute('tabindex')
    })

    it('#1003 — the toggle shows a lucide chevron, not a unicode triangle', () => {
      renderMenu({ onTurnInto: vi.fn() })
      const toggle = screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.turnInto')) })
      // No raw ▸/▾ glyph in the shortcut slot; a lucide chevron svg instead.
      expect(toggle.textContent).not.toContain('▸')
      expect(toggle.textContent).not.toContain('▾')
      // svgs present: the leading Replace icon + the trailing chevron.
      expect(toggle.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2)
    })

    // The Turn into toggle surfaces its new keyboard binding
    // hint alongside the disclosure chevron.
    it('shows the Ctrl+Shift+L binding hint on the Turn into toggle', () => {
      renderMenu({ onTurnInto: vi.fn() })
      const toggle = screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.turnInto')) })
      expect(within(toggle).getByText('Ctrl+Shift+L')).toBeInTheDocument()
      // The chevron still renders next to the hint (toggle keeps its disclosure
      // affordance — both svgs present).
      expect(toggle.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2)
    })

    it('shows each row’s chord, and none on a row without one', () => {
      renderMenu({ onTurnInto: vi.fn() })
      expandTurnInto()

      for (const [type, chord] of [
        ['paragraph', 'Ctrl+Alt+0'],
        ['h1', 'Ctrl+Alt+1'],
        ['h2', 'Ctrl+Alt+2'],
        ['h3', 'Ctrl+Alt+3'],
        ['numberedList', 'Ctrl+Shift+7'],
        ['bulletList', 'Ctrl+Shift+8'],
        ['quote', ''],
      ]) {
        const name = t(`contextMenu.turnIntoType.${type}`)
        const row = screen.getByRole('menuitem', { name: new RegExp(`^${name}`) })
        expect(row.textContent).toBe(`${name}${chord}`)
      }
    })

    it('clicking a non-active type converts the block and closes the menu', async () => {
      const user = userEvent.setup()
      const onTurnInto = vi.fn()
      const { props } = renderMenu({ onTurnInto, activeBlockType: 'h1' })
      expandTurnInto()

      await user.click(screen.getByRole('menuitem', { name: new RegExp(`^${TEXT}`) }))

      expect(onTurnInto).toHaveBeenCalledWith('BLOCK_01', 'paragraph')
      expect(props.onClose).toHaveBeenCalled()
    })
  })

  // ── Turn into → Callout → variant ───────────────────────────────────
  describe('Turn into → Callout variants', () => {
    const CALLOUT = t('contextMenu.turnIntoType.callout')
    const VARIANTS = ['info', 'warning', 'tip', 'error', 'note'].map((v) => t(`callout.${v}`))

    function calloutToggle(): HTMLElement {
      return screen.getByRole('menuitem', { name: CALLOUT })
    }

    it('Callout is a disclosure whose group lists every variant', () => {
      renderMenu({ onTurnInto: vi.fn() })
      fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.turnInto')) }))

      const toggle = calloutToggle()
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByRole('group', { name: CALLOUT })).not.toBeInTheDocument()

      fireEvent.click(toggle)

      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      const group = screen.getByRole('group', { name: CALLOUT })
      expect(group.id).toBe(toggle.getAttribute('aria-controls'))
      const rows = within(group).getAllByRole('menuitem')
      expect(rows.map((r) => r.textContent)).toEqual(VARIANTS)
      for (const row of rows) expect(row.className).toContain('pl-14')
    })

    it.each([
      ['warning', 'paragraph'],
      ['note', 'callout'],
    ] as const)(
      'picking %s converts a %s block to that callout and closes',
      async (variant, activeBlockType) => {
        const user = userEvent.setup()
        const onTurnInto = vi.fn()
        const { props } = renderMenu({ onTurnInto, activeBlockType })
        await user.click(
          screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.turnInto')) }),
        )
        await user.click(calloutToggle())

        await user.click(screen.getByRole('menuitem', { name: t(`callout.${variant}`) }))

        expect(onTurnInto).toHaveBeenCalledExactlyOnceWith('BLOCK_01', 'callout', variant)
        expect(props.onClose).toHaveBeenCalledOnce()
      },
    )

    it('on a callout the row stays a toggle, marked current', () => {
      renderMenu({ onTurnInto: vi.fn(), activeBlockType: 'callout' })
      fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.turnInto')) }))

      const toggle = calloutToggle()
      expect(toggle.tagName).toBe('BUTTON')
      expect(toggle).toHaveAttribute('aria-current', 'true')
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
    })

    it('Enter on a disclosure keeps focus on it, so ArrowDown walks into what it opened', async () => {
      const user = userEvent.setup()
      renderMenu({ onTurnInto: vi.fn() })
      const turnInto = screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.turnInto')) })
      async function arrowDownTo(target: () => HTMLElement): Promise<void> {
        for (let i = 0; i < 30 && document.activeElement !== target(); i++) {
          await user.keyboard('{ArrowDown}')
        }
        expect(target()).toHaveFocus()
      }
      await arrowDownTo(() => turnInto)

      await user.keyboard('{Enter}')
      expect(turnInto).toHaveAttribute('aria-expanded', 'true')
      expect(turnInto).toHaveFocus()

      await arrowDownTo(calloutToggle)
      await user.keyboard('{Enter}')
      expect(calloutToggle()).toHaveFocus()
      await user.keyboard('{ArrowDown}')
      expect(screen.getByRole('menuitem', { name: t('callout.info') })).toHaveFocus()
    })

    it('collapsing Turn into collapses Callout, so reopening shows it closed', () => {
      renderMenu({ onTurnInto: vi.fn() })
      const turnInto = screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.turnInto')) })
      fireEvent.click(turnInto)
      fireEvent.click(calloutToggle())
      expect(calloutToggle()).toHaveAttribute('aria-expanded', 'true')

      fireEvent.click(turnInto)
      fireEvent.click(turnInto)

      expect(calloutToggle()).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByRole('group', { name: CALLOUT })).not.toBeInTheDocument()
    })

    it('has no a11y violations with the variants open', async () => {
      renderMenu({ onTurnInto: vi.fn(), activeBlockType: 'callout' })
      fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.turnInto')) }))
      fireEvent.click(calloutToggle())
      expect(await axe(screen.getByRole('menu'))).toHaveNoViolations()
    })
  })

  // ── "Move & arrange" disclosure ─────────────────────────────
  //
  // The low-frequency block-ops (Move up/down, Duplicate, Merge) collapse
  // behind a single "Move & arrange" toggle, mirroring the "Turn into"
  // disclosure. These tests assert: the toggle renders top-level + collapsed by
  // default; expanding reveals every nested op (all reachable); the nested ops
  // still fire their action; the aria wiring (expanded/controls/labelled group);
  // and that the disclosure introduces no a11y violations.
  describe('Move & arrange disclosure (#1109)', () => {
    function getToggle() {
      return screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.moveArrange')) })
    }

    it('renders the toggle top-level and collapsed by default (ops hidden)', () => {
      renderMenu({ onMerge: vi.fn(), onDuplicate: vi.fn() })

      const toggle = getToggle()
      expect(toggle).toBeInTheDocument()
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      // None of the nested ops are rendered while collapsed.
      expect(screen.queryByText(t('contextMenu.moveUp'))).not.toBeInTheDocument()
      expect(screen.queryByText(t('contextMenu.moveDown'))).not.toBeInTheDocument()
      expect(screen.queryByText(t('contextMenu.duplicate'))).not.toBeInTheDocument()
      expect(screen.queryByText(t('contextMenu.merge'))).not.toBeInTheDocument()
    })

    it('expanding reveals all four ops in a labelled group; each remains reachable', async () => {
      const user = userEvent.setup()
      renderMenu({ onMerge: vi.fn(), onDuplicate: vi.fn() })

      const toggle = getToggle()
      const controls = toggle.getAttribute('aria-controls')
      expect(controls).toBeTruthy()

      await user.click(toggle)
      expect(toggle).toHaveAttribute('aria-expanded', 'true')

      // The nested ops live in their own labelled group linked via the id.
      const group = screen.getByRole('group', { name: t('contextMenu.moveArrange') })
      expect(group.id).toBe(controls)
      expect(within(group).getByText(t('contextMenu.moveUp'))).toBeInTheDocument()
      expect(within(group).getByText(t('contextMenu.moveDown'))).toBeInTheDocument()
      expect(within(group).getByText(t('contextMenu.duplicate'))).toBeInTheDocument()
      expect(within(group).getByText(t('contextMenu.merge'))).toBeInTheDocument()

      // Collapses again, hiding the ops.
      await user.click(toggle)
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByText(t('contextMenu.moveUp'))).not.toBeInTheDocument()
    })

    it('nested Move up fires onMoveUp when activated from the expanded group', async () => {
      const user = userEvent.setup()
      const { props } = renderMenu({ onMerge: vi.fn(), onDuplicate: vi.fn() })
      await user.click(getToggle())
      await user.click(screen.getByText(t('contextMenu.moveUp')))
      expect(props.onMoveUp).toHaveBeenCalledWith('BLOCK_01')
      expect(props.onClose).toHaveBeenCalled()
    })

    it('nested Move down fires onMoveDown when activated from the expanded group', async () => {
      const user = userEvent.setup()
      const { props } = renderMenu({ onMerge: vi.fn(), onDuplicate: vi.fn() })
      await user.click(getToggle())
      await user.click(screen.getByText(t('contextMenu.moveDown')))
      expect(props.onMoveDown).toHaveBeenCalledWith('BLOCK_01')
    })

    it('nested Duplicate fires onDuplicate when activated from the expanded group', async () => {
      const user = userEvent.setup()
      const onDuplicate = vi.fn()
      renderMenu({ onMerge: vi.fn(), onDuplicate })
      await user.click(getToggle())
      await user.click(screen.getByText(t('contextMenu.duplicate')))
      expect(onDuplicate).toHaveBeenCalledWith('BLOCK_01')
    })

    it('nested Merge fires onMerge when activated from the expanded group', async () => {
      const user = userEvent.setup()
      const onMerge = vi.fn()
      renderMenu({ onMerge })
      await user.click(getToggle())
      await user.click(screen.getByText(t('contextMenu.merge')))
      expect(onMerge).toHaveBeenCalledWith('BLOCK_01')
    })

    it('the toggle shows a lucide chevron (collapsed→expanded), not a unicode triangle', async () => {
      const user = userEvent.setup()
      renderMenu()

      const toggle = getToggle()
      expect(toggle.textContent).not.toContain('▸')
      expect(toggle.textContent).not.toContain('▾')
      // svgs present: the leading move icon + the trailing chevron.
      expect(toggle.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2)
      await user.click(toggle)
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
    })

    it('omits the toggle entirely when no nested op is wired', () => {
      // No move-arrange child wired (Indent/Dedent/Move up/Move down/Duplicate/
      // Merge all absent) → the disclosure has no children, so the toggle must
      // not render (no dead-end disclosure). Only a non-move action is wired.
      render(
        <BlockContextMenu
          blockId="BLOCK_01"
          position={{ x: 0, y: 0 }}
          onClose={vi.fn()}
          actions={{ onToggleTodo: vi.fn() }}
          hasChildren={false}
        />,
      )
      expect(
        screen.queryByRole('menuitem', { name: new RegExp(t('contextMenu.moveArrange')) }),
      ).not.toBeInTheDocument()
    })

    it('has no a11y violations with the disclosure expanded', async () => {
      const user = userEvent.setup()
      const { container } = renderMenu({ onMerge: vi.fn(), onDuplicate: vi.fn() })

      await user.click(getToggle())
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    it('keeps the two disclosures independent (Turn into vs Move & arrange)', async () => {
      // Both disclosures present: each toggle controls its OWN group id, and
      // expanding one does not expand the other.
      const user = userEvent.setup()
      renderMenu({ onMerge: vi.fn(), onTurnInto: vi.fn() })

      const moveToggle = getToggle()
      const turnToggle = screen.getByRole('menuitem', {
        name: new RegExp(t('contextMenu.turnInto')),
      })
      expect(moveToggle.getAttribute('aria-controls')).not.toBe(
        turnToggle.getAttribute('aria-controls'),
      )

      await user.click(moveToggle)
      expect(moveToggle).toHaveAttribute('aria-expanded', 'true')
      // Turn into stays collapsed.
      expect(turnToggle).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByText(t('contextMenu.turnIntoType.paragraph'))).not.toBeInTheDocument()
      // The move ops are visible.
      expect(screen.getByText(t('contextMenu.merge'))).toBeInTheDocument()
    })
  })
})

/* ── A2 (#1020): single `actions` bag prop ───────────────────────────── */

describe('BlockContextMenu actions bag (#1020)', () => {
  it('accepts the action callbacks via a single `actions: BlockActions` prop', async () => {
    const user = userEvent.setup()
    const onDelete = vi.fn()
    const onMerge = vi.fn()
    const onClose = vi.fn()

    // No flat callbacks — the menu receives ONLY the structural props plus the
    // cohesive `actions` bag (the production shape that SortableBlock forwards
    // verbatim from `useBlockActions()`).
    const actions: BlockActions = { onDelete, onMerge }
    render(
      <BlockContextMenu
        blockId="BLOCK_01"
        position={{ x: 0, y: 0 }}
        onClose={onClose}
        actions={actions}
        hasChildren={false}
      />,
    )

    // Both wired actions render and dispatch with the block id. Merge
    // is nested under the "Move & arrange" disclosure; expand it first.
    await user.click(
      screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.moveArrange')) }),
    )
    await user.click(screen.getByText(t('contextMenu.merge')))
    expect(onMerge).toHaveBeenCalledWith('BLOCK_01')
    expect(onClose).toHaveBeenCalled()
  })

  it('renders only the items whose action is present in the bag — a missing action is omitted, never a dead row', async () => {
    // A deliberately partial bag: only Delete + Indent are wired. Every OTHER
    // action key is absent, so the menu must NOT render those items at all
    // (no dead/no-op buttons that would silently fail when clicked).
    const user = userEvent.setup()
    render(
      <BlockContextMenu
        blockId="BLOCK_01"
        position={{ x: 0, y: 0 }}
        onClose={vi.fn()}
        actions={{ onDelete: vi.fn(), onIndent: vi.fn() }}
        hasChildren
      />,
    )

    const menu = screen.getByRole('menu')
    // Present:
    expect(within(menu).getByText(t('contextMenu.delete'), { ignore: 'kbd' })).toBeInTheDocument()
    // Copy link needs only the blockId, so it is always present.
    expect(within(menu).getByText(t('pageBrowser.rowMenu.copyLink'))).toBeInTheDocument()
    // Indent is wired but nested under the (collapsed) "Move & arrange"
    // disclosure, so the toggle is present while Indent itself is hidden.
    expect(
      within(menu).getByRole('menuitem', { name: new RegExp(t('contextMenu.moveArrange')) }),
    ).toBeInTheDocument()
    expect(within(menu).queryByText(t('contextMenu.indent'))).not.toBeInTheDocument()
    // Absent (their bag keys were never provided):
    expect(within(menu).queryByText(t('contextMenu.setTodo'))).not.toBeInTheDocument()
    expect(within(menu).queryByText(t('contextMenu.setPriority1'))).not.toBeInTheDocument()
    // hasChildren=true but no onToggleCollapse → no Collapse row.
    expect(within(menu).queryByText(t('contextMenu.collapse'))).not.toBeInTheDocument()
    // No `pageRefId` passed here → "Page reference" stays absent.
    expect(within(menu).queryByText(t('contextMenu.copyPageRef'))).not.toBeInTheDocument()

    // Top-level: Delete, Copy link, Copy as and the Move & arrange toggle —
    // no extra dead rows.
    expect(screen.getAllByRole('menuitem')).toHaveLength(4)

    // Expanding the disclosure reveals Indent (the only wired child); Dedent /
    // Move up / Move down stay absent since their bag keys were never provided.
    await user.click(
      within(menu).getByRole('menuitem', { name: new RegExp(t('contextMenu.moveArrange')) }),
    )
    expect(within(menu).getByText(t('contextMenu.indent'))).toBeInTheDocument()
    expect(within(menu).queryByText(t('contextMenu.dedent'))).not.toBeInTheDocument()
    expect(within(menu).queryByText(t('contextMenu.moveUp'))).not.toBeInTheDocument()
    expect(within(menu).queryByText(t('contextMenu.moveDown'))).not.toBeInTheDocument()
  })

  it('still renders Copy link and Copy as when the actions bag is empty (#1445)', () => {
    render(
      <BlockContextMenu
        blockId="BLOCK_01"
        position={{ x: 0, y: 0 }}
        onClose={vi.fn()}
        actions={{}}
        hasChildren={false}
      />,
    )
    const menu = screen.getByRole('menu')
    expect(within(menu).getByText(t('pageBrowser.rowMenu.copyLink'))).toBeInTheDocument()
    expect(screen.getAllByRole('menuitem')).toHaveLength(2)
  })
})

describe('BlockContextMenu due date', () => {
  const rows = () => screen.getAllByRole('menuitem').map((row) => row.textContent)
  const open = () =>
    userEvent.setup().click(screen.getByRole('menuitem', { name: t('datePicker.dueTitle') }))
  const days = { onOpenDatePicker: vi.fn(), onSetDueDate: vi.fn() }
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2099, 2, 11, 12) })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    [/^Today/, '2099-03-11'],
    [/^Tomorrow/, '2099-03-12'],
    [/^Next week Mon, Mar 16/, '2099-03-16'],
    ['No date', null],
  ])('after the priority it opens into days: %s sets %s', async (name, day) => {
    const { props } = renderMenu({ ...days, dueDate: '2099-03-10' })
    const at = rows().findIndex((row) => row?.startsWith(t('contextMenu.setPriority1')))
    expect(rows()[at + 1]).toBe('Due date')
    expect(screen.queryByRole('menuitem', { name })).toBeNull()

    await open()
    fireEvent.click(screen.getByRole('menuitem', { name }))

    expect(days.onSetDueDate).toHaveBeenCalledExactlyOnceWith('BLOCK_01', day)
    await waitFor(() => expect(props.onClose).toHaveBeenCalled())
  })

  it('offers No date only to a block that has one, and the calendar to every block', async () => {
    const { container } = renderMenu(days)
    await open()
    expect(screen.queryByRole('menuitem', { name: 'No date' })).toBeNull()
    expect(await axe(container)).toHaveNoViolations()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Pick a date…' }))
    expect(days.onOpenDatePicker).toHaveBeenCalledExactlyOnceWith('BLOCK_01', 'due')
  })

  // The bar sets one date on all of a selection; the menu's row would set its own block's only.
  it('is not offered on a selection, nor where nothing opens a calendar', () => {
    const { unmount } = renderMenu(
      { onOpenDatePicker: vi.fn(), selectedBlockIds: ['BLOCK_01', 'BLOCK_02'] },
      onPageHolding(['BLOCK_01', 'BLOCK_02']),
    )
    expect(screen.queryByText(t('datePicker.dueTitle'))).not.toBeInTheDocument()
    unmount()
    renderMenu()
    expect(screen.queryByText(t('datePicker.dueTitle'))).not.toBeInTheDocument()
  })
})

describe('BlockContextMenu Select', () => {
  const row = () => screen.queryByRole('menuitem', { name: t('contextMenu.select') })

  it('starts a selection with the block on touch', async () => {
    vi.mocked(useIsTouch).mockReturnValue(true)
    const user = userEvent.setup()
    const { props } = renderMenu({ onSelect: vi.fn() })

    await user.click(row() as HTMLElement)

    expect(props.onSelect).toHaveBeenCalledExactlyOnceWith('BLOCK_01', 'toggle')
    expect(props.onClose).toHaveBeenCalled()
  })

  it('is not offered with a mouse, on a selected block, or where blocks are not selected', () => {
    let menu = renderMenu({ onSelect: vi.fn() })
    expect(row()).toBeNull()
    menu.unmount()

    vi.mocked(useIsTouch).mockReturnValue(true)
    menu = renderMenu({ onSelect: vi.fn(), selectedBlockIds: ['BLOCK_01'] })
    expect(row()).toBeNull()
    menu.unmount()

    renderMenu()
    expect(row()).toBeNull()
  })
})

/* ── Fix 6: bulk ops apply to the whole multi-selection ──────────────── */

describe('BlockContextMenu bulk mode (Fix 6)', () => {
  const SELECTION = ['BLOCK_01', 'B2', 'B3']
  const onPage = () => onPageHolding(SELECTION)

  it('Delete applies to EVERY selected id via the batch handler when in bulk mode', async () => {
    const user = userEvent.setup()
    const onBatchDelete = vi.fn()
    const { props } = renderMenu({ selectedBlockIds: SELECTION, onBatchDelete }, onPage())

    // Label reflects the selection count.
    await user.click(screen.getByText(t('contextMenu.deleteSelected', { count: SELECTION.length })))

    expect(onBatchDelete).toHaveBeenCalledTimes(1)
    // The per-block onDelete is NOT looped when a batch handler is available.
    expect(props.onDelete).not.toHaveBeenCalled()
    expect(props.onClose).toHaveBeenCalled()
  })

  it('Delete loops per-block onDelete for every selected id when no batch handler', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu({ selectedBlockIds: SELECTION }, onPage())

    await user.click(screen.getByText(t('contextMenu.deleteSelected', { count: SELECTION.length })))

    expect(props.onDelete).toHaveBeenCalledTimes(SELECTION.length)
    for (const id of SELECTION) {
      expect(props.onDelete).toHaveBeenCalledWith(id)
    }
    expect(props.onClose).toHaveBeenCalled()
  })

  it('TODO cycle applies to every selected id in bulk mode', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu({ selectedBlockIds: SELECTION }, onPage())

    await user.click(screen.getByText(t('contextMenu.cycleTodoSelected')))

    expect(props.onToggleTodo).toHaveBeenCalledTimes(SELECTION.length)
    for (const id of SELECTION) {
      expect(props.onToggleTodo).toHaveBeenCalledWith(id)
    }
  })

  it('sets one task state on the whole selection, or clears it', async () => {
    const user = userEvent.setup()
    const onBatchSetTodo = vi.fn()
    renderMenu(
      { selectedBlockIds: ['BLOCK_01', 'BLOCK_02'], actions: { onBatchSetTodo } },
      onPageHolding(['BLOCK_01', 'BLOCK_02']),
    )

    const rows: string[] = [
      t('contextMenu.clearTodoSelected'),
      ...['TODO', 'DOING', 'DONE', 'CANCELLED'].map((state) =>
        t('contextMenu.setTodoSelected', { state }),
      ),
    ]
    const shown = screen.getAllByRole('menuitem').map((row) => row.textContent)
    expect(shown.filter((row) => row !== null && rows.includes(row))).toEqual(rows)
    await user.click(screen.getByText(rows[4] as string))
    expect(onBatchSetTodo).toHaveBeenCalledExactlyOnceWith('CANCELLED')
  })

  it('Priority cycle applies to every selected id in bulk mode', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu({ selectedBlockIds: SELECTION }, onPage())

    await user.click(screen.getByText(t('contextMenu.cyclePrioritySelected')))

    expect(props.onTogglePriority).toHaveBeenCalledTimes(SELECTION.length)
    for (const id of SELECTION) {
      expect(props.onTogglePriority).toHaveBeenCalledWith(id)
    }
  })

  it('Move applies to every selected id in bulk mode', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu({ selectedBlockIds: SELECTION }, onPage())

    // Move up now lives behind the "Move & arrange" disclosure; expand
    // it first, then activate the (now-visible) Move up row.
    await user.click(
      screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.moveArrange')) }),
    )
    await user.click(screen.getByText(t('contextMenu.moveUp')))

    expect(props.onMoveUp).toHaveBeenCalledTimes(SELECTION.length)
    for (const id of SELECTION) {
      expect(props.onMoveUp).toHaveBeenCalledWith(id)
    }
  })

  it.each([
    ['indent', 'contextMenu.indent'],
    ['dedent', 'contextMenu.dedent'],
    ['up', 'contextMenu.moveUp'],
    ['down', 'contextMenu.moveDown'],
  ] as const)(
    'runs the %s once on the selection through onBatchMove when the bag has it',
    async (kind, labelKey) => {
      const user = userEvent.setup()
      const onBatchMove = vi.fn()
      const { props } = renderMenu(
        { selectedBlockIds: SELECTION, actions: { onBatchMove } },
        onPage(),
      )

      await expandMoveArrange(user)
      await user.click(screen.getByText(t(labelKey)))

      expect(onBatchMove).toHaveBeenCalledTimes(1)
      expect(onBatchMove).toHaveBeenCalledWith(SELECTION, kind)
      for (const single of [props.onIndent, props.onDedent, props.onMoveUp, props.onMoveDown]) {
        expect(single).not.toHaveBeenCalled()
      }
      await waitFor(() => expect(props.onClose).toHaveBeenCalled())
    },
  )

  it('cycles priority once on the selection through onBatchCyclePriority when the bag has it', async () => {
    const user = userEvent.setup()
    const onBatchCyclePriority = vi.fn()
    const { props } = renderMenu(
      { selectedBlockIds: SELECTION, actions: { onBatchCyclePriority } },
      onPage(),
    )

    await user.click(screen.getByText(t('contextMenu.cyclePrioritySelected')))

    expect(onBatchCyclePriority).toHaveBeenCalledTimes(1)
    expect(onBatchCyclePriority).toHaveBeenCalledWith(SELECTION)
    expect(props.onTogglePriority).not.toHaveBeenCalled()
  })

  it.each([
    ['the whole selection', SELECTION],
    ['the one block outside a selection', ['BLOCK_01']],
  ])('asks where to for %s', async (_, ids) => {
    const user = userEvent.setup()
    const onMoveToPage = vi.fn()
    const selected = ids === SELECTION ? { selectedBlockIds: SELECTION } : {}
    renderMenu({ ...selected, actions: { onMoveToPage } }, onPage())

    await expandMoveArrange(user)
    await user.click(screen.getByText(t('contextMenu.moveToPage')))

    expect(onMoveToPage).toHaveBeenCalledExactlyOnceWith(ids)
  })

  it.each([
    ['cycles the task state', 'onToggleTodo', 'onBatchCycleTodo', 'cycleTodoSelected', false, []],
    ['folds', 'onToggleCollapse', 'onBatchToggleCollapse', 'collapse', false, [true]],
    ['unfolds', 'onToggleCollapse', 'onBatchToggleCollapse', 'expand', true, [false]],
  ] as const)('%s of a selection once', async (_what, one, batch, label, isCollapsed, how) => {
    const user = userEvent.setup()
    const onOne = vi.fn()
    const onBatch = vi.fn()
    renderMenu(
      {
        selectedBlockIds: SELECTION,
        hasChildren: true,
        isCollapsed,
        actions: { [one]: onOne, [batch]: onBatch },
      },
      onPage(),
    )
    await user.click(screen.getByText(t(`contextMenu.${label}`)))
    expect(onBatch).toHaveBeenCalledExactlyOnceWith(SELECTION, ...how)
    expect(onOne).not.toHaveBeenCalled()
  })

  it('Turn into and Callout convert the whole selection once, whatever the type of the block under the menu', async () => {
    const user = userEvent.setup()
    const onTurnInto = vi.fn()
    const onBatchTurnInto = vi.fn()
    const bulk = {
      selectedBlockIds: SELECTION,
      activeBlockType: 'h2',
      opensTurnInto: true,
      actions: { onTurnInto, onBatchTurnInto, onTurnIntoPage: vi.fn() },
    } as const
    const { unmount } = renderMenu({ ...bulk, selectedBlockIds: [...SELECTION] }, onPage())
    expect(screen.queryByRole('menuitem', { name: t('contextMenu.turnIntoType.page') })).toBeNull()
    await user.click(screen.getByRole('menuitem', { name: /Heading 2/ }))
    expect(onBatchTurnInto).toHaveBeenLastCalledWith(SELECTION, 'h2')
    unmount()

    renderMenu({ ...bulk, selectedBlockIds: [...SELECTION] }, onPage())
    await user.click(screen.getByRole('menuitem', { name: 'Callout' }))
    await user.click(screen.getByRole('menuitem', { name: t('callout.warning') }))
    expect(onBatchTurnInto).toHaveBeenLastCalledWith(SELECTION, 'callout', 'warning')
    expect(onTurnInto).not.toHaveBeenCalled()
  })

  it('Turn into marks the type of the menu’s block where only that one converts', () => {
    renderMenu(
      {
        selectedBlockIds: SELECTION,
        activeBlockType: 'h2',
        opensTurnInto: true,
        actions: { onTurnInto: vi.fn() },
      },
      onPage(),
    )
    expect(screen.getByRole('menuitem', { name: /Heading 2/ })).toHaveAttribute(
      'aria-current',
      'true',
    )
  })

  it('leaves Zoom in, History and Properties to one block', () => {
    const actions = { onZoomIn: vi.fn(), onShowHistory: vi.fn(), onShowProperties: vi.fn() }
    const rows = ['zoomIn', 'history', 'properties'] as const
    const { unmount } = renderMenu({ actions }, onPage())
    for (const row of rows) expect(screen.getByText(t(`contextMenu.${row}`))).toBeInTheDocument()
    unmount()
    renderMenu(
      { actions: { ...actions, onDelete: vi.fn() }, selectedBlockIds: SELECTION },
      onPage(),
    )
    expect(screen.getByRole('menu')).toBeInTheDocument()
    for (const row of rows) expect(screen.queryByText(t(`contextMenu.${row}`))).toBeNull()
  })

  it.each([
    ['a heading with its section beside it', '## Plan', 'PAGE_1', false],
    ['a heading with a block inside', '## Plan', 'BLOCK_01', true],
    ['a line with a block inside', 'Plan', 'BLOCK_01', true],
  ])('zooms into what a zoom shows something of: %s', (_, content, parent_id, offered) => {
    const store = createPageBlockStore('PAGE_1')
    store.setState({
      blocks: [makeBlock({ id: 'BLOCK_01', content }), makeBlock({ id: 'BLOCK_02', parent_id })],
    })
    renderMenu({ hasChildren: true, actions: { onZoomIn: vi.fn() } }, (menu) => (
      <PageBlockContext.Provider value={store}>{menu}</PageBlockContext.Provider>
    ))
    expect(screen.getByText(t('contextMenu.collapse'))).toBeInTheDocument()
    expect(screen.queryByText(t('contextMenu.zoomIn')) !== null).toBe(offered)
  })

  it('offers Insert emoji on one block and not on a selection', () => {
    const onInsertEmoji = vi.fn()
    const { unmount } = renderMenu({ actions: { onInsertEmoji } }, onPage())
    fireEvent.click(screen.getByText(t('contextMenu.insertEmoji')))
    expect(onInsertEmoji).toHaveBeenCalledExactlyOnceWith('BLOCK_01')
    unmount()

    renderMenu({ selectedBlockIds: SELECTION, actions: { onInsertEmoji } }, onPage())
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.queryByText(t('contextMenu.insertEmoji'))).toBeNull()
  })

  it.each([
    ['select', 'onSelect', 'contextMenu.select'],
    ['insertEmoji', 'onInsertEmoji', 'contextMenu.insertEmoji'],
  ] as const)('a menu that names the row %s shows it alone', (id, action, label) => {
    vi.mocked(useIsTouch).mockReturnValue(true)
    renderMenu({ actionIds: new Set([id]), actions: { [action]: vi.fn() } }, onPage())
    expect(screen.getAllByRole('menuitem').map((row) => row.textContent)).toEqual([t(label)])
  })

  it('keeps a single block’s move on the per-block action when the bag has a batch one', async () => {
    const user = userEvent.setup()
    const onBatchMove = vi.fn()
    const { props } = renderMenu({ actions: { onBatchMove } })

    await expandMoveArrange(user)
    await user.click(screen.getByText(t('contextMenu.moveDown')))

    expect(props.onMoveDown).toHaveBeenCalledWith('BLOCK_01')
    expect(onBatchMove).not.toHaveBeenCalled()
  })

  it('stays single-block when the right-clicked block is NOT in the selection', async () => {
    const user = userEvent.setup()
    // Selection of others; the menu opened on BLOCK_01 which is not selected.
    const { props } = renderMenu({ selectedBlockIds: ['B2', 'B3'] }, onPage())

    // The single-block delete label is shown, not the "N selected" one.
    expect(
      screen.queryByText(t('contextMenu.deleteSelected', { count: 2 })),
    ).not.toBeInTheDocument()
    await user.click(screen.getByText(t('contextMenu.delete'), { ignore: 'kbd' }))

    expect(props.onDelete).toHaveBeenCalledTimes(1)
    expect(props.onDelete).toHaveBeenCalledWith('BLOCK_01')
  })

  it('stays single-block for a selection of exactly one block', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu({ selectedBlockIds: ['BLOCK_01'] }, onPage())

    await user.click(screen.getByText(t('contextMenu.delete'), { ignore: 'kbd' }))
    expect(props.onDelete).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onDelete).toHaveBeenCalledTimes(1)
  })

  // A selection left over from another journal day or space.
  it('counts and acts on only the selected blocks this page holds', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu(
      { selectedBlockIds: ['BLOCK_01', 'OTHER_DAY', 'B2'] },
      onPageHolding(['BLOCK_01', 'B2']),
    )

    expect(screen.getByText(t('contextMenu.deleteSelected', { count: 2 }))).toBeInTheDocument()
    await user.click(screen.getByText(t('contextMenu.cycleTodoSelected')))

    expect(props.onToggleTodo).toHaveBeenCalledTimes(2)
    expect(props.onToggleTodo).toHaveBeenCalledWith('BLOCK_01')
    expect(props.onToggleTodo).toHaveBeenCalledWith('B2')
  })

  it('stays single-block when the other selected block is not on this page', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu(
      { selectedBlockIds: ['BLOCK_01', 'OTHER_DAY'] },
      onPageHolding(['BLOCK_01']),
    )

    await user.click(screen.getByText(t('contextMenu.delete'), { ignore: 'kbd' }))
    expect(props.onDelete).toHaveBeenCalledTimes(1)
    expect(props.onDelete).toHaveBeenCalledWith('BLOCK_01')
  })
})

/* ── #1018: the menu reads the LIVE store selection (no per-row array sub) ── */
//
// The perf fix moved the `selectedBlockIds` subscription out of every
// `SortableBlock` row and INTO this menu. These tests pass NO `selectedBlockIds`
// prop, so the menu must read the global store directly — proving bulk mode
// still engages purely from store state, AND that the original stale-snapshot
// regression (bulk mode silently not engaging on the 2nd selected block) does
// not return: the menu reflects whatever the store holds at render time.
describe('BlockContextMenu store-driven bulk mode (#1018)', () => {
  it('reads the global selection from the store when no prop is passed (bulk mode)', async () => {
    const user = userEvent.setup()
    // Two blocks selected in the GLOBAL store, including the right-clicked one.
    // This is the exact state after selecting a 2nd block — the regression the
    // original full-array subscription was added to fix.
    useBlockStore.getState().setSelected(['BLOCK_01', 'B2'])

    const { props } = renderMenu({ onBatchDelete: vi.fn() }, onPageHolding(['BLOCK_01', 'B2']))

    // Bulk-delete label reflects the store count — bulk mode engaged from the
    // store alone, with no `selectedBlockIds` prop.
    await user.click(screen.getByText(t('contextMenu.deleteSelected', { count: 2 })))
    expect(props.onBatchDelete).toHaveBeenCalledTimes(1)
  })

  it('stays single-block when the store selection does not include this block', () => {
    // Selection of OTHER blocks; menu opened on BLOCK_01 (not selected).
    useBlockStore.getState().setSelected(['B2', 'B3'])

    renderMenu({}, onPageHolding(['BLOCK_01', 'B2', 'B3']))

    expect(
      screen.queryByText(t('contextMenu.deleteSelected', { count: 2 })),
    ).not.toBeInTheDocument()
    expect(screen.getByText(t('contextMenu.delete'), { ignore: 'kbd' })).toBeInTheDocument()
  })

  it('stays single-block for an empty store selection', () => {
    // Default beforeEach already cleared the store.
    renderMenu({}, onPageHolding(['BLOCK_01']))
    expect(screen.getByText(t('contextMenu.delete'), { ignore: 'kbd' })).toBeInTheDocument()
  })

  it('an explicit selectedBlockIds prop overrides the store read', async () => {
    const user = userEvent.setup()
    // Store says single-block, but the explicit prop says bulk — prop wins.
    useBlockStore.getState().setSelected(['BLOCK_01'])

    const { props } = renderMenu(
      { selectedBlockIds: ['BLOCK_01', 'B2', 'B3'], onBatchDelete: vi.fn() },
      onPageHolding(['BLOCK_01', 'B2', 'B3']),
    )

    await user.click(screen.getByText(t('contextMenu.deleteSelected', { count: 3 })))
    expect(props.onBatchDelete).toHaveBeenCalledTimes(1)
  })
})

// ── Content copy (block / subtree / selection) ───────────────────────────────
// The three rows copy what the backend renders (`get_blocks_source`) for ids
// on the containing page, so they need that page's flat blocks — i.e. a
// `PageBlockContext`. Without one the menu falls back to the empty page store
// and the rows are absent (asserted below), which is why the rest of this suite
// is unaffected.
describe('BlockContextMenu — clipboard rows', () => {
  // ROOT
  //   └─ BLOCK_01 ("parent")
  //        ├─ CHILD_1 ("child one")
  //        └─ CHILD_2 ("child two")
  //   SIBLING ("sibling")
  const PAGE_BLOCKS = [
    { id: 'BLOCK_01', content: 'parent', parent_id: null, position: 0, depth: 0 },
    { id: 'CHILD_1', content: 'child one', parent_id: 'BLOCK_01', position: 0, depth: 1 },
    { id: 'CHILD_2', content: 'child two', parent_id: 'BLOCK_01', position: 1, depth: 1 },
    { id: 'SIBLING', content: 'sibling', parent_id: null, position: 1, depth: 0 },
  ]
  const SOURCE = '- parent\n'

  function renderWithBlocks(
    overrides: MenuOverrides = {},
    blocks: unknown[] = PAGE_BLOCKS,
  ): ReturnType<typeof renderMenu> {
    const store = createPageBlockStore('PAGE_1')
    store.setState({ blocks: blocks as never })
    return renderMenu(overrides, (children) => (
      <PageBlockContext.Provider value={store}>{children}</PageBlockContext.Provider>
    ))
  }

  /** `get_blocks_source` answers `text`, recording each request in `log`. */
  function stubSource(text: string | Error = SOURCE, log: unknown[] = []): unknown[] {
    stubInvoke(vi.mocked(invoke), {
      get_blocks_source: (args) => {
        log.push(args)
        return text instanceof Error ? Promise.reject(text) : text
      },
    })
    return log
  }

  /** A click on the row named `key`, for the store's blocks. */
  async function press(key: string): Promise<void> {
    await userEvent.setup().click(screen.getByText(t(key)))
  }

  it('starts with Cut, Copy, Paste and Copy link, each with its key, then Copy as', () => {
    renderWithBlocks({ actions: { onCopy: vi.fn(), onPaste: vi.fn() } })
    const group = screen.getAllByRole('group')[0] as HTMLElement
    expect(
      within(group)
        .getAllByRole('menuitem')
        .map((row) => row.textContent),
    ).toEqual(['CutCtrl+X', 'CopyCtrl+C', 'PasteCtrl+V', 'Copy link', 'Copy as'])
  })

  it.each([
    ['pageHeader.cut', true, 0],
    ['pageHeader.copy', false, 1],
  ])('%s hands the block over and closes the menu; only a copy says so', async (key, cut, said) => {
    const onCopy = vi.fn(() => Promise.resolve(true))
    const { props } = renderWithBlocks({ actions: { onCopy } })

    await press(key)

    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1))
    expect(onCopy.mock.calls).toEqual([[['BLOCK_01'], cut]])
    expect(toast.success).toHaveBeenCalledTimes(said)
  })

  it('Copy does not say it copied where there was nothing to copy', async () => {
    const { props } = renderWithBlocks({ actions: { onCopy: () => Promise.resolve(false) } })
    await press('pageHeader.copy')
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1))
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('on a selection, Copy takes it, Paste goes after it, and there is no Copy link', async () => {
    const onCopy = vi.fn(() => Promise.resolve(true))
    const onPaste = vi.fn()
    renderWithBlocks({
      actions: { onCopy, onPaste },
      selectedBlockIds: ['BLOCK_01', 'ELSEWHERE', 'SIBLING'],
    })
    expect(screen.queryByText(t('pageBrowser.rowMenu.copyLink'))).not.toBeInTheDocument()

    await press('pageHeader.copy')
    await press('pageHeader.paste')

    // `ELSEWHERE` is not on this page.
    expect(onCopy.mock.calls).toEqual([[['BLOCK_01', 'SIBLING'], false]])
    expect(onPaste.mock.calls).toEqual([['SIBLING']])
  })

  it('Copy link writes the address for other apps and a reference for Agaric', async () => {
    renderWithBlocks({ blockId: 'SIBLING', hasChildren: false })
    await press('pageBrowser.rowMenu.copyLink')
    await waitFor(() => expect(mockedWriteCopy).toHaveBeenCalledTimes(1))
    const [copy] = mockedWriteCopy.mock.calls[0] ?? []
    expect(copy?.text).toBe('agaric://block/SIBLING')
    expect(copy?.documentText).toBe('((SIBLING))')
    expect(copy?.html).toContain('<a href="agaric://block/SIBLING">sibling</a>')
    expect(toast.success).toHaveBeenCalledWith(t('palette.copyLinkSuccess'))
  })

  it('omits the rows that read a block with no page store above the menu', () => {
    renderMenu()
    openCopyAs()
    expect(screen.queryByText(t('contextMenu.copyBlockContent'))).not.toBeInTheDocument()
    expect(screen.queryByText(t('toolbar.plainText'))).not.toBeInTheDocument()
  })

  it('This block only flushes the draft, then copies the block WITHOUT its children', async () => {
    const log: unknown[] = []
    const unregister = registerActiveDraftFlush('BLOCK_01', async () => {
      log.push('flush')
    })
    stubSource(SOURCE, log)
    renderWithBlocks()
    openCopyAs()

    try {
      await press('contextMenu.copyBlockContent')
      await waitFor(() =>
        expect(mockedWriteCopy).toHaveBeenCalledWith(
          expect.objectContaining({ documentText: SOURCE }),
        ),
      )
    } finally {
      unregister()
    }
    expect(log).toEqual(['flush', { blockIds: ['BLOCK_01'], withChildren: false }])
  })

  it('has no This block only for a block with nothing under it: that is Copy', () => {
    renderWithBlocks({ blockId: 'SIBLING', hasChildren: false })
    openCopyAs()
    expect(screen.getByText(t('toolbar.plainText'))).toBeInTheDocument()
    expect(screen.queryByText(t('contextMenu.copyBlockContent'))).not.toBeInTheDocument()
  })

  it.each([
    ['toolbar.plainText', '- parent\n  - child one'],
    ['referenceSheet.markdown.title', '- **parent**\n  - child one'],
  ])('%s copies the selection roots with their subtrees as text', async (key, text) => {
    const requests = stubSource('- **parent**\n  - child one\n')
    renderWithBlocks({ selectedBlockIds: ['CHILD_1', 'BLOCK_01'] })
    openCopyAs()

    await press(key)

    await waitFor(() => expect(mockedWriteText).toHaveBeenCalledTimes(1))
    expect(mockedWriteText.mock.calls[0]?.[0].trimEnd()).toBe(text)
    expect(requests).toEqual([{ blockIds: ['BLOCK_01'], withChildren: true }])
    expect(toast.success).toHaveBeenCalledWith(t('diagramViewer.copied'))
  })

  it('Share… gives the selection’s text to another app, where Android has the list of them', async () => {
    const shareText = vi.fn()
    window.AgaricShareBridge = {
      readClipboard: () => '',
      readClipboardHtml: () => undefined,
      takePendingText: () => null,
      takePendingAction: () => null,
      setShortcutLabels: () => {},
      showKeyboard: () => {},
      shareText,
    }
    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android 14')
    __resetPlatformCacheForTests()
    onTestFinished(() => {
      delete window.AgaricShareBridge
      agent.mockRestore()
      __resetPlatformCacheForTests()
    })
    const requests = stubSource('- **parent**\n  - child one\n')
    renderWithBlocks({ selectedBlockIds: ['CHILD_1', 'BLOCK_01'] })

    await press('pageHeader.share')

    await waitFor(() => expect(shareText).toHaveBeenCalledWith('', '- parent\n  - child one'))
    expect(requests).toEqual([{ blockIds: ['BLOCK_01'], withChildren: true }])
  })

  it('has no Share… off Android', () => {
    renderWithBlocks()
    expect(screen.getByText(t('contextMenu.copyAs'))).toBeInTheDocument()
    expect(screen.queryByText(t('pageHeader.share'))).not.toBeInTheDocument()
  })

  it('toasts, writing nothing, when the backend render rejects', async () => {
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {})
    stubSource(new Error('pool closed'))
    renderWithBlocks()
    openCopyAs()

    try {
      await press('referenceSheet.markdown.title')
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('palette.copyFailed')))
    } finally {
      errorSpy.mockRestore()
    }
    expect(toast.success).not.toHaveBeenCalled()
    expect(mockedWriteText).not.toHaveBeenCalled()
  })

  it('leaves the clipboard and says nothing when there is nothing to copy', async () => {
    stubSource('')
    const { props } = renderWithBlocks()
    openCopyAs()

    await press('toolbar.plainText')

    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1))
    expect(mockedWriteText).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })
})

// Below the 768 px `useIsMobile` breakpoint the menu is a bottom sheet:
// Radix owns dismissal and placement, floating-ui and the document listeners
// stay off.
describe('BlockContextMenu on a phone', () => {
  const desktopWidth = window.innerWidth
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
  })
  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: desktopWidth })
  })

  it('renders the menu inside a sheet without floating-ui positioning', async () => {
    const { computePosition } = await import('@floating-ui/dom')
    renderMenu()
    const sheet = screen.getByRole('dialog', { name: t('contextMenu.blockActions') })
    const menu = within(sheet).getByRole('menu', { name: t('contextMenu.blockActions') })
    expect(menu).not.toHaveAttribute('style')
    expect(vi.mocked(computePosition)).not.toHaveBeenCalled()
    expect(await axe(sheet)).toHaveNoViolations()
  })

  it('says which block it is for, and nothing for a selection', () => {
    const store = createPageBlockStore('PAGE_1')
    const blocks = [
      { id: 'BLOCK_01', content: '**Buy** milk' },
      { id: 'BLOCK_02', content: 'Eggs' },
    ]
    store.setState({ blocks: blocks as never })
    const inPage = (children: React.ReactElement) => (
      <PageBlockContext.Provider value={store}>{children}</PageBlockContext.Provider>
    )
    const { unmount } = renderMenu({}, inPage)
    expect(screen.getByText('Buy milk')).toBeInTheDocument()
    unmount()
    renderMenu({ selectedBlockIds: ['BLOCK_01', 'BLOCK_02'] }, inPage)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.queryByText('Buy milk')).toBeNull()
  })

  it('a press inside the sheet but off the rows keeps it open', async () => {
    const { props } = renderMenu()
    // The dropdown's outside-press listener arms a frame after opening.
    await new Promise((resolve) => requestAnimationFrame(resolve))
    fireEvent.pointerDown(screen.getByRole('dialog', { name: t('contextMenu.blockActions') }))
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('stays until its sheet has slid away, and can open again before that', async () => {
    const css = document.createElement('style')
    css.textContent = '[data-state=open]{animation-name:in} [data-state=closed]{animation-name:out}'
    document.head.append(css)
    onTestFinished(() => css.remove())
    const { props, rerender } = renderMenu({ position: { x: 1, y: 1 } })
    const sheet = screen.getByRole('dialog')

    fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.delete')) }))
    await waitFor(() => expect(sheet).toHaveAttribute('data-state', 'closed'))
    expect(props.onDelete).toHaveBeenCalledOnce()
    expect(props.onClose).not.toHaveBeenCalled()

    rerender(<BlockContextMenu {...props} position={{ x: 2, y: 2 }} />)
    expect(sheet).toHaveAttribute('data-state', 'open')
    fireEvent.keyDown(sheet, { key: 'Escape' })
    expect(sheet).toHaveAttribute('data-state', 'closed')
    fireEvent(sheet, Object.assign(new Event('animationend'), { animationName: 'out' }))
    await waitFor(() => expect(props.onClose).toHaveBeenCalledOnce())
  })

  it('Escape closes it and gives the focus back to what had it', async () => {
    const user = userEvent.setup()
    render(<button type="button">Written here</button>)
    const opener = screen.getByRole('button', { name: 'Written here' })
    opener.focus()
    const { props, unmount } = renderMenu()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1))
    unmount()

    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('a row runs its action and closes the sheet', async () => {
    const user = userEvent.setup()
    const { props } = renderMenu()
    await user.click(screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.delete')) }))
    expect(props.onDelete).toHaveBeenCalledWith('BLOCK_01')
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1))
  })
})

// As a Radix menu does, the block menu puts its first row's focus
// (and ring) up only when the keyboard opened it; a pointer opening focuses the
// menu itself, and the first arrow key enters the rows.
describe('BlockContextMenu opening focus', () => {
  it('a pointer opening focuses the menu, not its first row', () => {
    fireEvent.pointerDown(document.body)
    renderMenu()
    const menu = screen.getByRole('menu')
    expect(menu).toHaveFocus()
    expect(screen.getAllByRole('menuitem')[0]).not.toHaveFocus()
  })

  it('ArrowDown then enters at the first row and ArrowUp at the last', () => {
    fireEvent.pointerDown(document.body)
    const { unmount } = renderMenu()
    fireEvent.keyDown(focused(), { key: 'ArrowDown' })
    expect(screen.getAllByRole('menuitem')[0]).toHaveFocus()
    unmount()

    fireEvent.pointerDown(document.body)
    renderMenu()
    fireEvent.keyDown(focused(), { key: 'ArrowUp' })
    expect(screen.getAllByRole('menuitem').at(-1)).toHaveFocus()
  })

  it('a modifier pressed first still lets ArrowDown enter at the first row', () => {
    fireEvent.pointerDown(document.body)
    renderMenu()
    const menu = screen.getByRole('menu')
    fireEvent.keyDown(menu, { key: 'Shift', shiftKey: true })
    expect(menu).toHaveFocus()
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(screen.getAllByRole('menuitem')[0]).toHaveFocus()
  })

  it('ArrowDown after a click on a disclosure walks on from it, not from the first row', async () => {
    const user = userEvent.setup()
    fireEvent.pointerDown(document.body)
    renderMenu({ onMerge: vi.fn(), onDuplicate: vi.fn() })
    const toggle = screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.moveArrange')) })
    await user.click(toggle)
    expect(toggle).toHaveFocus()

    await user.keyboard('{ArrowDown}')

    expect(
      screen.getByRole('menuitem', { name: new RegExp(t('contextMenu.indent')) }),
    ).toHaveFocus()
  })

  it('a keyboard opening focuses the first row', () => {
    fireEvent.pointerDown(document.body)
    fireEvent.keyDown(document.body, { key: 'F10', shiftKey: true })
    renderMenu()
    expect(screen.getAllByRole('menuitem')[0]).toHaveFocus()
  })

  it('the menu itself draws no outline when it holds focus', () => {
    fireEvent.pointerDown(document.body)
    renderMenu()
    expect(screen.getByRole('menu')).toHaveClass('outline-hidden')
  })
})

// On a link chip, beside "Open in new tab", wherever there is a side pane.
describe('BlockContextMenu "Open in side pane"', () => {
  const desktopWidth = window.innerWidth
  beforeEach(() => {
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [{ pageId: 'CUR', title: 'Current' }], label: 'Current' }],
      activeTabIndex: 0,
      tabsBySpace: {},
      activeTabIndexBySpace: {},
    })
  })
  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: desktopWidth })
  })

  /** Stands in for `useBlockNavigateToLink`: a page link's id is its page's. */
  function navigate(linkId: string, openPage: NavigateToPageFn): Promise<void> {
    openPage(linkId, 'Target page')
    return Promise.resolve()
  }

  const onClose = vi.fn()

  /** The menu as the block tree mounts it: its link opener is the real one. */
  function MenuWithLinkOpener({ pageLinkId }: { pageLinkId?: string }): React.ReactElement {
    const onOpenLinkInNewTab = useOpenLinkInNewTab(navigate)
    return (
      <>
        <BlockContextMenu
          blockId="BLOCK_01"
          position={{ x: 100, y: 200 }}
          onClose={onClose}
          pageLinkId={pageLinkId}
          actions={{ onOpenLinkInNewTab }}
        />
        <output data-testid="pane-page">{useSidePane()?.pageId ?? 'closed'}</output>
      </>
    )
  }

  function renderBesideAPane(pageLinkId?: string) {
    return render(
      <SidePaneProvider>
        <MenuWithLinkOpener {...(pageLinkId === undefined ? {} : { pageLinkId })} />
      </SidePaneProvider>,
    )
  }

  const paneRow = () => screen.queryByRole('menuitem', { name: t('sidePane.openIn') })
  const tabRow = () => screen.queryByRole('menuitem', { name: t('tabs.openInNewTab') })

  it('opens the chip’s page in the pane from the keyboard, not in a tab, and closes the menu', async () => {
    const user = userEvent.setup()
    renderBesideAPane('TARGET_01')
    // Past Copy link and Copy as.
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(tabRow()).toHaveFocus()
    expect(screen.getByTestId('pane-page')).toHaveTextContent('closed')

    await user.keyboard('{ArrowDown}')
    expect(paneRow()).toHaveFocus()
    await user.keyboard('{Enter}')

    expect(screen.getByTestId('pane-page')).toHaveTextContent('TARGET_01')
    expect(useTabsStore.getState().tabs).toHaveLength(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('has no a11y violations with the row shown', async () => {
    renderBesideAPane('TARGET_01')
    expect(paneRow()).toBeInTheDocument()
    expect(await axe(screen.getByRole('menu'))).toHaveNoViolations()
  })

  it.each([
    ['outside a pane provider', () => render(<MenuWithLinkOpener pageLinkId="TARGET_01" />)],
    [
      'in a phone layout',
      () => {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
        renderBesideAPane('TARGET_01')
      },
    ],
  ])('offers the tab alone where there is no pane (%s)', (_case, renderIt) => {
    renderIt()

    expect(tabRow()).toBeInTheDocument()
    expect(paneRow()).not.toBeInTheDocument()
  })

  it('has no row when the menu opened off a chip', () => {
    renderBesideAPane()

    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(paneRow()).not.toBeInTheDocument()
  })

  it('has no row where nothing can open a link', () => {
    renderMenu({ pageLinkId: 'TARGET_01', onOpenLinkInNewTab: undefined }, (menu) => (
      <SidePaneProvider>{menu}</SidePaneProvider>
    ))

    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(paneRow()).not.toBeInTheDocument()
  })
})
