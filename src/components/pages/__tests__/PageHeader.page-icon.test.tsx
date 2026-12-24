/**
 * The page's icon in its header: *Set icon…*, *Change icon…* and *Remove icon* in the page
 * actions, and the icon before the title, whose click opens the same picker.
 *
 * `invoke` is routed through the tauri mock, so a test reads the stored property.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { answerInvokeFromMock } from '@/__tests__/helpers/invoke'
import { PageHeader } from '@/components/pages/PageHeader'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useEmojiRecents } from '@/hooks/useEmojiRecents'
import { setPageIcon } from '@/hooks/usePageIcons'
import { queryClient } from '@/lib/query-client'
import { blocks, properties, SEED_IDS } from '@/lib/tauri-mock/seed'
import { createPageBlockStore, PageBlockContext } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

// The virtualized grid draws nothing in jsdom.
vi.mock('@/components/EmojiPicker/EmojiPicker', () => ({
  EmojiPicker: ({ onSelect }: { onSelect: (char: string) => void }) => (
    <button type="button" onClick={() => onSelect('🌳')}>
      pick a tree
    </button>
  ),
}))

const PAGE = SEED_IDS.PAGE_QUICK_NOTES

const storedIcon = (): unknown => properties.get(PAGE)?.get('icon')?.['value_text']
const titleField = () => screen.getByRole('textbox', { name: /page title/i })
const iconButton = () => screen.queryByRole('button', { name: 'Change icon' })

async function renderHeader() {
  const pageStore = createPageBlockStore(PAGE)
  const view = render(
    <TooltipProvider>
      <PageBlockContext.Provider value={pageStore}>
        <PageHeader pageId={PAGE} title="Quick Notes" />
      </PageBlockContext.Provider>
    </TooltipProvider>,
  )
  await act(async () => {})
  return view
}

async function choosePageAction(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole('button', { name: /page actions/i }))
  await user.click(await screen.findByRole('menuitem', { name }))
}

beforeEach(async () => {
  vi.clearAllMocks()
  queryClient.setQueryDefaults(['pageIcons'], {})
  await answerInvokeFromMock(vi.mocked(invoke))
  useSpaceStore.setState({
    currentSpaceId: SEED_IDS.SPACE_PERSONAL,
    availableSpaces: [{ id: SEED_IDS.SPACE_PERSONAL, name: 'Personal', accent_color: null }],
    isReady: true,
  })
})

describe('PageHeader page icon', () => {
  it('names the icon’s button on hover, as every icon-only button', async () => {
    await setPageIcon(PAGE, '🌱')
    const user = userEvent.setup()
    await renderHeader()
    await user.hover(await screen.findByRole('button', { name: 'Change icon' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Change icon')
  })

  it('sets the icon from the page actions with one pick, before the title and not in it', async () => {
    const user = userEvent.setup()
    await renderHeader()
    expect(iconButton()).toBeNull()

    await choosePageAction(user, 'Set icon…')
    expect(await screen.findByRole('dialog', { name: 'Page icon' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'pick a tree' }))

    await waitFor(() => expect(iconButton()).toHaveTextContent(/^🌳$/))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('button', { name: /page actions/i })).toHaveFocus()
    // The pickers' "Frequently used" row has it from now on.
    expect(renderHook(() => useEmojiRecents()).result.current.frequent).toEqual(['🌳'])
    expect(iconButton()?.nextElementSibling).toContainElement(titleField())
    expect(titleField()).toHaveTextContent(/^Quick Notes$/)
    expect(storedIcon()).toBe('🌳')
    expect(blocks.get(PAGE)?.['content']).toBe('Quick Notes')
  })

  it('changes the icon by a click on it, and gives the focus back to it', async () => {
    await setPageIcon(PAGE, '🌱')
    const user = userEvent.setup()
    const { container } = await renderHeader()
    await waitFor(() => expect(iconButton()).toHaveTextContent(/^🌱$/))
    expect(await axe(container)).toHaveNoViolations()

    await user.click(iconButton() as HTMLElement)
    expect(await screen.findByRole('dialog', { name: 'Page icon' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'pick a tree' }))

    await waitFor(() => expect(iconButton()).toHaveTextContent(/^🌳$/))
    expect(iconButton()).toHaveFocus()
    expect(storedIcon()).toBe('🌳')
  })

  it('removes the icon from the page actions', async () => {
    await setPageIcon(PAGE, '🌱')
    const user = userEvent.setup()
    await renderHeader()
    await waitFor(() => expect(iconButton()).not.toBeNull())

    await choosePageAction(user, 'Remove icon')

    await waitFor(() => expect(iconButton()).toBeNull())
    await waitFor(() => expect(properties.get(PAGE)?.has('icon')).toBe(false))
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
