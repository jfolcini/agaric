/**
 * Tests for the palette command registry (#922 focus: the "Keyboard
 * shortcuts" entry).
 *
 * The `?` chord is suppressed while an editor is focused (so a literal `?`
 * types during outlining), so the command palette is the editor-agnostic path
 * to the cheatsheet. The command must dispatch `SHOW_SHORTCUTS_EVENT` (which
 * `useAppDialogs` listens for to open the sheet) and close the palette.
 */

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

vi.mock('@/lib/platform/window', () => ({ quitApp: vi.fn() }))
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      // Opening a page stamps it for the Pages view's "Last opened" sort.
      recordPageOpen: () => Promise.resolve({ status: 'ok', data: null }),
    },
  }
})

import { allPaletteCommands, getPaletteCommand, PALETTE_COMMANDS } from '@/hooks/palette-commands'
import { i18n } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import {
  type NewPageRequest,
  OPEN_NEW_PAGE_DIALOG_EVENT,
  OPEN_QUICK_CAPTURE_EVENT,
  PAGE_ACTION_EVENT,
  SHOW_SHORTCUTS_EVENT,
  SYNC_NOW_EVENT,
  TOGGLE_PAGE_MODE_EVENT,
} from '@/lib/overlay-events'
import { quitApp } from '@/lib/platform/window'
import {
  type LocalGraphPreference,
  PREFERENCES,
  readPreference,
  writePreference,
} from '@/lib/preferences'
import { SETTINGS_INDEX } from '@/lib/settings-index'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'

it('has a text for the label of every command', () => {
  const unnamed = allPaletteCommands().filter((cmd) => !i18n.exists(cmd.labelKey))
  expect(unnamed.map((cmd) => cmd.id)).toEqual([])
})

