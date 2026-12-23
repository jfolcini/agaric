/** Tests for PageBookmarkButton: it toggles the `bookmark` page property through `useStarredPages`. */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { bookmarkInvokeHandlers } from '@/__tests__/helpers/bookmarks'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { PageBookmarkButton } from '@/components/pages/PageBookmarkButton'
import { useSpaceStore } from '@/stores/space'

beforeEach(() => {
  vi.clearAllMocks()
  // No active space: the bookmark list is not read, so only the test that
  // toggles a bookmark stubs its IPC.
  useSpaceStore.setState({ currentSpaceId: null })
})

describe('PageBookmarkButton', () => {
  it('clicking the star toggles it on then off via useStarredPages', async () => {
    const user = userEvent.setup()
    const held = new Map<string, number>()
    vi.mocked(invoke).mockImplementation(mockInvokeCommands(bookmarkInvokeHandlers(held)))
    useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })

    render(<PageBookmarkButton pageId="PAGE_1" />)

    // Initially unstarred — aria-pressed="false" and label says "Star".
    const star = screen.getByRole('button', { name: /bookmark this page/i })
    expect(star).toHaveAttribute('aria-pressed', 'false')

    await user.click(star)

    // After toggling, aria-pressed flips to "true" and the label updates.
    await waitFor(() => {
      const next = screen.getByRole('button', { name: /remove this page from bookmarks/i })
      expect(next).toHaveAttribute('aria-pressed', 'true')
    })

    // The page now carries the bookmark property.
    await waitFor(() => expect([...held]).toEqual([['PAGE_1', 1]]))

    // Toggle back — the property is removed.
    await user.click(screen.getByRole('button', { name: /remove this page from bookmarks/i }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /bookmark this page/i })).toHaveAttribute(
        'aria-pressed',
        'false',
      )
    })
    await waitFor(() => expect(held.size).toBe(0))
  })

  it('a11y: no axe violations', async () => {
    const { container } = render(<PageBookmarkButton pageId="PAGE_1" />)

    await waitFor(
      async () => {
        expect(await axe(container)).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })
})
