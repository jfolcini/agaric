/**
 * What `App` alone wires up: the search overlays' chunks, whose first load only a
 * file of its own can see, and the notice of a template's left-out values.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { App } from '@/App'
import { t } from '@/lib/i18n'
import { openNewMeetingDialog } from '@/lib/overlay-events'
import { useBootStore } from '@/stores/boot'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { getPageStore, PageBlockStoreProvider } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

const { loaded, listeners } = vi.hoisted(() => ({
  loaded: [] as string[],
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}))

vi.mock('@tauri-apps/api/event', () => ({
  emit: async () => {},
  listen: async (name: string, heard: (event: { payload: unknown }) => void) => {
    listeners.set(name, heard)
    return () => listeners.delete(name)
  },
}))
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/components/common/CommandPalette', () => {
  loaded.push('palette')
  return { CommandPalette: () => null }
})
vi.mock('@/components/mobile/SearchSheet', () => {
  loaded.push('sheet')
  return { SearchSheet: () => null }
})
vi.mock('@/components/pages/ViewDispatcher', () => ({
  ViewDispatcher: () => null,
  useHeaderLabel: () => '',
}))
vi.mock('@/hooks/useSyncTrigger', () => ({
  useSyncTrigger: () => ({ syncing: false, syncAll: vi.fn() }),
}))

const SPACE = { id: 'SPACE', name: 'Personal', accent_color: 'accent-emerald' }

const BOOT = { list_spaces: () => [SPACE], list_all_tags_in_space: () => [] }
const emptyPage = async () => ({
  items: [],
  next_cursor: null,
  has_more: false,
  total_count: null,
})

beforeEach(() => {
  // A chunk loads once in this file: only the test about it lets the app go idle.
  vi.stubGlobal('requestIdleCallback', () => 0)
  localStorage.setItem('agaric-onboarding-done', 'true')
  useBootStore.setState({ state: 'ready', error: null })
  // Not the journal, whose tabs name the panel of the view this file leaves out.
  useNavigationStore.setState({ currentView: 'pages' })
  useSpaceStore.setState({ currentSpaceId: SPACE.id, availableSpaces: [SPACE], isReady: true })
  vi.mocked(invoke).mockImplementation(mockInvokeCommands(BOOT, { fallback: emptyPage }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('loads the palette and the search sheet once the app is idle, not at boot', async () => {
  const idle: Array<() => void> = []
  vi.stubGlobal('requestIdleCallback', (run: () => void) => idle.push(run))
  render(<App />)
  await screen.findByRole('combobox', { name: /Switch space/ })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  expect(loaded).toEqual([])

  await act(async () => {
    for (const run of idle) run()
  })
  await waitFor(() => expect(loaded.toSorted()).toEqual(['palette', 'sheet']))
})

it('says which value of a template a new day was made without', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  render(<App />)
  await waitFor(() => expect(listeners.has('template:values-left-out')).toBe(true))
  listeners.get('template:values-left-out')?.({ payload: [{ key: 'reviewer', value: 'Ana' }] })
  expect(vi.mocked(toast.warning).mock.calls.map(([text]) => text)).toContainEqual(
    expect.stringContaining('reviewer: Ana'),
  )
})

it('a meeting made from New meeting shows on the journal day it is linked from', async () => {
  let made = false
  const link = makeBlockRow({ id: 'LINK', page_id: 'DAY', parent_id: 'DAY', content: 'Standup' })
  const meeting = { page_id: 'MEETING', recording_block_id: 'R', link_block_id: 'LINK' }
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands(
      {
        ...BOOT,
        add_meeting: () => {
          made = true
          return { ...meeting, attachments: [], op_refs: [] }
        },
        get_block: () => link,
        load_page_subtree: () => ({
          blocks: made ? [link] : [],
          truncated: false,
          total: made ? 1 : 0,
        }),
      },
      { fallback: emptyPage },
    ),
  )
  render(
    <>
      <PageBlockStoreProvider pageId="DAY">{null}</PageBlockStoreProvider>
      <App />
    </>,
  )
  await screen.findByRole('combobox', { name: /Switch space/ })
  act(() => openNewMeetingDialog())
  fireEvent.click(await screen.findByRole('button', { name: t('meeting.create') }))
  await waitFor(() =>
    expect(
      getPageStore('DAY')
        ?.getState()
        .blocks.map((b) => b.id),
    ).toEqual(['LINK']),
  )
})

it('has no a11y violations', async () => {
  const { container } = render(<App />)
  await screen.findByRole('combobox', { name: /Switch space/ })
  expect(await axe(container)).toHaveNoViolations()
})

it('drops the second press of a double click that the view its first one opened gets', async () => {
  const pressed = vi.fn()
  render(<App />)
  await screen.findByRole('combobox', { name: /Switch space/ })
  const view = screen.getByTestId('view-transition-wrapper')
  view.addEventListener('mousedown', pressed)
  view.addEventListener('click', pressed)

  // Both presses in one view are that view's.
  for (const detail of [1, 2]) {
    fireEvent.mouseDown(view, { detail })
    fireEvent.click(view, { detail })
  }
  expect(pressed).toHaveBeenCalledTimes(4)

  fireEvent.mouseDown(view, { detail: 1 })
  fireEvent.click(view, { detail: 1 })
  act(() => {
    useNavigationStore.setState({ currentView: 'tags' })
  })
  expect(fireEvent.mouseDown(view, { detail: 2 })).toBe(false)
  expect(fireEvent.click(view, { detail: 2 })).toBe(false)
  expect(fireEvent.doubleClick(view, { detail: 2 })).toBe(false)
  expect(pressed).toHaveBeenCalledTimes(6)

  fireEvent.mouseDown(view, { detail: 1 })
  fireEvent.click(view, { detail: 0 })
  expect(pressed).toHaveBeenCalledTimes(8)

  // A first press beside the view, on a menu or in the palette, that leaves the view as it is.
  act(() => {
    useNavigationStore.setState({ currentView: 'graph' })
  })
  fireEvent.mouseDown(document.body, { detail: 1 })
  fireEvent.mouseDown(view, { detail: 2 })
  expect(pressed).toHaveBeenCalledTimes(9)
})

it("drops the second press of a double click on Week's + in the Day it opens", async () => {
  useNavigationStore.setState({ currentView: 'journal' })
  useJournalStore.setState({ mode: 'weekly', currentDate: new Date(2026, 2, 11) })
  const pressed = vi.fn()
  render(<App />)
  await screen.findByRole('combobox', { name: /Switch space/ })
  const view = screen.getByTestId('view-transition-wrapper')
  view.addEventListener('click', pressed)

  fireEvent.click(view, { detail: 1 })
  act(() => useJournalStore.getState().navigateToDate(new Date(2026, 2, 12), 'daily'))
  expect(fireEvent.click(view, { detail: 2 })).toBe(false)
  expect(pressed).toHaveBeenCalledTimes(1)
})
