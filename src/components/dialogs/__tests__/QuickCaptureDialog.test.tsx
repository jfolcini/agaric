/**
 * Tests for QuickCaptureDialog.
 *
 *  - Renders Title + textarea + Capture / Cancel buttons.
 *  - Submitting via Capture button calls `quick_capture_block` and closes.
 *  - A capture reloads the open journal page and bumps the graph / calendar
 *    signals; a failed one reloads nothing.
 *  - Submitting via Cmd / Ctrl + Enter mirrors button submit.
 *  - Cancel button closes without invoking the IPC.
 *  - Empty / whitespace-only submissions are blocked (button disabled).
 *  - IPC rejection path: shows error toast, keeps dialog open, re-enables
 * Inputs (IPC error-path coverage).
 *  - Escape, the × and a press outside keep the text for the next open, and so
 *    does a restart; a capture and Cancel clear it, and Cancel's toast undoes that.
 *  - axe(container) accessibility audit.
 */

import { type InvokeArgs, invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { useState } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import { playExitAnimations } from '@/__tests__/helpers/exit-animation'
import { type CommandReturns, deferred, stubInvoke } from '@/__tests__/helpers/invoke'
import { QuickCaptureDialog } from '@/components/dialogs/QuickCaptureDialog'
import { useCalendarPageDatesEpoch } from '@/hooks/useCalendarPageDates'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import {
  _resetGraphStructureEventsForTest,
  DEBOUNCE_MS as GRAPH_DEBOUNCE_MS,
  getGraphStructureKey,
} from '@/lib/graph-structure-events'
import { t } from '@/lib/i18n'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { useNavigationStore } from '@/stores/navigation'
import { getPageStore, PageBlockStoreProvider } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

// The dialog swaps to a bottom Sheet via `useDialogOrSheet`
// when `useIsMobile()` is true. Mock the hook so each test can pin the
// viewport-state boolean.
vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}))

vi.mock('@/hooks/useKeyboardHints', () => ({
  useKeyboardHints: vi.fn(() => true),
}))

