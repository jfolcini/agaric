/**
 * Tests for SpaceNameEditor.
 *
 * Coverage:
 *  - Renders the input with the canonical name pre-filled.
 *  - Blur commits the trimmed value via `editBlock`.
 *  - Enter commits once and keeps the focus, which a touch screen drops with its keyboard.
 *  - Escape discards a typed name: no IPC, the canonical name back, still focused.
 *  - Empty trim is a no-op (no IPC).
 *  - Unchanged trim is a no-op (no IPC).
 *  - IPC failure → toast.error + revert to canonical name.
 *  - Re-syncs on prop change (upstream rename) when NOT focused.
 *  - Guarded re-sync: a prop change while the input is focused
 *    does NOT clobber the in-flight draft; the re-sync resumes once the
 *    field is no longer focused.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { SpaceNameEditor } from '@/components/settings/SpacesTab/SpaceNameEditor'
import { t } from '@/lib/i18n'
import { detectTouch } from '@/lib/touch'

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/touch', async (original) => ({
  ...(await original<typeof import('@/lib/touch')>()),
  detectTouch: vi.fn(() => false),
}))

const mockedInvoke = vi.mocked(invoke)

beforeEach(() => {
  vi.clearAllMocks()
  mockedInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'edit_block') return null
    return null
  })
})

describe('SpaceNameEditor', () => {
  it('renders the input pre-filled with the canonical name', () => {
    render(<SpaceNameEditor spaceId="SPACE_1" spaceName="Personal" onRefresh={() => {}} />)
    expect(screen.getByDisplayValue('Personal')).toBeInTheDocument()
  })

  it('blur commits the trimmed value via editBlock and refreshes', async () => {
    const user = userEvent.setup()
    const onRefresh = vi.fn()
    render(<SpaceNameEditor spaceId="SPACE_1" spaceName="Personal" onRefresh={onRefresh} />)

    const input = screen.getByDisplayValue('Personal')
    await user.clear(input)
    await user.type(input, '  Home  ')
    input.blur()

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'SPACE_1',
        toText: 'Home',
        baseText: null,
      })
    })
    await waitFor(() => {
      expect(onRefresh).toHaveBeenCalledTimes(1)
    })
  })

  it.each([false, true])('Enter commits once and stays, unless on touch (%s)', async (touch) => {
    vi.mocked(detectTouch).mockReturnValue(touch)
    const user = userEvent.setup()
    render(<SpaceNameEditor spaceId="SPACE_1" spaceName="Personal" onRefresh={() => {}} />)

    const input = screen.getByDisplayValue('Personal')
    await user.clear(input)
    await user.type(input, 'Home{Enter}')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'edit_block',
        expect.objectContaining({ blockId: 'SPACE_1', toText: 'Home' }),
      )
    })
    expect(document.activeElement).toBe(touch ? document.body : input)
    input.blur()
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'edit_block')).toHaveLength(1)
  })

  it('Escape discards a typed name, and the next edit still commits', async () => {
    const user = userEvent.setup()
    const onRefresh = vi.fn()
    render(<SpaceNameEditor spaceId="SPACE_1" spaceName="Personal" onRefresh={onRefresh} />)

    const input = screen.getByDisplayValue('Personal') as HTMLInputElement
    await user.clear(input)
    await user.type(input, 'Home{Escape}')

    await waitFor(() => {
      expect(input.value).toBe('Personal')
    })
    expect(input).toHaveFocus()
    expect(mockedInvoke).not.toHaveBeenCalledWith('edit_block', expect.anything())
    expect(onRefresh).not.toHaveBeenCalled()

    await user.clear(input)
    await user.type(input, 'Office{Enter}')
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'edit_block',
        expect.objectContaining({ blockId: 'SPACE_1', toText: 'Office' }),
      )
    })
  })

  it('consumes Enter and Escape, which the shortcuts behind the field then skip', () => {
    render(<SpaceNameEditor spaceId="SPACE_1" spaceName="Personal" onRefresh={() => {}} />)
    const input = screen.getByDisplayValue('Personal')

    // `fireEvent` answers false for an event whose default was prevented.
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false)
    expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(false)
    expect(fireEvent.keyDown(input, { key: 'a' })).toBe(true)
  })

  it('empty trim is a no-op (no IPC)', async () => {
    const user = userEvent.setup()
    render(<SpaceNameEditor spaceId="SPACE_1" spaceName="Personal" onRefresh={() => {}} />)

    const input = screen.getByDisplayValue('Personal') as HTMLInputElement
    await user.clear(input)
    await user.type(input, '   ')
    input.blur()

    await new Promise((r) => setTimeout(r, 0))
    expect(mockedInvoke).not.toHaveBeenCalledWith('edit_block', expect.anything())
    // Reverts to canonical name on empty submit.
    await waitFor(() => {
      expect(input.value).toBe('Personal')
    })
  })

  it('unchanged trim is a no-op', async () => {
    const user = userEvent.setup()
    render(<SpaceNameEditor spaceId="SPACE_1" spaceName="Personal" onRefresh={() => {}} />)

    const input = screen.getByDisplayValue('Personal') as HTMLInputElement
    // Type then erase to exactly the original; blur.
    await user.click(input)
    input.blur()

    await new Promise((r) => setTimeout(r, 0))
    expect(mockedInvoke).not.toHaveBeenCalledWith('edit_block', expect.anything())
  })

  it('keeps what is typed on while a save that fails is out', async () => {
    let fail = (_: Error) => {}
    const save = new Promise((_, reject) => {
      fail = reject
    })
    mockedInvoke.mockImplementation(async (cmd: string) => (cmd === 'edit_block' ? save : null))
    const user = userEvent.setup()
    render(<SpaceNameEditor spaceId="SPACE_1" spaceName="Personal" onRefresh={() => {}} />)
    const input = screen.getByDisplayValue('Personal')
    await user.type(input, ' 2{Enter}3')
    await act(async () => fail(new Error('IPC offline')))
    expect(toast.error).toHaveBeenCalled()
    expect(input).toHaveValue('Personal 23')
  })

  it('surfaces toast.error with a Retry of the typed name, and reverts, on IPC failure', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'edit_block') throw new Error('IPC offline')
      return null
    })
    const user = userEvent.setup()
    render(<SpaceNameEditor spaceId="SPACE_1" spaceName="Personal" onRefresh={() => {}} />)

    const input = screen.getByDisplayValue('Personal') as HTMLInputElement
    await user.clear(input)
    await user.type(input, 'Home{Enter}')

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
        t('space.renameFailed'),
        expect.objectContaining({ action: expect.objectContaining({ label: 'Retry' }) }),
      )
    })
    // Revert to canonical name.
    await waitFor(() => {
      expect(input.value).toBe('Personal')
    })

    const action = vi.mocked(toast.error).mock.lastCall?.[1]?.action as unknown as {
      onClick: () => void
    }
    act(() => action.onClick())
    await waitFor(() => {
      const names = mockedInvoke.mock.calls
        .filter(([cmd]) => cmd === 'edit_block')
        .map(([, args]) => (args as { toText: string }).toText)
      expect(names).toEqual(['Home', 'Home'])
    })
  })

  it('offers no Retry of a name the backend refused', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'edit_block') {
        throw Object.assign(new Error('taken'), { kind: 'validation', code: 'DuplicatePageTitle' })
      }
      return null
    })
    const user = userEvent.setup()
    render(<SpaceNameEditor spaceId="SPACE_1" spaceName="Personal" onRefresh={() => {}} />)
    const input = screen.getByDisplayValue('Personal')
    await user.clear(input)
    await user.type(input, 'Work{Enter}')
    await waitFor(() => {
      expect(vi.mocked(toast.error).mock.calls).toEqual([[t('space.renameFailed')]])
    })
  })

  it('re-syncs the input value when the canonical name prop changes (not focused)', () => {
    const { rerender } = render(
      <SpaceNameEditor spaceId="SPACE_1" spaceName="Personal" onRefresh={() => {}} />,
    )
    expect(screen.getByDisplayValue('Personal')).toBeInTheDocument()

    rerender(<SpaceNameEditor spaceId="SPACE_1" spaceName="Work" onRefresh={() => {}} />)
    expect(screen.getByDisplayValue('Work')).toBeInTheDocument()
  })

  it('does not clobber an in-flight draft when the prop changes while focused (#1674)', async () => {
    const user = userEvent.setup()
    const { rerender } = render(
      <SpaceNameEditor spaceId="SPACE_1" spaceName="Personal" onRefresh={() => {}} />,
    )

    const input = screen.getByDisplayValue('Personal') as HTMLInputElement
    // Begin an in-flight edit: focus + type without committing.
    await user.click(input)
    await user.clear(input)
    await user.type(input, 'My in-flight name')
    expect(input.value).toBe('My in-flight name')

    // A parent refresh lands mid-type with new server truth. The
    // guarded re-sync must skip while focused so the draft survives.
    rerender(<SpaceNameEditor spaceId="SPACE_1" spaceName="Work" onRefresh={() => {}} />)
    expect(input.value).toBe('My in-flight name')

    // Once the field loses focus, the re-sync resumes on the next prop
    // change and picks up the canonical value.
    input.blur()
    rerender(
      <SpaceNameEditor spaceId="SPACE_1" spaceName="Renamed Elsewhere" onRefresh={() => {}} />,
    )
    await waitFor(() => {
      expect(input.value).toBe('Renamed Elsewhere')
    })
  })
})
