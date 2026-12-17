/**
 * Tests for TagsModeBody — error-path coverage (#1270).
 *
 * The tags-mode body debounces `searchBlocks({ blockTypeFilter:
 * 'tag' })`. On a non-cancellation rejection it must surface a
 * once-per-session failure toast (`notify.error`) rather than swallow
 * the failure. These tests cover both the rejection path and the
 * happy-path render.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { TagsModeBody } from '@/components/palette/TagsModeBody'
import { Command, CommandList } from '@/components/ui/command'
import { searchBlocks } from '@/lib/ipc-helpers'
import { notify } from '@/lib/notify'
import { useSpaceStore } from '@/stores/space'

vi.mock('@/lib/ipc-helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc-helpers')>()
  return { ...actual, searchBlocks: vi.fn() }
})

vi.mock('@/lib/notify', () => ({
  notify: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

const mockSearch = vi.mocked(searchBlocks)
const mockNotify = vi.mocked(notify)

// A non-cancellation thrown value — `isCancellation` only matches
// `{ kind: 'cancelled' }`, so a bare Error takes the real-failure path.
const realFailure = new Error('search backend down')

function renderBody(onEscalate: (query: string) => void = vi.fn()) {
  // The search effect only fires once the space store is ready.
  useSpaceStore.setState({ currentSpaceId: 'space-1', isReady: true })
  const t = ((key: string) => key) as never
  // TagsModeBody renders cmdk `CommandGroup`/`CommandItem`/`CommandEmpty`
  // primitives, which sit in the palette's `Command` root and its listbox.
  return render(
    <Command label="Palette">
      <CommandList>
        <TagsModeBody onEscalate={onEscalate} t={t} />
      </CommandList>
    </Command>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('TagsModeBody', () => {
  it('renders matched tags when searchBlocks resolves', async () => {
    mockSearch.mockResolvedValue({
      items: [{ id: 'b1', content: 'urgent' } as never],
    } as never)
    renderBody()
    await waitFor(() => {
      expect(screen.getByTestId('palette-tags-group')).toBeInTheDocument()
    })
    expect(mockSearch).toHaveBeenCalled()
    expect(mockNotify.error).not.toHaveBeenCalled()
  })

  it('has no a11y violations with matched tags', async () => {
    mockSearch.mockResolvedValue({
      items: [{ id: 'b1', content: 'urgent' } as never],
    } as never)
    const { container } = renderBody()
    await screen.findByTestId('palette-tag-b1')
    expect(await axe(container)).toHaveNoViolations()
  })

  // #3288 — a multi-word tag escalates as one `tag:` chip, not `tag:#my`
  // plus the free text `tag`.
  it('quotes a spaced tag name when escalating to search', async () => {
    mockSearch.mockResolvedValue({
      items: [{ id: 'b1', content: 'my tag' } as never],
    } as never)
    const onEscalate = vi.fn()
    renderBody(onEscalate)
    fireEvent.click(await screen.findByTestId('palette-tag-b1'))
    expect(onEscalate).toHaveBeenCalledWith('tag:#"my tag"')
  })

  // #1270 error-path: a rejected (non-cancellation) tag search must
  // surface a failure toast, not be silently swallowed.
  it('surfaces a failure toast when searchBlocks rejects', async () => {
    mockSearch.mockRejectedValue(realFailure)
    renderBody()
    await waitFor(() => {
      expect(mockNotify.error).toHaveBeenCalled()
    })
  })
})