const mockedInvoke = vi.mocked(invoke)
const mockedUseKeyboardHints = vi.mocked(useKeyboardHints)
const mockedToastSuccess = vi.mocked(toast.success)
const mockedToastError = vi.mocked(toast.error)
const mockedUseIsMobile = vi.mocked(useIsMobile)

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  _resetGraphStructureEventsForTest()
  // Default to the desktop path so existing test bodies keep their semantics.
  mockedUseIsMobile.mockReturnValue(false)
  mockedUseKeyboardHints.mockReturnValue(true)
  // QuickCaptureDialog reads `currentSpaceId` from
  // `useSpaceStore` and passes it through `quickCaptureBlock`. Seed
  // a fixed space so the IPC arg shape is deterministic.
  useSpaceStore.setState({
    currentSpaceId: SEED_IDS.SPACE_PERSONAL,
    availableSpaces: [{ id: SEED_IDS.SPACE_PERSONAL, name: 'Personal', accent_color: null }],
    isReady: true,
  })
  // A capture reloads the views it touched, so route IPC through the in-memory
  // backend; a test that needs a failure overrides it.
  seedBlocks()
  mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('QuickCaptureDialog', () => {
  it('renders the dialog with title, textarea, and Capture/Cancel buttons', () => {
    render(<QuickCaptureDialog open onOpenChange={() => {}} />)

    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByText(t('quickCapture.dialogTitle'))).toBeInTheDocument()
    expect(screen.getByPlaceholderText(t('quickCapture.placeholder'))).toBeInTheDocument()
    expect(screen.getByTestId('quick-capture-save')).toBeInTheDocument()
    expect(screen.getByTestId('quick-capture-cancel')).toBeInTheDocument()
  })

  it('Capture button is disabled while the textarea is empty', () => {
    render(<QuickCaptureDialog open onOpenChange={() => {}} />)
    expect(screen.getByTestId('quick-capture-save')).toBeDisabled()
  })

  it('lets go of the keys as soon as it closes, while it is still leaving', async () => {
    playExitAnimations()
    const { rerender } = render(<QuickCaptureDialog open onOpenChange={() => {}} />)
    const textarea = screen.getByTestId('quick-capture-textarea')
    await waitFor(() => expect(textarea).toHaveFocus())
    rerender(<QuickCaptureDialog open={false} onOpenChange={() => {}} />)
    await waitFor(() => expect(textarea).not.toHaveFocus())
    expect(textarea).toBeInTheDocument()
  })

  it('typing into the textarea enables the Capture button', async () => {
    const user = userEvent.setup()
    render(<QuickCaptureDialog open onOpenChange={() => {}} />)

    const textarea = screen.getByTestId('quick-capture-textarea')
    await user.type(textarea, 'hello')

    expect(screen.getByTestId('quick-capture-save')).toBeEnabled()
  })

  it('clicking Capture invokes quick_capture_block, with the note as indented, and closes the dialog', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()

    render(<QuickCaptureDialog open onOpenChange={onOpenChange} />)

    const textarea = screen.getByTestId('quick-capture-textarea')
    await user.type(textarea, '  captured  ')
    await user.click(screen.getByTestId('quick-capture-save'))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('quick_capture_block', {
        content: '  captured',
        spaceId: SEED_IDS.SPACE_PERSONAL,
      })
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(mockedToastSuccess).toHaveBeenCalledWith(
      t('quickCapture.successToast'),
      // The same `id` for each capture, so that one message stands for them.
      expect.objectContaining({
        id: 'quick-capture',
        action: expect.objectContaining({ label: t('action.undo') }),
      }),
    )
    // A captured `[[Page]]` is a new graph edge; the open Graph must refetch.
    await waitFor(() => {
      expect(getGraphStructureKey()).toBe(1)
    })
  })

  it('Open on the toast goes to the first line written, past the pages the text made', async () => {
    const user = userEvent.setup()
    render(<QuickCaptureDialog open onOpenChange={vi.fn()} />)
    await user.type(screen.getByTestId('quick-capture-textarea'), 'see [[[[A New Page]] today')
    await user.click(screen.getByTestId('quick-capture-save'))
    await waitFor(() => expect(mockedToastSuccess).toHaveBeenCalled())
    const options = mockedToastSuccess.mock.lastCall?.[1] as
      | { cancel: { label: string; onClick: () => void } }
      | undefined
    expect(options?.cancel.label).toBe(t('refPeek.open'))
    act(() => options?.cancel.onClick())
    const { currentView, selectedBlockId } = useNavigationStore.getState()
    expect(currentView).toBe('journal')
    const line = (await mockedInvoke('get_block', { blockId: selectedBlockId })) as {
      content: string
    }
    expect(line.content).toMatch(/^see /)
  })

  it('Open on the toast goes back to the space the text went to', async () => {
    const user = userEvent.setup()
    render(<QuickCaptureDialog open onOpenChange={vi.fn()} />)
    await user.type(screen.getByTestId('quick-capture-textarea'), 'milk')
    await user.click(screen.getByTestId('quick-capture-save'))
    await waitFor(() => expect(mockedToastSuccess).toHaveBeenCalled())
    const options = mockedToastSuccess.mock.lastCall?.[1] as unknown as {
      cancel: { onClick: () => void }
    }
    act(() => useSpaceStore.getState().setCurrentSpace(SEED_IDS.SPACE_WORK))
    act(() => options.cancel.onClick())
    expect(useSpaceStore.getState().currentSpaceId).toBe(SEED_IDS.SPACE_PERSONAL)
  })

  it('Cmd/Ctrl + Enter submits the same as the Capture button', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()

    render(<QuickCaptureDialog open onOpenChange={onOpenChange} />)
    const textarea = screen.getByTestId('quick-capture-textarea')
    await user.type(textarea, 'hotkey-submit')
    await user.keyboard('{Control>}{Enter}{/Control}')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('quick_capture_block', {
        content: 'hotkey-submit',
        spaceId: SEED_IDS.SPACE_PERSONAL,
      })
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  describe('Task', () => {
    const task = () => screen.getByRole('button', { name: 'Task' })
    const field = () => screen.getByTestId<HTMLTextAreaElement>('quick-capture-textarea')

    it('makes the note a task, and the caret goes on where it was', async () => {
      const user = userEvent.setup()
      const { container } = render(<QuickCaptureDialog open onOpenChange={() => {}} />)
      await user.type(field(), 'buy mlk')
      field().setSelectionRange(5, 5)
      expect(task()).toHaveAttribute('aria-pressed', 'false')

      await user.click(task())
      expect(task()).toHaveAttribute('aria-pressed', 'true')
      expect(field()).toHaveFocus()
      await user.keyboard('i')
      expect(field()).toHaveValue('- [ ] buy milk')
      expect(await axe(container)).toHaveNoViolations()

      // Nothing is saved by the button.
      expect(mockedInvoke).not.toHaveBeenCalledWith('quick_capture_block', expect.anything())
    })

    it('puts a caret from the indent after the new box, not in it', () => {
      render(<QuickCaptureDialog open onOpenChange={() => {}} />)
      fireEvent.change(field(), { target: { value: '  milk' } })
      field().setSelectionRange(0, 0)
      fireEvent.select(field())

      fireEvent.click(task())

      expect(field()).toHaveValue('  - [ ] milk')
      expect((field() as HTMLTextAreaElement).selectionStart).toBe('  - [ ] '.length)
    })

    it.each([
      ['first\nsecond', 8, 'first\n- [ ] second'],
      ['first\nsecond', 5, '- [ ] first\nsecond'],
      ['- first\n- [ ] second', 16, '- first\n- second'],
      ['- [ ] first\n  - second', 20, '- [ ] first\n  - [ ] second'],
      ['- [ ] first\n[x] second', 3, 'first\n[x] second'],
      ['- [ ] first\n[x] second', 22, '- [ ] first\nsecond'],
      ['', 0, '- [ ] '],
      ['\nsecond', 0, '- [ ] \nsecond'],
      ['call [ ] back', 4, '- [ ] call [ ] back'],
    ])('on %j with the caret at %i writes %j', (text, caret, expected) => {
      render(<QuickCaptureDialog open onOpenChange={() => {}} />)
      fireEvent.change(field(), { target: { value: text } })
      field().setSelectionRange(caret, caret)
      fireEvent.select(field())

      fireEvent.click(task())

      expect(field()).toHaveValue(expected)
      expect(task()).toHaveAttribute('aria-pressed', String(expected.length > text.length))
    })
  })

  it('Cancel closes the dialog without invoking IPC', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()

    render(<QuickCaptureDialog open onOpenChange={onOpenChange} />)
    await user.type(screen.getByTestId('quick-capture-textarea'), 'never sent')
    await user.click(screen.getByTestId('quick-capture-cancel'))

    expect(mockedInvoke).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  // Every component that calls IPC must have a mockRejectedValue test.
  it('shows an error toast and stays open when quick_capture_block fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const onOpenChange = vi.fn()
    stubInvoke(mockedInvoke, {
      quick_capture_block: () => Promise.reject(new Error('disk full')),
    })

    render(<QuickCaptureDialog open onOpenChange={onOpenChange} />)
    await user.type(screen.getByTestId('quick-capture-textarea'), 'will fail')
    await user.click(screen.getByTestId('quick-capture-save'))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('quickCapture.failureToast'))
    })
    // Dialog should stay open (not call onOpenChange(false)) so the user
    // can retry without retyping their captured note.
    const closeCalls = onOpenChange.mock.calls.filter((c) => c[0] === false)
    expect(closeCalls.length).toBe(0)
    // Past the counter's debounce, so a bump would have landed by now.
    await vi.advanceTimersByTimeAsync(GRAPH_DEBOUNCE_MS + 1)
    expect(getGraphStructureKey()).toBe(0)
  })

  // Item #2281 — the Capture button must render the app-wide in-flight
  // <Spinner/> (not just go disabled) while the quick-capture IPC is pending.
  it('shows an in-flight Spinner in the Capture button while the capture is pending', async () => {
    const user = userEvent.setup()
    const capture = deferred<CommandReturns['quick_capture_block']>()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) =>
      cmd === 'quick_capture_block' ? capture.promise : dispatch(cmd, args),
    )

    render(<QuickCaptureDialog open onOpenChange={() => {}} />)
    await user.type(screen.getByTestId('quick-capture-textarea'), 'pending capture')
    await user.click(screen.getByTestId('quick-capture-save'))

    const saveBtn = screen.getByTestId('quick-capture-save')
    await waitFor(() => {
      expect(saveBtn.querySelector('[data-slot="spinner"]')).not.toBeNull()
    })

    // Settle the pending promise so the component finishes cleanly.
    capture.resolve({
      page: makeBlockRow({ id: 'PARENT', block_type: 'page' }),
      blocks: [],
      warnings: [],
      op_refs: [],
    })
  })

  it('offers a page and a tag the note made in the pickers, and says what it kept as text', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      const answer = dispatch(cmd, args)
      return cmd === 'quick_capture_block'
        ? { ...(answer as object), warnings: ['`due:: someday` is no date'] }
        : answer
    })
    render(<QuickCaptureDialog open onOpenChange={() => {}} />)
    const field = screen.getByTestId('quick-capture-textarea')
    await user.click(field)
    await user.paste('Ask #workshop about [[A new plan]]')
    await user.click(screen.getByTestId('quick-capture-save'))

    await waitFor(() =>
      expect(vi.mocked(toast.warning)).toHaveBeenCalledWith(
        t('quickCapture.keptAsText'),
        expect.objectContaining({ description: '`due:: someday` is no date' }),
      ),
    )
    const names = [...useResolveStore.getState().cache.values()].map(({ title }) => title)
    expect(names).toEqual(expect.arrayContaining(['workshop', 'A new plan']))
  })

  it.each([
    [
      'a web page’s, as Markdown',
      '<p>See <a href="https://a.example">b</a></p>',
      '[b](https://a.example)',
    ],
    ['a copy of ours, by itself', '<p data-agaric-blocks="YQ=="><b>b</b></p>', null],
  ])('pastes %s', async (_, html, typed) => {
    const insert = vi.fn(() => true)
    Object.assign(document, { execCommand: insert })
    render(<QuickCaptureDialog open onOpenChange={() => {}} />)
    const data = new DataTransfer()
    data.setData('text/html', html)
    data.setData('text/plain', 'See b')

    const taken = !fireEvent.paste(screen.getByTestId('quick-capture-textarea'), {
      clipboardData: data,
    })

    expect(taken).toBe(typed !== null)
    if (typed === null) return
    await waitFor(() =>
      expect(insert).toHaveBeenCalledExactlyOnceWith('insertText', false, `See ${typed}`),
    )
  })

  describe('after the capture settles (#5291)', () => {
    const CAPTURED = 'call Bob about the lease'

    async function renderOverLoadedDailyPage() {
      render(
        <>
          <PageBlockStoreProvider pageId={SEED_IDS.PAGE_DAILY}>{null}</PageBlockStoreProvider>
          <QuickCaptureDialog open onOpenChange={() => {}} />
        </>,
      )
      const store = getPageStore(SEED_IDS.PAGE_DAILY)
      if (!store) throw new Error('the daily page store did not register')
      await act(() => store.getState().load())
      return () => store.getState().blocks.map((b) => b.content)
    }

    async function capture(text: string) {
      const user = userEvent.setup()
      await user.type(screen.getByTestId('quick-capture-textarea'), text)
      await user.click(screen.getByTestId('quick-capture-save'))
    }

    it('reloads the open page and bumps the graph and journal-date signals', async () => {
      const dailyContents = await renderOverLoadedDailyPage()
      expect(dailyContents()).not.toContain(CAPTURED)
      const graphKeyBefore = getGraphStructureKey()
      const epoch = renderHook(() => useCalendarPageDatesEpoch())
      const epochBefore = epoch.result.current

      await capture(CAPTURED)

      await waitFor(() => expect(dailyContents()).toContain(CAPTURED))
      await waitFor(() => expect(epoch.result.current).toBe(epochBefore + 1))
      await waitFor(() => expect(getGraphStructureKey()).toBe(graphKeyBefore + 1))
    })

    it('reloads nothing when the capture fails', async () => {
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
        if (cmd === 'quick_capture_block') throw new Error('disk full')
        return dispatch(cmd, args)
      })
      const dailyContents = await renderOverLoadedDailyPage()
      // Lands in the backend behind the store's back, so only a reload shows it.
      dispatch('create_block', {
        blockType: 'content',
        content: 'written elsewhere',
        parentId: SEED_IDS.PAGE_DAILY,
        scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      })
      const epoch = renderHook(() => useCalendarPageDatesEpoch())
      const epochBefore = epoch.result.current

      await capture(CAPTURED)

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith(t('quickCapture.failureToast'))
      })
      await waitFor(() => expect(screen.getByTestId('quick-capture-save')).toBeEnabled())
      expect(dailyContents()).not.toContain('written elsewhere')
      expect(epoch.result.current).toBe(epochBefore)
    })
  })

  it('whitespace-only content keeps the Capture button disabled', async () => {
    const user = userEvent.setup()
    render(<QuickCaptureDialog open onOpenChange={() => {}} />)

    await user.type(screen.getByTestId('quick-capture-textarea'), '    \n   ')
    expect(screen.getByTestId('quick-capture-save')).toBeDisabled()
  })

  it('passes axe accessibility audit', async () => {
    const { container } = render(<QuickCaptureDialog open onOpenChange={() => {}} />)
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // The dialog must have exactly one accessible label source —
  // Radix derives it from <DialogTitle>, so the explicit aria-label on
  // DialogContent was redundant. The textarea must carry its own label
  // (not the dialog title) so screen readers don't mislabel the input.
  it('does not duplicate the dialog title as an aria-label on DialogContent', () => {
    render(<QuickCaptureDialog open onOpenChange={() => {}} />)

    const dialog = screen.getByRole('dialog')
    // Radix wires the dialog's accessible name via aria-labelledby pointing
    // at <DialogTitle>; a redundant aria-label would override that and
    // mask future title changes.
    expect(dialog).not.toHaveAttribute('aria-label', t('quickCapture.dialogTitle'))
  })

  it('labels the textarea with its own distinct aria-label (not the dialog title)', () => {
    render(<QuickCaptureDialog open onOpenChange={() => {}} />)

    const textarea = screen.getByTestId('quick-capture-textarea')
    expect(textarea).toHaveAttribute('aria-label', t('quickCapture.captureInputLabel'))
    expect(textarea.getAttribute('aria-label')).not.toBe(t('quickCapture.dialogTitle'))
  })

  // The dialog mounts under both the desktop Dialog path and
  // the mobile Sheet path. Assert on body content (the capture textarea)
  // being visible rather than the Dialog / Sheet DOM specifics so the
  // test stays decoupled from the underlying primitive.
  describe('mobile / desktop responsive surfaces', () => {
    it('renders the capture textarea on the mobile Sheet path', () => {
      mockedUseIsMobile.mockReturnValue(true)
      render(<QuickCaptureDialog open onOpenChange={() => {}} />)

      expect(screen.getByTestId('quick-capture-textarea')).toBeInTheDocument()
      expect(screen.getByPlaceholderText(t('quickCapture.placeholder'))).toBeInTheDocument()
    })

    it('renders the capture textarea on the desktop Dialog path', () => {
      mockedUseIsMobile.mockReturnValue(false)
      render(<QuickCaptureDialog open onOpenChange={() => {}} />)

      expect(screen.getByTestId('quick-capture-textarea')).toBeInTheDocument()
      expect(screen.getByPlaceholderText(t('quickCapture.placeholder'))).toBeInTheDocument()
    })

    /** The line under the title, as it reads. */
    const description = () =>
      screen
        .getByTestId('quick-capture-dialog')
        .querySelector('[data-slot$="-description"]')
        ?.textContent?.trim()

    it('says where the line goes, and the key that saves', () => {
      render(<QuickCaptureDialog open onOpenChange={() => {}} />)
      expect(description()).toBe("Lands in today's journal. Ctrl+Enter saves.")
      expect(screen.getByText('Ctrl+Enter').tagName).toBe('KBD')
    })

    it('names the space once there are two', () => {
      useSpaceStore.setState({
        availableSpaces: [
          { id: 'SPACE_WORK', name: 'Work', accent_color: null },
          { id: SEED_IDS.SPACE_PERSONAL, name: 'Personal', accent_color: null },
        ],
      })
      render(<QuickCaptureDialog open onOpenChange={() => {}} />)
      expect(description()).toBe("Lands in today's journal in Personal. Ctrl+Enter saves.")
    })

    it('names no key on a phone without a keyboard', () => {
      mockedUseIsMobile.mockReturnValue(true)
      mockedUseKeyboardHints.mockReturnValue(false)
      render(<QuickCaptureDialog open onOpenChange={() => {}} />)
      expect(description()).toBe("Lands in today's journal.")
      expect(screen.getByTestId('quick-capture-dialog').querySelector('kbd')).toBeNull()
    })
  })
})

