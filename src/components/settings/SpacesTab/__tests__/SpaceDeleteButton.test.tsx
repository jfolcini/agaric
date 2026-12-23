/**
 * Tests for SpaceDeleteButton + SpaceDeleteBlockedHint.
 *
 * Coverage:
 *  - When emptiness=true and isLastSpace=false: button is enabled, click
 *    opens confirmation, confirm calls deleteBlock, cancel closes dialog.
 *  - When isLastSpace=true: button is disabled (the last-space reason wins).
 *  - When emptiness=false: button disabled with the non-empty reason.
 *  - A disabled button's reason opens from the ⓘ beside it.
 *  - When emptiness=null (probe in flight): button disabled.
 *  - On IPC failure: toast.error fires and dialog stays open.
 *  - The confirmation counts the space's Trash, which the delete strands;
 *    it does not open while the count fails.
 *  - SpaceDeleteBlockedHint renders only when emptiness=false &&
 *    !isLastSpace; otherwise returns null.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  SpaceDeleteBlockedHint,
  SpaceDeleteButton,
} from '@/components/settings/SpacesTab/SpaceDeleteButton'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useIsMobile } from '@/hooks/useIsMobile'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}))

const mockedInvoke = vi.mocked(invoke)
const mockedUseIsMobile = vi.mocked(useIsMobile)

function renderWithProvider(ui: React.ReactNode) {
  return render(<TooltipProvider>{ui}</TooltipProvider>)
}

beforeEach(() => {
  vi.clearAllMocks()
  mockedUseIsMobile.mockReturnValue(false)
  mockedInvoke.mockImplementation(backend())
})

/** `delete_block` succeeds; `count_trash` answers `trashed` for SPACE_1's scope alone. */
function backend(trashed = 0) {
  return async (cmd: string, args?: unknown) => {
    if (cmd === 'delete_block') return { affected_count: 1 }
    if (cmd === 'count_trash') {
      const { scope } = args as { scope: { kind: string; space_id: string } }
      return scope.kind === 'active' && scope.space_id === 'SPACE_1' ? trashed : 0
    }
    return null
  }
}

