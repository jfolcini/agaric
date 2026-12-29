/**
 * Tests for the built-in Android back-chain steps.
 *
 * overlayBackHandler:
 * - declines when no overlay is open
 * - consumes the press and dispatches a synthetic Escape keydown when a
 *   Radix-style overlay surface is open (dialog/alertdialog/menu/listbox)
 * - ignores `data-state="open"` on non-overlay roles (collapsibles)
 *
 * navigationBackHandler:
 * - page-editor with a page stack → `useTabsStore.goBack()`
 * - page-editor with an empty stack → the SAME exit view `goBack` would use
 *   (the tab's recorded origin, else `DEFAULT_PAGE_EXIT_VIEW`). This
 *   used to hard-code `journal` while `goBack` hard-coded `pages`.
 * - any non-journal view → return to journal
 * - journal (true root) → declines
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { navigationBackHandler, overlayBackHandler } from '@/stores/back-handlers'
import { useNavigationStore } from '@/stores/navigation'
import { useResolveStore } from '@/stores/resolve'
import { DEFAULT_PAGE_EXIT_VIEW, resetTabIdCounter, useTabsStore } from '@/stores/tabs'

/** The view on screen, or the top page's id in the editor. */
function screen(): string {
  const view = useNavigationStore.getState().currentView
  if (view !== 'page-editor') return view
  const { tabs, activeTabIndex } = useTabsStore.getState()
  return tabs[activeTabIndex]?.pageStack.at(-1)?.pageId ?? view
}

/** Presses back until the handler declines, returning where each handled press landed. */
async function pressBackUntilDeclined(): Promise<string[]> {
  const landed: string[] = []
  for (let press = 0; press < 10; press++) {
    if (!navigationBackHandler()) return landed
    await Promise.resolve()
    landed.push(screen())
  }
  throw new Error(`back never declined: ${landed.join(' → ')}`)
}

function resetStores() {
  resetTabIdCounter()
  useResolveStore.setState({ cache: new Map() })
  useNavigationStore.setState({
    currentView: 'journal',
    currentViewBySpace: {},
    selectedBlockId: null,
    navHistoryBySpace: {},
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
    tabsBySpace: {},
    activeTabIndexBySpace: {},
  })
}