describe('QuickCaptureDialog — text left when it closes', () => {
  /** The dialog as the app holds it: mounted while closed. */
  function Host() {
    const [open, setOpen] = useState(true)
    const [prefill, setPrefill] = useState<{ text: string } | null>(null)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          open again
        </button>
        <button
          type="button"
          onClick={() => {
            setPrefill({ text: 'from a link' })
            setOpen(true)
          }}
        >
          open the link
        </button>
        <QuickCaptureDialog open={open} onOpenChange={setOpen} prefill={prefill} />
      </>
    )
  }
  const field = () => screen.getByTestId('quick-capture-textarea')
  const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

  it.each([
    ['Escape', (user: UserEvent) => user.keyboard('{Escape}')],
    ['the ×', (user: UserEvent) => user.click(screen.getByRole('button', { name: 'Close' }))],
  ])('%s keeps it for the next open', async (_name, close) => {
    const user = userEvent.setup()
    render(<Host />)
    await user.type(field(), 'half a thought')
    await close(user)
    await closed()
    await user.click(screen.getByText('open again'))
    expect(field()).toHaveValue('half a thought')
    // Typing goes on where the text ends.
    await waitFor(() => expect(field()).toHaveFocus())
    await user.keyboard(', the rest')
    expect(field()).toHaveValue('half a thought, the rest')
  })

  it.each([
    ['Cancel', 'quick-capture-cancel'],
    ['a capture', 'quick-capture-save'],
  ])('%s clears it', async (_name, button) => {
    const user = userEvent.setup()
    render(<Host />)
    await user.type(field(), 'done with this')
    await user.click(screen.getByTestId(button))
    await closed()
    await user.click(screen.getByText('open again'))
    expect(field()).toHaveValue('')
  })

  it('a restart keeps it, until it is captured', async () => {
    const user = userEvent.setup()
    const first = render(<Host />)
    await user.type(field(), 'before the phone rang')
    first.unmount()

    const second = render(<Host />)
    expect(field()).toHaveValue('before the phone rang')
    await user.click(screen.getByTestId('quick-capture-save'))
    await closed()
    second.unmount()

    render(<Host />)
    expect(field()).toHaveValue('')
  })

  it('Undo on the toast of Cancel opens it with the note again, below a newer one', async () => {
    const user = userEvent.setup()
    render(<Host />)
    await user.type(field(), 'nine lines')
    await user.click(screen.getByTestId('quick-capture-cancel'))
    await closed()
    const [message, options] = vi.mocked(toast).mock.lastCall ?? []
    expect(message).toBe(t('quickCapture.discarded'))
    await user.click(screen.getByText('open again'))
    await user.type(field(), 'newer')
    await user.keyboard('{Escape}')
    await closed()

    const undo = options?.action as unknown as { onClick: () => void }
    act(() => undo.onClick())
    expect(field()).toHaveValue('newer\nnine lines')
  })

  it('Cancel on an empty field says nothing', async () => {
    const user = userEvent.setup()
    render(<Host />)
    await user.click(screen.getByTestId('quick-capture-cancel'))
    await closed()
    expect(vi.mocked(toast)).not.toHaveBeenCalled()
  })

  it("asks Android for the keyboard once the field has the page's focus", async () => {
    const focused: (Element | null)[] = []
    window.AgaricShareBridge = {
      readClipboard: () => '',
      readClipboardHtml: () => undefined,
      takePendingText: () => null,
      takePendingAction: () => null,
      setShortcutLabels: () => {},
      shareText: () => {},
      showKeyboard: () => {
        focused.push(document.activeElement)
      },
    }
    try {
      render(<Host />)
      await waitFor(() => expect(focused).toEqual([field()]))

      // Asked for again while it is open, by a shortcut or a share.
      field().blur()
      fireEvent.click(screen.getByText('open the link'))
      await waitFor(() => expect(focused).toEqual([field(), field()]))
    } finally {
      delete window.AgaricShareBridge
    }
  })

  it('a dialog gone before it takes the focus raises nothing', () => {
    const microtasks: VoidFunction[] = []
    const spy = vi
      .spyOn(globalThis, 'queueMicrotask')
      .mockImplementation((task) => void microtasks.push(task))
    render(<Host />).unmount()
    spy.mockRestore()
    expect(microtasks.length).toBeGreaterThan(0)
    for (const task of microtasks) expect(task).not.toThrow()
  })

  it('a link sent again after Escape does not add its text twice', async () => {
    const user = userEvent.setup()
    render(<Host />)
    // Not `user.click`: a link comes from outside, so the open dialog does not block it.
    fireEvent.click(screen.getByText('open the link'))
    expect(field()).toHaveValue('from a link')
    await user.keyboard('{Escape}')
    await closed()
    fireEvent.click(screen.getByText('open the link'))
    expect(field()).toHaveValue('from a link')

    // Below the user's own text it is still the last thing there.
    await user.clear(field())
    await user.type(field(), 'mine')
    fireEvent.click(screen.getByText('open the link'))
    fireEvent.click(screen.getByText('open the link'))
    expect(field()).toHaveValue('mine\nfrom a link')
  })
})