describe('PALETTE_COMMANDS — keyboard-shortcuts entry (#922)', () => {
  const listener = vi.fn()
  const handler: EventListener = (e) => listener(e)

  beforeEach(() => {
    listener.mockClear()
    window.addEventListener(SHOW_SHORTCUTS_EVENT, handler)
  })
  afterEach(() => {
    window.removeEventListener(SHOW_SHORTCUTS_EVENT, handler)
  })

  it('registers a "keyboard-shortcuts" command surfacing the showShortcuts chord', () => {
    const cmd = getPaletteCommand('keyboard-shortcuts')
    expect(cmd).toBeDefined()
    expect(cmd?.category).toBe('action')
    // The inline chord chip advertises the `?` binding for the non-editing case.
    expect(cmd?.shortcutId).toBe('showShortcuts')
  })

  it('dispatches SHOW_SHORTCUTS_EVENT and closes the palette when run', () => {
    const cmd = getPaletteCommand('keyboard-shortcuts')
    const onClose = vi.fn()
    const onEscalate = vi.fn()

    cmd?.run({ onClose, onEscalate })

    expect(listener).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
    // It opens the sheet via the event — not by escalating to the search view.
    expect(onEscalate).not.toHaveBeenCalled()
  })

  it('every command id is unique', () => {
    const ids = PALETTE_COMMANDS.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

// "New page" opens the New page dialog; the page is made there.
describe('PALETTE_COMMANDS — create-new-page opens the New page dialog', () => {
  it('closes the palette and opens the dialog with no title', () => {
    const onClose = vi.fn()
    const opened: string[] = []
    const listener = (e: Event) => opened.push((e as CustomEvent<NewPageRequest>).detail.title)
    window.addEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
    try {
      getPaletteCommand('create-new-page')?.run({ onClose, onEscalate: vi.fn() })
    } finally {
      window.removeEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
    }
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(opened).toEqual([''])
  })

  it('is for a new tab only from a palette that is open for one, not when it is repeated', () => {
    const newTabs: boolean[] = []
    const listener = (e: Event) => newTabs.push((e as CustomEvent<NewPageRequest>).detail.newTab)
    const run = () =>
      getPaletteCommand('create-new-page')?.run({ onClose: vi.fn(), onEscalate: vi.fn() })
    const palette = useCommandPaletteStore.getState()
    window.addEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
    try {
      palette.open$()
      useCommandPaletteStore.setState({ newTab: true })
      run()
      palette.close()
      run()
    } finally {
      window.removeEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
    }
    expect(newTabs).toEqual([true, false])
  })
})

// The sidebar's theme row and Status view are gone; these two
// commands are their keyboard paths.
describe('PALETTE_COMMANDS — toggle-theme and go-status (#5269)', () => {
  beforeEach(() => {
    localStorage.removeItem('theme-preference')
    useNavigationStore.setState({ currentView: 'journal', pendingSettingsTab: null })
  })

  it('toggle-theme advances the stored theme preference and closes the palette', () => {
    const onClose = vi.fn()

    getPaletteCommand('toggle-theme')?.run({ onClose, onEscalate: vi.fn() })

    // auto (light system) → dark, the next step that changes what is shown.
    expect(localStorage.getItem('theme-preference')).toBe('dark')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('go-status opens Settings with the Status tab requested', () => {
    const onClose = vi.fn()

    getPaletteCommand('go-status')?.run({ onClose, onEscalate: vi.fn() })

    const navigation = useNavigationStore.getState()
    expect(navigation.currentView).toBe('settings')
    expect(navigation.pendingSettingsTab).toBe('status')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('PALETTE_COMMANDS — go-agenda', () => {
  it('opens the journal in agenda mode, as the sidebar row does', () => {
    useNavigationStore.setState({ currentView: 'pages' })
    useJournalStore.setState({ mode: 'daily' })
    const onClose = vi.fn()

    getPaletteCommand('go-agenda')?.run({ onClose, onEscalate: vi.fn() })

    expect(useNavigationStore.getState().currentView).toBe('journal')
    expect(useJournalStore.getState().mode).toBe('agenda')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['agenda', 'daily'],
    ['weekly', 'weekly'],
  ] as const)('go-journal, from the %s mode, opens the %s one', (from, to) => {
    useJournalStore.setState({ mode: from })
    getPaletteCommand('go-journal')?.run({ onClose: vi.fn(), onEscalate: vi.fn() })
    expect(useJournalStore.getState().mode).toBe(to)
  })
})

// One action from the open page lands on its local graph. GraphView
// seeds local mode from the active tab's top page and reads the per-space mode
// on mount, so the persisted mode plus the view are the whole observable effect.
describe('PALETTE_COMMANDS — show-page-in-graph (#5433)', () => {
  const run = () =>
    getPaletteCommand('show-page-in-graph')?.run({ onClose: vi.fn(), onEscalate: vi.fn() })
  const graphLocalKeys = () =>
    Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k) =>
      k?.startsWith('agaric:graph-local'),
    )

  beforeEach(() => {
    localStorage.clear()
    useSpaceStore.setState({
      currentSpaceId: 'SPACE_TEST',
      availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
      isReady: true,
    })
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [{ pageId: 'PAGE_1', title: 'Page one' }], label: '' }],
      activeTabIndex: 0,
    })
    useNavigationStore.setState({ currentView: 'page-editor' })
  })

  it('turns local mode on for the active space, keeps the depth, and opens the graph', () => {
    writePreference<LocalGraphPreference>(
      PREFERENCES.graphLocal,
      { active: false, hops: 1 },
      'SPACE_TEST',
    )
    const onClose = vi.fn()

    getPaletteCommand('show-page-in-graph')?.run({ onClose, onEscalate: vi.fn() })

    expect(useNavigationStore.getState().currentView).toBe('graph')
    expect(readPreference(PREFERENCES.graphLocal, 'SPACE_TEST')).toEqual({ active: true, hops: 1 })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('offers its shortcut chip through the keyboard config', () => {
    expect(getPaletteCommand('show-page-in-graph')?.shortcutId).toBe('showPageInGraph')
  })

  it('changes nothing when the editor shows no page', () => {
    useNavigationStore.setState({ currentView: 'journal' })
    run()
    expect(useNavigationStore.getState().currentView).toBe('journal')

    useNavigationStore.setState({ currentView: 'page-editor' })
    useTabsStore.setState({ tabs: [{ id: '0', pageStack: [], label: '' }], activeTabIndex: 0 })
    run()
    expect(useNavigationStore.getState().currentView).toBe('page-editor')

    expect(graphLocalKeys()).toEqual([])
  })

  it('fails closed without an active space: no mode written under any key', () => {
    useSpaceStore.setState({ currentSpaceId: null, isReady: false })
    // The space switch swaps in that space's view and tabs; put the page back
    // so only the missing space can stop the command.
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [{ pageId: 'PAGE_1', title: 'Page one' }], label: '' }],
      activeTabIndex: 0,
    })
    useNavigationStore.setState({ currentView: 'page-editor' })

    run()

    expect(useNavigationStore.getState().currentView).toBe('page-editor')
    expect(graphLocalKeys()).toEqual([])
  })
})

describe('PALETTE_COMMANDS — the Obsidian keymap’s global chords', () => {
  it.each([
    ['navigate-back', 'navigateBack'],
    ['navigate-forward', 'navigateForward'],
    ['reopen-closed-tab', 'reopenClosedTab'],
    ['toggle-page-mode', 'togglePageMode'],
  ])('%s shows the %s chord', (id, shortcutId) => {
    expect(getPaletteCommand(id)?.shortcutId).toBe(shortcutId)
  })

  it('reopen-closed-tab closes the palette and brings the closed tab back', () => {
    const tabs = [
      { id: '1', pageStack: [{ pageId: 'P_A', title: 'A' }], label: 'A' },
      { id: '2', pageStack: [{ pageId: 'P_B', title: 'B' }], label: 'B' },
    ]
    useTabsStore.setState({
      tabs,
      activeTabIndex: 0,
      tabsBySpace: {},
      activeTabIndexBySpace: {},
      closedTabs: [],
    })
    useTabsStore.getState().closeTab(1)
    const onClose = vi.fn()

    getPaletteCommand('reopen-closed-tab')?.run({ onClose, onEscalate: vi.fn() })

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(useTabsStore.getState().tabs.map((tab) => tab.label)).toEqual(['A', 'B'])
  })

  it('navigate-back steps the header’s history back', () => {
    const space = useSpaceStore.getState().currentSpaceId ?? '__legacy__'
    useNavigationStore.setState({ currentView: 'tags' })
    useNavigationStore.getState().setNavHistory(space, {
      entries: [
        { kind: 'view', view: 'pages' },
        { kind: 'view', view: 'tags' },
      ],
      index: 1,
    })

    getPaletteCommand('navigate-back')?.run({ onClose: vi.fn(), onEscalate: vi.fn() })

    expect(useNavigationStore.getState().currentView).toBe('pages')
  })

  it('toggle-page-mode asks the open page’s header to switch', () => {
    const listener = vi.fn()
    window.addEventListener(TOGGLE_PAGE_MODE_EVENT, listener)
    try {
      getPaletteCommand('toggle-page-mode')?.run({ onClose: vi.fn(), onEscalate: vi.fn() })
      expect(listener).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener(TOGGLE_PAGE_MODE_EVENT, listener)
    }
  })
})

describe('commands for views, spaces and Settings sections (#7604)', () => {
  const run = (id: string) => {
    const onClose = vi.fn()
    getPaletteCommand(id)?.run({ onClose, onEscalate: vi.fn() })
    expect(onClose).toHaveBeenCalledOnce()
  }
  const space = (id: string, name: string) => ({ id, name, accent_color: null })

  beforeEach(() => {
    useNavigationStore.setState({ currentView: 'pages', pendingSettingsTab: null })
    useJournalStore.setState({ mode: 'daily' })
    useSpaceStore.setState({
      currentSpaceId: 'S1',
      availableSpaces: [space('S1', 'Personal'), space('S2', 'Work')],
    })
  })
  afterEach(() => useSpaceStore.setState({ currentSpaceId: null, availableSpaces: [] }))

  it.each([
    ['go-journal', 'daily'],
    ['go-agenda', 'agenda'],
    ['go-week', 'weekly'],
    ['go-month', 'monthly'],
    ['go-stream', 'stream'],
  ])('%s opens the journal in its %s mode', (id, mode) => {
    run(id)
    expect(useNavigationStore.getState().currentView).toBe('journal')
    expect(useJournalStore.getState().mode).toBe(mode)
  })

  it('names the space and the Settings section a command goes to', () => {
    expect(getPaletteCommand('switch-space-S2')?.labelName?.()).toBe('Work')
    expect(getPaletteCommand('settings-appearance')?.labelName?.()).toBe('Appearance')
  })

  it('offers the other spaces, and running one switches to it', () => {
    const ids = () => allPaletteCommands().flatMap(({ id }) => (id.startsWith('switch-') ? id : []))
    expect(ids()).toEqual(['switch-space-S2'])
    run('switch-space-S2')
    expect(useSpaceStore.getState().currentSpaceId).toBe('S2')
    expect(ids()).toEqual(['switch-space-S1'])
  })

  it.each([
    ['settings-appearance', 'appearance'],
    ['import', 'data'],
  ])('%s opens Settings on %s', (id, tab) => {
    run(id)
    expect(useNavigationStore.getState().currentView).toBe('settings')
    expect(useNavigationStore.getState().pendingSettingsTab).toBe(tab)
  })

  it('has one command per Settings section, App health last, then one per setting', () => {
    const last = allPaletteCommands().slice(
      allPaletteCommands().findIndex(({ id }) => id === 'settings-general'),
    )
    expect(last.slice(0, 13).map(({ id }) => id)).toEqual([
      'settings-general',
      'settings-appearance',
      'settings-editor',
      'settings-keyboard',
      'settings-notifications',
      'settings-spaces',
      'settings-properties',
      'settings-agent',
      'settings-integrations',
      'settings-sync',
      'settings-data',
      'settings-help',
      'go-status',
    ])
    expect(new Set(last.map(({ setting }) => setting))).toEqual(new Set(SETTINGS_INDEX))
    expect(last).toHaveLength(SETTINGS_INDEX.length)
    expect(new Set(last.slice(13).map(({ category }) => category))).toEqual(new Set(['setting']))
  })

  it('opens Settings on the row a setting is', () => {
    run('setting-settings.zoomLabel')
    const { currentView, pendingSetting } = useNavigationStore.getState()
    expect(currentView).toBe('settings')
    expect(pendingSetting).toMatchObject({ tab: 'appearance', labelKey: 'settings.zoomLabel' })
  })

  it.each([
    ['quick-capture', OPEN_QUICK_CAPTURE_EVENT, ''],
    ['sync-now', SYNC_NOW_EVENT, null],
  ])('%s asks the app for it', (id, event, detail) => {
    const heard: unknown[] = []
    const listener = (e: Event) => heard.push((e as CustomEvent).detail)
    window.addEventListener(event, listener, { once: true })
    run(id)
    expect(heard).toEqual([detail])
  })

  it('Bookmark this page says so when no page is on screen', () => {
    const error = vi.spyOn(notify, 'error')
    run('bookmark-page')
    expect(error).toHaveBeenCalledWith('No page is open to bookmark')
  })
})

it('Quit Agaric closes the palette and ends the app, and is offered on a computer only', () => {
  const onClose = vi.fn()
  const quit = getPaletteCommand('quit')
  quit?.run({ onClose, onEscalate: vi.fn() })
  expect(onClose).toHaveBeenCalledOnce()
  expect(quitApp).toHaveBeenCalledExactlyOnceWith()
  expect(quit?.requires).toBe('desktop')
})

describe('the page menu’s rows as commands', () => {
  const asked = vi.fn()
  const listener = (e: Event) => asked((e as CustomEvent<unknown>).detail)
  const ids = () =>
    allPaletteCommands()
      .map((command) => command.id)
      .filter((id) => id.startsWith('page-'))

  beforeEach(() => {
    asked.mockClear()
    window.addEventListener(PAGE_ACTION_EVENT, listener)
    useSpaceStore.setState({
      currentSpaceId: 'HOME',
      availableSpaces: [
        { id: 'HOME', name: 'Home', accent_color: null },
        { id: 'WORK', name: 'Work', accent_color: null },
      ],
    })
    useNavigationStore.setState({ currentView: 'journal' })
    useTabsStore.getState().openInNewTab('PAGE_A', 'Alpha')
  })
  afterEach(() => {
    window.removeEventListener(PAGE_ACTION_EVENT, listener)
    useNavigationStore.setState({ currentView: 'journal' })
  })

  it('are there while a page is on screen, each move naming another space', () => {
    useNavigationStore.setState({ currentView: 'journal' })
    expect(ids()).toEqual([])
    useNavigationStore.setState({ currentView: 'page-editor' })
    expect(ids()).toEqual([
      'page-rename',
      'page-add-alias',
      'page-add-tag',
      'page-properties',
      'page-set-icon',
      'page-outline',
      'page-history',
      'page-copy-app-link',
      'page-save-markdown',
      'page-print',
      'page-move-WORK',
      'page-delete',
    ])
    expect(getPaletteCommand('page-move-WORK')?.labelName?.()).toBe('Work')
  })

  it('fold and unfold the headings only where the page menu does', () => {
    useNavigationStore.setState({ currentView: 'page-editor' })
    const folds = () => ids().filter((id) => id.endsWith('fold-headings'))
    expect(folds()).toEqual([])
    const header = document.createElement('div')
    header.dataset['foldsHeadings'] = 'true'
    document.body.append(header)
    onTestFinished(() => header.remove())
    expect(folds()).toEqual(['page-fold-headings', 'page-unfold-headings'])
  })

  it('stand after going to a space, whose name both hold', () => {
    useNavigationStore.setState({ currentView: 'page-editor' })
    const named = allPaletteCommands().filter((command) => command.labelName?.() === 'Work')
    expect(named.map(({ id }) => id)).toEqual(['switch-space-WORK', 'page-move-WORK'])
  })

  it('offer no move of a space’s own page', () => {
    useTabsStore.getState().openInNewTab('WORK', 'Work')
    useNavigationStore.setState({ currentView: 'page-editor' })
    expect(ids().filter((id) => id.startsWith('page-move'))).toEqual([])
  })

  it('ask the page once the palette is closed', () => {
    useNavigationStore.setState({ currentView: 'page-editor' })
    const onClose = vi.fn()
    getPaletteCommand('page-move-WORK')?.run({ onClose, onEscalate: vi.fn() })
    expect(asked.mock.calls).toEqual([[{ action: 'move', spaceId: 'WORK' }]])
    expect(onClose).toHaveBeenCalledBefore(asked)
  })
})