describe('overlayBackHandler', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('declines when nothing is open', () => {
    expect(overlayBackHandler()).toBe(false)
  })

  it('leaves a field with an unsaved change, so its text is saved, with nothing open too', () => {
    document.body.innerHTML = '<input data-unsaved="true"><input>'
    const [changed, untouched] = document.querySelectorAll('input')
    changed?.focus()
    expect(overlayBackHandler()).toBe(false)
    expect(document.activeElement).toBe(document.body)
    untouched?.focus()
    overlayBackHandler()
    expect(document.activeElement).toBe(untouched)
  })

  it.each(['dialog', 'alertdialog', 'menu', 'listbox'] as const)(
    'consumes the press and dispatches Escape when a %s overlay is open',
    (role) => {
      const overlay = document.createElement('div')
      overlay.setAttribute('role', role)
      overlay.setAttribute('data-state', 'open')
      document.body.append(overlay)

      const onKeydown = vi.fn()
      window.addEventListener('keydown', onKeydown)
      try {
        expect(overlayBackHandler()).toBe(true)
        expect(onKeydown).toHaveBeenCalledTimes(1)
        const event = onKeydown.mock.calls[0]?.[0] as KeyboardEvent
        expect(event.key).toBe('Escape')
        expect(event.bubbles).toBe(true)
      } finally {
        window.removeEventListener('keydown', onKeydown)
      }
    },
  )

  it.each(['dialog', 'menu'] as const)(
    'consumes the press for a hand-rolled %s, which carries no data-state',
    (role) => {
      const overlay = document.createElement('div')
      overlay.setAttribute('role', role)
      document.body.append(overlay)

      expect(overlayBackHandler()).toBe(true)
    },
  )

  it.each([
    ['consumes the press while the editor’s suggestion menu shows', 'visible', true],
    ['ignores a suggestion menu that waits, hidden, for its first results', 'hidden', false],
  ])('%s', (_case, visibility, consumed) => {
    const popup = document.createElement('div')
    popup.className = 'suggestion-popup'
    popup.style.visibility = visibility
    document.body.append(popup)

    expect(overlayBackHandler()).toBe(consumed)
  })

  it('ignores a listbox with no data-state, as the graph is one', () => {
    const graph = document.createElement('div')
    graph.setAttribute('role', 'listbox')
    document.body.append(graph)

    expect(overlayBackHandler()).toBe(false)
  })

  it('dispatches the Escape on the focused element, not document.body', () => {
    // React ≥17 delegates keydown at root/portal containers; an event
    // dispatched on `document.body` never passes through them, so React
    // `onKeyDown` Escape handlers (palette action menu, …) would never
    // fire. A real hardware Escape targets the focused element — the
    // synthetic press must reproduce that path. Regression test for the
    // dead-back-button scenario.
    const overlay = document.createElement('div')
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('data-state', 'open')
    const button = document.createElement('button')
    overlay.append(button)
    document.body.append(overlay)
    button.focus()
    expect(document.activeElement).toBe(button)

    const onOverlayKeydown = vi.fn()
    overlay.addEventListener('keydown', onOverlayKeydown)

    expect(overlayBackHandler()).toBe(true)

    // The event bubbled THROUGH the overlay (target = focused button),
    // which only happens when it is dispatched on the focused element.
    expect(onOverlayKeydown).toHaveBeenCalledTimes(1)
    const event = onOverlayKeydown.mock.calls[0]?.[0] as KeyboardEvent
    expect(event.target).toBe(button)
  })

  it('falls back to document.body when nothing is focused', () => {
    const overlay = document.createElement('div')
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('data-state', 'open')
    document.body.append(overlay)
    ;(document.activeElement as HTMLElement | null)?.blur()

    const onKeydown = vi.fn()
    window.addEventListener('keydown', onKeydown)
    try {
      expect(overlayBackHandler()).toBe(true)
      expect(onKeydown).toHaveBeenCalledTimes(1)
      const event = onKeydown.mock.calls[0]?.[0] as KeyboardEvent
      expect(event.target).toBe(document.body)
    } finally {
      window.removeEventListener('keydown', onKeydown)
    }
  })

  it.each([
    ['ignores a menu inside a popover that is closing', 'closed', false],
    ['consumes the press for a menu inside an open popover', 'open', true],
  ])('%s', (_case, state, consumed) => {
    const popover = document.createElement('div')
    popover.setAttribute('role', 'dialog')
    popover.setAttribute('data-state', state)
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    popover.append(menu)
    document.body.append(popover)

    expect(overlayBackHandler()).toBe(consumed)
  })

  it('ignores closed overlays and open non-overlay surfaces', () => {
    const closedDialog = document.createElement('div')
    closedDialog.setAttribute('role', 'dialog')
    closedDialog.setAttribute('data-state', 'closed')
    document.body.append(closedDialog)

    // Collapsible / accordion triggers also carry data-state="open" but
    // must never swallow a back press.
    const collapsible = document.createElement('div')
    collapsible.setAttribute('data-state', 'open')
    document.body.append(collapsible)

    expect(overlayBackHandler()).toBe(false)
  })
})