// An `agaric://capture?text=…` link opens the dialog holding its text.
describe('QuickCaptureDialog — text from a capture link', () => {
  const LINK_TEXT = 'Read later #reading\n[[Inbox]] https://example.com'

  it('opens holding the text exactly as if typed, and saves nothing by itself', async () => {
    render(<QuickCaptureDialog open onOpenChange={() => {}} prefill={{ text: LINK_TEXT }} />)

    expect(screen.getByTestId('quick-capture-textarea')).toHaveValue(LINK_TEXT)
    expect(screen.getByTestId('quick-capture-save')).toBeEnabled()
    // Positive control for the zero-call check: the IPC mock is live (see the Capture test below).
    await act(async () => {})
    expect(mockedInvoke).not.toHaveBeenCalledWith('quick_capture_block', expect.anything())
  })

  it('saves the link text when the user presses Capture', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    render(<QuickCaptureDialog open onOpenChange={onOpenChange} prefill={{ text: LINK_TEXT }} />)

    await user.click(screen.getByTestId('quick-capture-save'))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('quick_capture_block', {
        content: LINK_TEXT,
        spaceId: SEED_IDS.SPACE_PERSONAL,
      })
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('puts a second link below what the user typed instead of replacing it', async () => {
    const user = userEvent.setup()
    const { rerender } = render(
      <QuickCaptureDialog open onOpenChange={() => {}} prefill={{ text: 'first link' }} />,
    )
    const textarea = screen.getByTestId('quick-capture-textarea')
    await user.type(textarea, ' and my note')

    rerender(<QuickCaptureDialog open onOpenChange={() => {}} prefill={{ text: 'second link' }} />)

    expect(textarea).toHaveValue('first link and my note\nsecond link')
  })

  it('a link into an empty field fills it, and an empty link changes nothing', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<QuickCaptureDialog open onOpenChange={() => {}} />)
    const textarea = screen.getByTestId('quick-capture-textarea')

    rerender(<QuickCaptureDialog open onOpenChange={() => {}} prefill={{ text: 'from a link' }} />)
    expect(textarea).toHaveValue('from a link')

    await user.clear(textarea)
    await user.type(textarea, 'typed')
    rerender(<QuickCaptureDialog open onOpenChange={() => {}} prefill={{ text: '' }} />)
    expect(textarea).toHaveValue('typed')
  })

  it('passes axe with the link text in the field', async () => {
    const { container } = render(
      <QuickCaptureDialog open onOpenChange={() => {}} prefill={{ text: LINK_TEXT }} />,
    )
    expect(await axe(container)).toHaveNoViolations()
  })
})