describe('SpaceDeleteButton', () => {
  it('button is enabled when emptiness=true and not last space', () => {
    renderWithProvider(
      <SpaceDeleteButton
        spaceId="SPACE_1"
        spaceName="Personal"
        isLastSpace={false}
        emptiness
        onRefresh={() => {}}
      />,
    )
    const btn = screen.getByRole('button', { name: t('space.deleteSpaceLabel') })
    expect(btn).not.toBeDisabled()
  })

  it('button is disabled when emptiness=false (non-empty space)', () => {
    renderWithProvider(
      <SpaceDeleteButton
        spaceId="SPACE_1"
        spaceName="Personal"
        isLastSpace={false}
        emptiness={false}
        onRefresh={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: t('space.deleteSpaceLabel') })).toBeDisabled()
  })

  it('button is disabled when isLastSpace=true (regardless of emptiness)', () => {
    renderWithProvider(
      <SpaceDeleteButton
        spaceId="SPACE_1"
        spaceName="Personal"
        isLastSpace
        emptiness
        onRefresh={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: t('space.deleteSpaceLabel') })).toBeDisabled()
  })

  it('button is disabled when emptiness=null (probe in flight or failed)', () => {
    renderWithProvider(
      <SpaceDeleteButton
        spaceId="SPACE_1"
        spaceName="Personal"
        isLastSpace={false}
        emptiness={null}
        onRefresh={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: t('space.deleteSpaceLabel') })).toBeDisabled()
  })

  it.each([
    {
      name: 'a space still being checked',
      isLastSpace: false,
      emptiness: null,
      reason: 'space.deleteSpaceTooltipDisabled',
    },
    {
      name: 'the last space',
      isLastSpace: true,
      emptiness: false,
      reason: 'space.deleteLastTooltipDisabled',
    },
  ])(
    'says why Delete is disabled for $name behind an ⓘ (#6895)',
    async ({ isLastSpace, emptiness, reason }) => {
      const user = userEvent.setup()
      renderWithProvider(
        <SpaceDeleteButton
          spaceId="SPACE_1"
          spaceName="Personal"
          isLastSpace={isLastSpace}
          emptiness={emptiness}
          onRefresh={() => {}}
        />,
      )

      await user.click(screen.getByRole('button', { name: t('space.deleteDisabledInfo') }))

      expect(
        await screen.findByRole('dialog', { name: t('space.deleteDisabledInfo') }),
      ).toHaveTextContent(t(reason))
    },
  )

  it('shows no ⓘ for a non-empty space, whose reason shows under its row', () => {
    renderWithProvider(
      <SpaceDeleteButton
        spaceId="SPACE_1"
        spaceName="Personal"
        isLastSpace={false}
        emptiness={false}
        onRefresh={() => {}}
      />,
    )
    expect(
      screen.queryByRole('button', { name: t('space.deleteDisabledInfo') }),
    ).not.toBeInTheDocument()
  })

  it('shows no ⓘ while Delete is enabled', () => {
    renderWithProvider(
      <SpaceDeleteButton
        spaceId="SPACE_1"
        spaceName="Personal"
        isLastSpace={false}
        emptiness
        onRefresh={() => {}}
      />,
    )
    expect(
      screen.queryByRole('button', { name: t('space.deleteDisabledInfo') }),
    ).not.toBeInTheDocument()
  })

  it('has no a11y violations, enabled or disabled', async () => {
    const props = { spaceId: 'SPACE_1', spaceName: 'Personal', onRefresh: () => {} }
    const { container, rerender } = renderWithProvider(
      <SpaceDeleteButton {...props} isLastSpace={false} emptiness />,
    )
    expect(await axe(container)).toHaveNoViolations()
    rerender(
      <TooltipProvider>
        <SpaceDeleteButton {...props} isLastSpace={false} emptiness={false} />
      </TooltipProvider>,
    )
    expect(await axe(container)).toHaveNoViolations()
  })

  it('confirm deletes, closes before the refresh settles, and refreshes', async () => {
    const user = userEvent.setup()
    const onRefresh = vi.fn(() => new Promise<void>(() => {}))
    renderWithProvider(
      <SpaceDeleteButton
        spaceId="SPACE_1"
        spaceName="Personal"
        isLastSpace={false}
        emptiness
        onRefresh={onRefresh}
      />,
    )

    await user.click(screen.getByRole('button', { name: t('space.deleteSpaceLabel') }))
    expect(
      await screen.findByText(t('space.deleteConfirmTitle', { name: 'Personal' })),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: t('space.deleteSpaceLabel') }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'delete_block',
        expect.objectContaining({ blockId: 'SPACE_1' }),
      )
    })
    await waitFor(() => {
      expect(onRefresh).toHaveBeenCalledTimes(1)
    })
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
  })

  it.each([1, 3])(
    'the confirmation says its Trash holds %i item(s) that can no longer be restored',
    async (trashed) => {
      mockedInvoke.mockImplementation(backend(trashed))
      const user = userEvent.setup()
      renderWithProvider(
        <SpaceDeleteButton
          spaceId="SPACE_1"
          spaceName="Personal"
          isLastSpace={false}
          emptiness
          onRefresh={() => {}}
        />,
      )

      await user.click(screen.getByRole('button', { name: t('space.deleteSpaceLabel') }))

      expect(await screen.findByRole('alertdialog')).toHaveTextContent(
        t('space.deleteConfirmTrashDescription', { count: trashed }),
      )
    },
  )

  it('the confirmation of a space with an empty Trash does not mention it', async () => {
    const user = userEvent.setup()
    renderWithProvider(
      <SpaceDeleteButton
        spaceId="SPACE_1"
        spaceName="Personal"
        isLastSpace={false}
        emptiness
        onRefresh={() => {}}
      />,
    )

    await user.click(screen.getByRole('button', { name: t('space.deleteSpaceLabel') }))

    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent(t('space.deleteConfirmDescription'))
    expect(dialog).not.toHaveTextContent(t('sidebar.trash'))
  })

  it('does not ask to confirm while its Trash cannot be counted', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'count_trash') throw new Error('IPC offline')
      return null
    })
    const user = userEvent.setup()
    renderWithProvider(
      <SpaceDeleteButton
        spaceId="SPACE_1"
        spaceName="Personal"
        isLastSpace={false}
        emptiness
        onRefresh={() => {}}
      />,
    )

    await user.click(screen.getByRole('button', { name: t('space.deleteSpaceLabel') }))

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('space.deleteFailed'))
    })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', expect.anything())
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      'components/settings/SpacesTab/SpaceDeleteButton',
      'trash count failed',
      { spaceId: 'SPACE_1' },
      expect.any(Error),
    )
  })

  it('counts the Trash of the space it is now given', async () => {
    mockedInvoke.mockImplementation(backend(3))
    const user = userEvent.setup()
    const button = (spaceId: string) => (
      <TooltipProvider>
        <SpaceDeleteButton
          spaceId={spaceId}
          spaceName="Personal"
          isLastSpace={false}
          emptiness
          onRefresh={() => {}}
        />
      </TooltipProvider>
    )
    const { rerender } = render(button('SPACE_2'))
    rerender(button('SPACE_1'))

    await user.click(screen.getByRole('button', { name: t('space.deleteSpaceLabel') }))

    expect(await screen.findByRole('alertdialog')).toHaveTextContent(
      t('space.deleteConfirmTrashDescription', { count: 3 }),
    )
  })

  it('a refresh that fails after a successful delete is logged, not reported as a failed delete', async () => {
    const user = userEvent.setup()
    const onRefresh = vi.fn(() => Promise.reject(new Error('refresh failed')))
    renderWithProvider(
      <SpaceDeleteButton
        spaceId="SPACE_1"
        spaceName="Personal"
        isLastSpace={false}
        emptiness
        onRefresh={onRefresh}
      />,
    )

    await user.click(screen.getByRole('button', { name: t('space.deleteSpaceLabel') }))
    await user.click(await screen.findByRole('button', { name: t('space.deleteSpaceLabel') }))

    await waitFor(() => {
      expect(onRefresh).toHaveBeenCalledTimes(1)
    })
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
      'components/settings/SpacesTab/SpaceDeleteButton',
      'refresh after delete failed',
      { spaceId: 'SPACE_1' },
      expect.any(Error),
    )
  })

  it('on a phone the confirmation is a sheet whose Delete is destructive and still deletes', async () => {
    mockedUseIsMobile.mockReturnValue(true)
    const user = userEvent.setup()
    renderWithProvider(
      <SpaceDeleteButton
        spaceId="SPACE_1"
        spaceName="Personal"
        isLastSpace={false}
        emptiness
        onRefresh={() => {}}
      />,
    )

    await user.click(screen.getByRole('button', { name: t('space.deleteSpaceLabel') }))
    await screen.findByText(t('space.deleteConfirmTitle', { name: 'Personal' }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    const confirm = screen.getByRole('button', { name: t('space.deleteSpaceLabel') })
    expect(confirm).toHaveClass('bg-destructive')
    expect(screen.getByRole('button', { name: t('dialog.cancel') })).toHaveFocus()

    await user.click(confirm)
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'delete_block',
        expect.objectContaining({ blockId: 'SPACE_1' }),
      )
    })
  })

  it('cancel closes the confirmation without calling deleteBlock', async () => {
    const user = userEvent.setup()
    renderWithProvider(
      <SpaceDeleteButton
        spaceId="SPACE_1"
        spaceName="Personal"
        isLastSpace={false}
        emptiness
        onRefresh={() => {}}
      />,
    )

    await user.click(screen.getByRole('button', { name: t('space.deleteSpaceLabel') }))
    await screen.findByText(t('space.deleteConfirmTitle', { name: 'Personal' }))

    await user.click(screen.getByRole('button', { name: t('dialog.cancel') }))

    await waitFor(() => {
      expect(
        screen.queryByText(t('space.deleteConfirmTitle', { name: 'Personal' })),
      ).not.toBeInTheDocument()
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('delete_block', expect.anything())
  })

  it('surfaces toast.error on deleteBlock IPC failure', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'delete_block') throw new Error('IPC offline')
      return 0
    })
    const user = userEvent.setup()
    renderWithProvider(
      <SpaceDeleteButton
        spaceId="SPACE_1"
        spaceName="Personal"
        isLastSpace={false}
        emptiness
        onRefresh={() => {}}
      />,
    )

    await user.click(screen.getByRole('button', { name: t('space.deleteSpaceLabel') }))
    await screen.findByText(t('space.deleteConfirmTitle', { name: 'Personal' }))
    await user.click(screen.getByRole('button', { name: t('space.deleteSpaceLabel') }))

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('space.deleteFailed'))
    })

    // Contract: on IPC failure the confirmation dialog STAYS OPEN so the user
    // can retry without reopening the flow (recoverable failure).
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(
      screen.getByText(t('space.deleteConfirmTitle', { name: 'Personal' })),
    ).toBeInTheDocument()
  })

  it('does not dispatch deleteBlock twice on a fast double-click of confirm', async () => {
    // A slow (never-resolving until we allow it) IPC keeps the handler in its
    // pending window so a second click must be ignored by the isPending guard.
    let resolveDelete: (() => void) | undefined
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'delete_block') {
        await new Promise<void>((res) => {
          resolveDelete = res
        })
        return { affected_count: 1 }
      }
      return null
    })
    const user = userEvent.setup()
    renderWithProvider(
      <SpaceDeleteButton
        spaceId="SPACE_1"
        spaceName="Personal"
        isLastSpace={false}
        emptiness
        onRefresh={() => {}}
      />,
    )

    await user.click(screen.getByRole('button', { name: t('space.deleteSpaceLabel') }))
    await screen.findByText(t('space.deleteConfirmTitle', { name: 'Personal' }))

    const confirm = screen.getByRole('button', { name: t('space.deleteSpaceLabel') })
    await user.click(confirm)
    // Second click while the first IPC is still in flight — must be a no-op.
    await user.click(confirm)

    resolveDelete?.()

    await waitFor(() => {
      const deleteCalls = mockedInvoke.mock.calls.filter((c) => c[0] === 'delete_block')
      expect(deleteCalls).toHaveLength(1)
    })
  })
})

describe('SpaceDeleteBlockedHint', () => {
  it('renders the inline hint when emptiness=false and not last space', () => {
    render(<SpaceDeleteBlockedHint emptiness={false} isLastSpace={false} />)
    expect(screen.getByTestId('space-delete-blocked-hint')).toHaveTextContent(
      t('space.deleteSpaceInlineHint'),
    )
  })

  it('returns null when emptiness=true (delete enabled)', () => {
    const { container } = render(<SpaceDeleteBlockedHint emptiness isLastSpace={false} />)
    expect(container.querySelector('[data-testid="space-delete-blocked-hint"]')).toBeNull()
  })

  it('returns null when isLastSpace=true (already covered by the ⓘ)', () => {
    const { container } = render(<SpaceDeleteBlockedHint emptiness={false} isLastSpace />)
    expect(container.querySelector('[data-testid="space-delete-blocked-hint"]')).toBeNull()
  })

  it('returns null while emptiness probe is still loading (null)', () => {
    const { container } = render(<SpaceDeleteBlockedHint emptiness={null} isLastSpace={false} />)
    expect(container.querySelector('[data-testid="space-delete-blocked-hint"]')).toBeNull()
  })
})