describe('navigationBackHandler', () => {
  beforeEach(() => {
    resetStores()
  })

  it('pops the page stack via goBack when in page-editor with history', () => {
    useTabsStore.setState({
      tabs: [
        {
          id: '0',
          pageStack: [
            { pageId: 'P1', title: 'One' },
            { pageId: 'P2', title: 'Two' },
          ],
          label: 'Two',
        },
      ],
      activeTabIndex: 0,
    })
    useNavigationStore.setState({ currentView: 'page-editor' })

    expect(navigationBackHandler()).toBe(true)
    const { tabs, activeTabIndex } = useTabsStore.getState()
    expect(tabs[activeTabIndex]?.pageStack).toEqual([{ pageId: 'P1', title: 'One' }])
    expect(useNavigationStore.getState().currentView).toBe('page-editor')
  })

  // Was `'journal'`, which disagreed with `goBack`'s hard-coded
  // `'pages'` for the same "leave the editor" intent. Both now resolve through
  // `exitViewForTab`, so the gesture and the in-page Back button agree.
  it('leaves the editor for the shared fallback when the stack is already empty', () => {
    useNavigationStore.setState({ currentView: 'page-editor' })

    expect(navigationBackHandler()).toBe(true)
    expect(useNavigationStore.getState().currentView).toBe(DEFAULT_PAGE_EXIT_VIEW)
  })

  it('honours the tab’s recorded origin when the stack is already empty', () => {
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [], label: '', enteredFrom: 'tags' }],
      activeTabIndex: 0,
    })
    useNavigationStore.setState({ currentView: 'page-editor' })

    expect(navigationBackHandler()).toBe(true)
    expect(useNavigationStore.getState().currentView).toBe('tags')
  })

  // The two fallbacks agree: the Android gesture and `goBack` (the in-page
  // Back button / delete-page / stale-page heal) land on the SAME view for the
  // same tab — both for a recorded origin and for an unknown one.
  it.each([
    { origin: 'journal' as const, expected: 'journal' },
    { origin: undefined, expected: DEFAULT_PAGE_EXIT_VIEW },
  ])(
    'gesture and goBack agree on the exit view (origin: $origin)',
    ({ origin, expected }: { origin: 'journal' | undefined; expected: string }) => {
      const tabWith = (stack: { pageId: string; title: string }[]) => [
        { id: '0', pageStack: stack, label: '', ...(origin ? { enteredFrom: origin } : {}) },
      ]

      // Path A — the Android gesture on a one-page stack (delegates to goBack).
      useTabsStore.setState({
        tabs: tabWith([{ pageId: 'P1', title: 'One' }]),
        activeTabIndex: 0,
      })
      useNavigationStore.setState({ currentView: 'page-editor' })
      expect(navigationBackHandler()).toBe(true)
      const viaGesture = useNavigationStore.getState().currentView

      // Path B — the in-page Back button / delete flow calling goBack directly.
      useTabsStore.setState({
        tabs: tabWith([{ pageId: 'P1', title: 'One' }]),
        activeTabIndex: 0,
      })
      useNavigationStore.setState({ currentView: 'page-editor' })
      useTabsStore.getState().goBack()
      const viaButton = useNavigationStore.getState().currentView

      expect(viaGesture).toBe(expected)
      expect(viaButton).toBe(expected)
    },
  )

  it('returns to journal from any non-journal view', () => {
    useNavigationStore.setState({ currentView: 'settings' })

    expect(navigationBackHandler()).toBe(true)
    expect(useNavigationStore.getState().currentView).toBe('journal')
  })

  // The gesture and the header's Back button walk the same history.
  it('walks the Back history before the fallback rules', async () => {
    useNavigationStore.getState().setView('settings')
    await Promise.resolve()
    useNavigationStore.getState().setView('pages')
    await Promise.resolve()

    expect(navigationBackHandler()).toBe(true)
    expect(useNavigationStore.getState().currentView).toBe('settings')
  })

  it('declines at the journal root so the caller can exit', () => {
    expect(navigationBackHandler()).toBe(false)
    expect(useNavigationStore.getState().currentView).toBe('journal')
  })

  // A launch restores the last view with an empty history, so only the
  // fallback rules have anywhere to go; repeated presses must still exit.
  it('reaches the journal root from a restored view, then declines', async () => {
    useNavigationStore.setState({ currentView: 'pages', navHistoryBySpace: {} })
    await Promise.resolve()

    expect(await pressBackUntilDeclined()).toEqual(['journal'])
  })

  it('unwinds a restored page stack to the journal root, then declines', async () => {
    useTabsStore.setState({
      tabs: [
        {
          id: '0',
          pageStack: [
            { pageId: 'X', title: 'Ex' },
            { pageId: 'A', title: 'Ay' },
          ],
          label: 'Ay',
        },
      ],
      activeTabIndex: 0,
    })
    useNavigationStore.setState({ currentView: 'page-editor', navHistoryBySpace: {} })
    await Promise.resolve()

    expect(await pressBackUntilDeclined()).toEqual(['X', DEFAULT_PAGE_EXIT_VIEW, 'journal'])
  })

  it('falls through to the fallback rules when every earlier entry is a deleted page', async () => {
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [{ pageId: 'P1', title: 'One' }], label: 'One' }],
      activeTabIndex: 0,
    })
    useNavigationStore.setState({ currentView: 'page-editor', navHistoryBySpace: {} })
    await Promise.resolve()
    useNavigationStore.getState().setView('settings')
    await Promise.resolve()
    useResolveStore.getState().set('P1', 'One', true)

    expect(await pressBackUntilDeclined()).toEqual(['journal'])
  })
})
