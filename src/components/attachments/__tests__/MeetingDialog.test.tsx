/**
 * MeetingDialog: the `/meeting` dialog against the tauri mock. The mock
 * leaves `add_meeting` to the real backend, where
 * `meeting_add.json` and `e2e/meeting-attachments.spec.ts` pin the meeting, so
 * here a fake answers it, and the undo of its ops, and the cases assert what the dialog sends and how
 * it takes the answer.
 */

import { type InvokeArgs, invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import { typeDate } from '@/__tests__/helpers/date-field'
import { MeetingDialog } from '@/components/attachments/MeetingDialog'
import { registerActiveDraftFlush } from '@/lib/active-draft-flush'
import type { AddMeetingInput, MeetingResult, OpRef, WithOps } from '@/lib/bindings'
import { formatCompactDate } from '@/lib/date-utils'
import { MAX_ATTACHMENT_BYTES } from '@/lib/file-utils'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { PREFERENCES, writePreference } from '@/lib/preferences'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { blocks, SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { trackWrite } from '@/lib/unanswered-writes'
import { useSpaceStore } from '@/stores/space'
import { selectPageStack, useTabsStore } from '@/stores/tabs'
import { newestInView, useUndoStore } from '@/stores/undo'

const mockUsePhoneLayout = vi.hoisted(() => vi.fn(() => false))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: mockUsePhoneLayout }))

const mockedInvoke = vi.mocked(invoke)

const MEETING: WithOps<MeetingResult> = {
  page_id: '00000000000000000MEETPAGE1',
  recording_block_id: '0000000000000000MEETREC001',
  link_block_id: '00000000000000000MEETL1NK1',
  attachments: [],
  op_refs: [
    { device_id: 'DEV', seq: 7 },
    { device_id: 'DEV', seq: 8 },
  ],
}

let sent: AddMeetingInput[] = []
let undone: OpRef[][] = []

/** `dispatch`, with a fake meeting, its link on `DAY_PAGE`, and an undo of its ops. */
async function answer(cmd: string, args?: InvokeArgs): Promise<unknown> {
  if (cmd === 'add_meeting') {
    sent.push((args as { input: AddMeetingInput }).input)
    return MEETING
  }
  if (cmd === 'get_block' && (args as { blockId: string }).blockId === MEETING.link_block_id) {
    return makeBlockRow({ id: MEETING.link_block_id as string, page_id: 'DAY_PAGE' })
  }
  if (cmd === 'undo_ops') {
    const { ops } = args as { ops: OpRef[] }
    undone.push(ops)
    return ops.map((reversed_op) => ({
      reversed_op,
      reversed_op_type: 'create_block',
      new_op_ref: { ...reversed_op, seq: reversed_op.seq + 100 },
      new_op_type: 'delete_block',
      is_redo: false,
      block_id: null,
    }))
  }
  return dispatch(cmd, args)
}

/** The dialog the way BlockTree drives it: `onClose` clears the block id. */
function Harness({
  blockId,
  onClose,
  onCreated = vi.fn(),
}: {
  blockId: string
  onClose?: () => void
  onCreated?: () => void
}) {
  const [open, setOpen] = useState(true)
  if (!open) return null
  return (
    <MeetingDialog
      open
      linkBlockId={blockId}
      onCreated={onCreated}
      onClose={() => {
        onClose?.()
        setOpen(false)
      }}
    />
  )
}

function pageTitled(title: string): Record<string, unknown> | undefined {
  return [...blocks.values()].find(
    (b) => b['block_type'] === 'page' && b['content'] === title && b['deleted_at'] == null,
  )
}

/** A content block on a fresh journal day far from today. */
function blockOnDay(day: string): string {
  const pageId = dispatch('create_page_in_space', {
    parentId: null,
    content: day,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  }) as string
  const created = dispatch('create_block', {
    blockType: 'content',
    content: 'Standup',
    parentId: pageId,
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
  }) as { id: string }
  return created.id
}

function file(name: string, bytes: number[], type = ''): File {
  return new File([new Uint8Array(bytes)], name, { type })
}

async function dateField(): Promise<HTMLElement> {
  return screen.findByRole('button', { name: t('meeting.dateLabel') })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockUsePhoneLayout.mockReturnValue(false)
  localStorage.clear()
  seedBlocks()
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  sent = []
  undone = []
  useUndoStore.setState({ pages: new Map(), undone: new Set(), viewStart: 0 })
  mockedInvoke.mockImplementation(answer)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('MeetingDialog', () => {
  it('dates the meeting on the journal day the block is on', async () => {
    const blockId = blockOnDay('2031-03-14')
    render(<Harness blockId={blockId} />)

    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
    )
    expect(screen.getByLabelText(t('meeting.titleLabel'))).toHaveAttribute(
      'placeholder',
      t('meeting.defaultTitle'),
    )
  })

  it('dates the meeting today on a page that is no journal day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2030, 0, 2, 10, 0))
    render(<Harness blockId={SEED_IDS.BLOCK_GS_1} />)

    const field = await dateField()
    await waitFor(() => expect(field).toHaveTextContent(formatCompactDate('2030-01-02')))
  })

  it('opens the date’s calendar from its label', async () => {
    render(<Harness blockId={SEED_IDS.BLOCK_GS_1} />)
    await dateField()
    await userEvent.setup().click(screen.getByText(t('meeting.dateLabel')))
    expect(await screen.findByRole('dialog', { name: t('meeting.dateLabel') })).toBeInTheDocument()
  })

  it('keeps a date picked before the block’s day arrives', async () => {
    const user = userEvent.setup()
    const blockId = blockOnDay('2031-03-14')
    let releaseBlock = (): void => {}
    const blockRead = new Promise<void>((resolve) => {
      releaseBlock = resolve
    })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'get_block') await blockRead
      return dispatch(cmd, args)
    })
    render(<Harness blockId={blockId} />)

    await typeDate(user, await dateField(), '2031-05-01')
    releaseBlock()

    await waitFor(() =>
      expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_block')).toHaveLength(2),
    )
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-05-01')),
    )
  })

  it('sends the title, day, template, files and summary, linked from the block', async () => {
    const user = userEvent.setup()
    const blockId = blockOnDay('2031-03-14')
    const onClose = vi.fn()
    const onCreated = vi.fn()
    const { container } = render(
      <Harness blockId={blockId} onClose={onClose} onCreated={onCreated} />,
    )
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
    )

    await user.type(screen.getByLabelText(t('meeting.titleLabel')), 'Sync')
    const templateSelect = container.ownerDocument.querySelector('select')
    await waitFor(() =>
      expect(
        templateSelect?.querySelector(`option[value="${SEED_IDS.PAGE_TMPL_MEETING}"]`),
      ).not.toBeNull(),
    )
    if (templateSelect === null) throw new Error('no template select')
    await user.selectOptions(templateSelect, SEED_IDS.PAGE_TMPL_MEETING)
    await user.click(screen.getByRole('button', { name: t('meeting.addRecording') }))
    await user.upload(
      screen.getByLabelText(t('meeting.audioLabel')),
      file('call.ogg', [1, 2], 'audio/ogg'),
    )
    await user.upload(
      screen.getByLabelText(t('meeting.transcriptLabel')),
      file('notes.md', [91, 48]),
    )
    await user.type(screen.getByLabelText(t('meeting.summaryTextLabel')), 'Shipped.')
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(sent).toEqual([
      {
        space_id: SEED_IDS.SPACE_PERSONAL,
        title: 'Sync',
        date: '2031-03-14',
        template_id: SEED_IDS.PAGE_TMPL_MEETING,
        link_block_id: blockId,
        audio: { filename: 'call.ogg', bytes: 'AQI=' },
        transcript: { filename: 'notes.md', bytes: 'WzA=' },
        summary_text: 'Shipped.',
        summary_file: null,
      },
    ])
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(MEETING)
  })

  it('refuses a recording over the limit without reading it (#8331)', async () => {
    const user = userEvent.setup()
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL')
    render(<MeetingDialog open onClose={vi.fn()} onCreated={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: t('meeting.addRecording') }))
    const call = file('call.ogg', [1], 'audio/ogg')
    Object.defineProperty(call, 'size', { value: MAX_ATTACHMENT_BYTES + 1 })
    await user.upload(screen.getByLabelText(t('meeting.audioLabel')), call)
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
      t('blockTree.attachmentTooLarge', { size: '50.0 MB' }),
    )
    expect(read).not.toHaveBeenCalled()
    expect(sent).toEqual([])
    read.mockRestore()
  })

  it('sends a recording of exactly the limit', async () => {
    const user = userEvent.setup()
    render(<MeetingDialog open onClose={vi.fn()} onCreated={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: t('meeting.addRecording') }))
    const call = file('call.ogg', [1], 'audio/ogg')
    Object.defineProperty(call, 'size', { value: MAX_ATTACHMENT_BYTES })
    await user.upload(screen.getByLabelText(t('meeting.audioLabel')), call)
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))

    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ audio: { filename: 'call.ogg', bytes: 'AQ==' } })
  })

  it('stays until the caller has loaded the link, which the block then opens with', async () => {
    const user = userEvent.setup()
    let loaded = (): void => {}
    const onClose = vi.fn()
    const onCreated = vi.fn(() => new Promise<void>((resolve) => (loaded = resolve)))
    render(<MeetingDialog open onClose={onClose} onCreated={onCreated} />)
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce())
    await act(async () => {})
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => loaded())
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('sends the summary as a file when asked to', async () => {
    const user = userEvent.setup()
    const blockId = blockOnDay('2031-03-14')
    const onClose = vi.fn()
    render(<Harness blockId={blockId} onClose={onClose} />)
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
    )

    await user.click(screen.getByRole('button', { name: t('meeting.addRecording') }))
    await user.click(screen.getByRole('radio', { name: t('meeting.summaryAsFile') }))
    const field = screen.getByLabelText<HTMLInputElement>(t('meeting.summaryFileLabel'))
    const openChooser = vi.spyOn(field, 'click')
    await user.click(screen.getByRole('button', { name: t('meeting.chooseSummary') }))
    expect(openChooser).toHaveBeenCalledOnce()
    await user.upload(field, file('wrong.txt', [82]))
    await user.click(
      screen.getByRole('button', { name: t('meeting.removeFile', { filename: 'wrong.txt' }) }),
    )
    expect(screen.getByRole('button', { name: t('meeting.chooseSummary') })).toHaveFocus()
    await user.upload(field, file('recap.txt', [83]))
    expect(screen.getByRole('button', { name: 'recap.txt' })).toHaveAccessibleDescription(
      t('meeting.summaryFileLabel'),
    )
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(sent).toEqual([
      expect.objectContaining({
        summary_text: null,
        summary_file: { filename: 'recap.txt', bytes: 'Uw==' },
      }),
    ])
  })

  it('is a step of its link’s page, and its message takes every op of it back', async () => {
    const user = userEvent.setup()
    const blockId = blockOnDay('2031-03-14')
    const onClose = vi.fn()
    render(<Harness blockId={blockId} onClose={onClose} />)
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
    )
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())

    expect(newestInView('undo')).toBe('DAY_PAGE')
    const [, options] = vi.mocked(toast.success).mock.calls[0] ?? []
    const action = (options as { action?: { onClick: () => void } } | undefined)?.action
    action?.onClick()

    await waitFor(() => expect(undone).toEqual([MEETING.op_refs.toReversed()]))
    await waitFor(() => expect(newestInView('undo')).toBeNull())
  })

  it('with its link unread is no page’s step, and its message still takes it back', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd, args) => {
      const isLink = (args as { blockId?: string })?.blockId === MEETING.link_block_id
      if (cmd === 'get_block' && isLink) throw new Error('disk I/O error')
      return answer(cmd, args)
    })
    const onClose = vi.fn()
    render(<Harness blockId={blockOnDay('2031-03-14')} onClose={onClose} />)
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())

    expect([...useUndoStore.getState().pages.keys()]).toEqual([])
    const [, options] = vi.mocked(toast.success).mock.calls[0] ?? []
    const action = (options as { action?: { onClick: () => void } } | undefined)?.action
    action?.onClick()
    await waitFor(() => expect(undone).toEqual([MEETING.op_refs.toReversed()]))
  })

  it('Cancel closes the dialog and makes nothing', async () => {
    const user = userEvent.setup()
    const blockId = blockOnDay('2031-03-14')
    const onClose = vi.fn()
    render(<Harness blockId={blockId} onClose={onClose} />)
    await dateField()

    await user.click(screen.getByRole('button', { name: t('action.cancel') }))

    expect(onClose).toHaveBeenCalledOnce()
    expect(sent).toEqual([])
  })

  it('keeps the dialog open and says why when the meeting is refused', async () => {
    const user = userEvent.setup()
    const reason = 'the template is gone'
    // A page of the meeting's title is no reason for another refusal.
    dispatch('create_page_in_space', {
      parentId: null,
      content: 'Meeting 2031-03-14',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    mockedInvoke.mockImplementation((cmd: string, args?: InvokeArgs) =>
      cmd === 'add_meeting'
        ? Promise.reject({ kind: 'validation', message: `Validation error: ${reason}` })
        : answer(cmd, args),
    )
    const onClose = vi.fn()
    render(<Harness blockId={blockOnDay('2031-03-14')} onClose={onClose} />)
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
    )

    await user.click(screen.getByRole('button', { name: t('meeting.create') }))

    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledExactlyOnceWith(reason))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: t('meeting.create') })).toBeEnabled()
  })

  it('says at the title that the meeting is there already, until title or day change, and opens it', async () => {
    const user = userEvent.setup()
    const there = dispatch('create_page_in_space', {
      parentId: null,
      content: 'Sync 2031-03-14',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    mockedInvoke.mockImplementation((cmd: string, args?: InvokeArgs) =>
      cmd === 'add_meeting'
        ? Promise.reject({
            kind: 'validation',
            code: 'DuplicatePageTitle',
            message: 'Validation error: taken',
          })
        : answer(cmd, args),
    )
    const onClose = vi.fn()
    render(<Harness blockId={blockOnDay('2031-03-14')} onClose={onClose} />)
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
    )
    const title = screen.getByLabelText(t('meeting.titleLabel'))
    const taken = t('meeting.titleTaken')
    expect(title).toBeValid()
    await user.type(title, 'Sync{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent(taken)
    expect(title).toHaveAccessibleDescription(taken)
    expect(title).toBeInvalid()
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()

    await user.type(title, 's')
    expect(screen.queryByRole('alert')).toBeNull()
    await user.type(title, '{Backspace}{Enter}')
    await screen.findByRole('alert')
    await typeDate(user, await dateField(), '2031-03-15')
    expect(screen.queryByRole('alert')).toBeNull()
    await typeDate(user, await dateField(), '2031-03-14')

    await user.click(screen.getByRole('button', { name: t('meeting.create') }))
    await user.click(await screen.findByRole('button', { name: t('meeting.openTaken') }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(selectPageStack(useTabsStore.getState()).at(-1)).toMatchObject({
      pageId: there,
      title: 'Sync 2031-03-14',
    })
  })

  it('says why in a message when the page that is there cannot be found', async () => {
    const user = userEvent.setup()
    const warn = vi.spyOn(logger, 'warn')
    const down = new Error('backend down')
    const reason = "a page named 'Meeting 2031-03-14' already exists in the space"
    for (const lookup of [Promise.resolve({ title: 'x', page_id: null }), null]) {
      vi.mocked(toast.error).mockClear()
      mockedInvoke.mockImplementation((cmd: string, args?: InvokeArgs) => {
        if (cmd === 'add_meeting')
          return Promise.reject({
            kind: 'validation',
            code: 'DuplicatePageTitle',
            message: `Validation error: ${reason}`,
          })
        if (cmd === 'resolve_page_title') return lookup ?? Promise.reject(down)
        return answer(cmd, args)
      })
      const { unmount } = render(<Harness blockId={blockOnDay('2031-03-14')} />)
      await user.click(screen.getByRole('button', { name: t('meeting.create') }))
      await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledExactlyOnceWith(reason))
      expect(screen.queryByRole('alert')).toBeNull()
      unmount()
    }
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'MeetingDialog',
      'could not find the meeting that is there',
      undefined,
      down,
    )
  })

  it('shows the recording’s fields once asked, the first of them ready', async () => {
    const user = userEvent.setup()
    render(<Harness blockId={blockOnDay('2031-03-14')} />)
    const labels = ['meeting.audioLabel', 'meeting.transcriptLabel', 'meeting.summaryTextLabel']
    const shown = () => labels.filter((label) => screen.queryByLabelText(t(label)) !== null)
    expect(shown()).toEqual([])
    const add = screen.getByRole('button', { name: t('meeting.addRecording') })
    await user.click(add)
    expect(shown()).toEqual(labels)
    expect(screen.getByRole('button', { name: t('meeting.chooseAudio') })).toHaveFocus()
    expect(add).not.toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: t('meeting.summaryAsFile') }))
    for (const [choose, label] of [
      ['meeting.chooseAudio', 'meeting.audioLabel'],
      ['meeting.chooseTranscript', 'meeting.transcriptLabel'],
      ['meeting.chooseSummary', 'meeting.summaryFileLabel'],
    ] as const) {
      expect(screen.getByRole('button', { name: t(choose) })).toHaveAccessibleDescription(t(label))
    }
    // A press on a field's visible label chooses its own file.
    for (const label of ['meeting.audioLabel', 'meeting.transcriptLabel'] as const) {
      const visible = screen.getByText<HTMLLabelElement>(t(label), { selector: 'label' })
      expect(visible.control).toHaveAttribute('aria-label', t(label))
    }
  })

  it('reports a failed call and keeps the dialog open', async () => {
    const user = userEvent.setup()
    const blockId = blockOnDay('2031-03-14')
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'add_meeting') throw new Error('backend down')
      return dispatch(cmd, args)
    })
    const onClose = vi.fn()
    render(<Harness blockId={blockId} onClose={onClose} />)
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
    )
    await typeDate(user, await dateField(), '2031-03-15')

    await user.click(screen.getByRole('button', { name: t('meeting.create') }))

    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('meeting.createFailed')),
    )
    expect(onClose).not.toHaveBeenCalled()
    expect(pageTitled('Meeting 2031-03-15')).toBeUndefined()
  })

  it('has no a11y violations', async () => {
    render(<Harness blockId={SEED_IDS.BLOCK_GS_1} />)
    const dialog = await screen.findByTestId('meeting-dialog')
    await waitFor(async () => {
      expect(await axe(dialog)).toHaveNoViolations()
    })
  })

  it('is a form dialog on a desktop, not an alert', async () => {
    render(<Harness blockId={SEED_IDS.BLOCK_GS_1} />)
    expect(await screen.findByTestId('meeting-dialog')).toHaveAttribute('role', 'dialog')
  })

  it('is a bottom sheet on a phone, its fields scrolling above its buttons', async () => {
    mockUsePhoneLayout.mockReturnValue(true)
    render(<Harness blockId={SEED_IDS.BLOCK_GS_1} />)
    const sheet = await screen.findByTestId('meeting-dialog')
    expect(sheet).toHaveAttribute('data-slot', 'sheet-content')
    const body = sheet.querySelector('[data-slot="sheet-body"]')
    expect(body).toContainElement(screen.getByLabelText(t('meeting.titleLabel')))
    expect(body).not.toContainElement(screen.getByRole('button', { name: t('meeting.create') }))
  })
})

describe('MeetingDialog — the palette’s New meeting and the remembered template', () => {
  async function templateSelect(container: HTMLElement): Promise<HTMLSelectElement> {
    const select = container.ownerDocument.querySelector('select')
    if (select === null) throw new Error('no template select')
    await waitFor(() =>
      expect(select.querySelector(`option[value="${SEED_IDS.PAGE_TMPL_MEETING}"]`)).not.toBeNull(),
    )
    return select
  }

  it('opens on the template the last meeting in this space was made from', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const first = render(<Harness blockId={blockOnDay('2031-03-14')} onClose={onClose} />)
    await user.selectOptions(await templateSelect(first.container), SEED_IDS.PAGE_TMPL_MEETING)
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    first.unmount()

    const second = render(<Harness blockId={blockOnDay('2031-03-21')} />)
    const select = await templateSelect(second.container)
    await waitFor(() => expect(select.value).toBe(SEED_IDS.PAGE_TMPL_MEETING))
  })

  it('sends no template when the remembered one is no longer a template', async () => {
    const user = userEvent.setup()
    writePreference(PREFERENCES.meetingTemplate, SEED_IDS.BLOCK_GS_1, SEED_IDS.SPACE_PERSONAL)
    const onClose = vi.fn()
    const { container } = render(<Harness blockId={blockOnDay('2031-03-14')} onClose={onClose} />)
    await templateSelect(container)

    await user.click(screen.getByRole('button', { name: t('meeting.create') }))

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(sent).toEqual([expect.objectContaining({ template_id: null })])
  })

  it('sends a meeting with no block unlinked, for its day’s journal to link', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onCreated = vi.fn()
    render(<MeetingDialog open onClose={onClose} onCreated={onCreated} />)
    await typeDate(user, await dateField(), '2031-04-01')

    await user.click(screen.getByRole('button', { name: t('meeting.create') }))

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(sent).toEqual([expect.objectContaining({ date: '2031-04-01', link_block_id: null })])
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(MEETING)
  })

  /** The meeting `add_meeting` answers with, its page holding `lines`; with the lines' ids. */
  function meetingOf(lines: (string | null)[]) {
    const page_id = dispatch('create_page_in_space', {
      parentId: null,
      content: 'Planning 2031-04-01',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    }) as string
    const ids = lines.map((content) => {
      const { id } = dispatch('create_block', {
        blockType: 'content',
        content: content ?? '',
        parentId: page_id,
        scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      }) as { id: string }
      Object.assign(blocks.get(id) ?? {}, { content })
      return id
    })
    mockedInvoke.mockImplementation(async (cmd, args) =>
      cmd === 'add_meeting' ? { ...MEETING, page_id } : answer(cmd, args),
    )
    return { page_id, ids }
  }

  it.each([
    { lines: ['Agenda', '  ', ''], at: 1, where: 'the first line with nothing but spaces' },
    { lines: ['Agenda', null], at: 1, where: 'a line that has no text at all' },
    { lines: ['Agenda', 'Actions'], at: 0, where: 'its first line with no line free' },
    { lines: [], at: 0, where: 'the page, which has no line' },
  ])('opens the meeting at $where, and its Undo closes the page', async ({ lines, at }) => {
    const user = userEvent.setup()
    const { page_id, ids } = meetingOf(lines)
    const onClose = vi.fn()
    const onOpenPage = vi.fn((id: string, title: string) =>
      useTabsStore.getState().navigateToPage(id, title),
    )
    render(<MeetingDialog open onClose={onClose} onCreated={vi.fn()} onOpenPage={onOpenPage} />)

    await user.click(screen.getByRole('button', { name: t('meeting.create') }))

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(onOpenPage.mock.calls).toEqual([[page_id, 'Planning 2031-04-01', ids[at] ?? page_id]])
    expect(selectPageStack(useTabsStore.getState())).toMatchObject([{ pageId: page_id }])

    const [, options] = vi.mocked(toast.success).mock.calls[0] ?? []
    const action = (options as { action?: { onClick: () => void } } | undefined)?.action
    action?.onClick()
    await waitFor(() => expect(selectPageStack(useTabsStore.getState())).toEqual([]))
  })

  it('keeps the page open when its Undo fails', async () => {
    const user = userEvent.setup()
    const { page_id } = meetingOf(['Agenda', ''])
    const onCreated = vi.fn()
    const onOpenPage = (id: string, title: string) =>
      useTabsStore.getState().navigateToPage(id, title)
    render(<MeetingDialog open onClose={vi.fn()} onCreated={onCreated} onOpenPage={onOpenPage} />)
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))
    await waitFor(() => expect(selectPageStack(useTabsStore.getState())).toHaveLength(1))
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'undo_ops') throw new Error('backend down')
      return answer(cmd, args)
    })

    const [, options] = vi.mocked(toast.success).mock.calls[0] ?? []
    const action = (options as { action?: { onClick: () => void } } | undefined)?.action
    action?.onClick()

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(2))
    expect(selectPageStack(useTabsStore.getState())).toMatchObject([{ pageId: page_id }])
  })

  it('takes the meeting back only once what was typed in it is saved', async () => {
    const user = userEvent.setup()
    meetingOf(['Agenda', ''])
    const onClose = vi.fn()
    render(<MeetingDialog open onClose={onClose} onCreated={vi.fn()} onOpenPage={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    const order: string[] = []
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'undo_ops') order.push('undone')
      return answer(cmd, args)
    })
    let saved = () => {}
    const save = new Promise<void>((resolve) => {
      saved = resolve
    })
    const unregister = registerActiveDraftFlush('LINE', async () => {
      void trackWrite(save).then(() => order.push('saved'))
    })

    const [, options] = vi.mocked(toast.success).mock.calls[0] ?? []
    const action = (options as { action?: { onClick: () => void } } | undefined)?.action
    action?.onClick()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve))
      saved()
    })

    await waitFor(() => expect(order).toHaveLength(2))
    unregister()
    expect(order).toEqual(['saved', 'undone'])
  })

  it('stays where it is when the new page cannot be read to open', async () => {
    const user = userEvent.setup()
    const warn = vi.spyOn(logger, 'warn')
    const onClose = vi.fn()
    const onOpenPage = vi.fn()
    render(<MeetingDialog open onClose={onClose} onCreated={vi.fn()} onOpenPage={onOpenPage} />)

    await user.click(screen.getByRole('button', { name: t('meeting.create') }))

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(onOpenPage).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      'MeetingDialog',
      'could not read the new meeting',
      { page_id: MEETING.page_id },
      expect.anything(),
    )
  })
})

describe('MeetingDialog — mutation triage (#5364)', () => {
  function templatePage(title: string): string {
    const id = dispatch('create_page_in_space', {
      parentId: null,
      content: title,
      spaceId: SEED_IDS.SPACE_PERSONAL,
    }) as string
    dispatch('set_property', {
      blockId: id,
      key: 'template',
      value: {
        value_text: 'true',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
    return id
  }

  async function created(onClose: ReturnType<typeof vi.fn>) {
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  }

  it('dates the meeting on a page titled only by a day, not on one that holds a day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2030, 0, 2, 10, 0))
    for (const title of ['Notes 2031-03-14', '2031-03-14 notes']) {
      const blockId = blockOnDay(title)
      const { unmount } = render(<Harness blockId={blockId} />)
      await waitFor(() =>
        expect(
          mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_block').length,
        ).toBeGreaterThan(0),
      )
      await waitFor(async () =>
        expect(await dateField()).toHaveTextContent(formatCompactDate('2030-01-02')),
      )
      unmount()
      mockedInvoke.mockClear()
    }
  })

  it('keeps today on a page that is no day once the block’s page has been read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2030, 0, 2, 10, 0))
    let read = (): void => {}
    const pageRead = new Promise<void>((resolve) => {
      read = resolve
    })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      const result = dispatch(cmd, args)
      if (cmd === 'get_block') read()
      return result
    })
    render(<Harness blockId={SEED_IDS.BLOCK_GS_1} />)
    await pageRead
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2030-01-02')),
    )
  })

  it('opens on the remembered template among several, and remembers no template too', async () => {
    const user = userEvent.setup()
    const other = templatePage('Retro Template')
    writePreference(PREFERENCES.meetingTemplate, other, SEED_IDS.SPACE_PERSONAL)
    const onClose = vi.fn()
    const first = render(<Harness blockId={blockOnDay('2031-03-14')} onClose={onClose} />)
    const select = first.container.ownerDocument.querySelector('select')
    await waitFor(() => expect(select?.value).toBe(other))

    if (select === null) throw new Error('no template select')
    await user.selectOptions(select, 'none')
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))
    await created(onClose)
    first.unmount()

    const second = render(<Harness blockId={blockOnDay('2031-03-21')} />)
    const again = second.container.ownerDocument.querySelector('select')
    await waitFor(() => expect(again?.querySelector(`option[value="${other}"]`)).not.toBeNull())
    expect(again?.value).toBe('none')
  })

  it('trims the title, and sends written text only as a written summary', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness blockId={blockOnDay('2031-03-14')} onClose={onClose} />)
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
    )

    await user.type(screen.getByLabelText(t('meeting.titleLabel')), '  Sync  ')
    await user.click(screen.getByRole('button', { name: t('meeting.addRecording') }))
    await user.type(screen.getByLabelText(t('meeting.summaryTextLabel')), 'Written.')
    await user.click(screen.getByRole('radio', { name: t('meeting.summaryAsFile') }))
    await user.upload(screen.getByLabelText(t('meeting.summaryFileLabel')), file('recap.txt', [83]))
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))
    await created(onClose)

    expect(sent).toEqual([
      expect.objectContaining({
        title: 'Sync',
        summary_text: null,
        summary_file: { filename: 'recap.txt', bytes: 'Uw==' },
      }),
    ])
  })

  it('sends no summary of whitespace, and keeps its summary mode when the active one is pressed', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness blockId={blockOnDay('2031-03-14')} onClose={onClose} />)
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
    )

    await user.click(screen.getByRole('button', { name: t('meeting.addRecording') }))
    await user.click(screen.getByRole('radio', { name: t('meeting.summaryAsText') }))
    expect(screen.getByLabelText(t('meeting.summaryTextLabel'))).toBeInTheDocument()
    await user.type(screen.getByLabelText(t('meeting.summaryTextLabel')), '   ')
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))
    await created(onClose)

    expect(sent).toEqual([expect.objectContaining({ summary_text: null, summary_file: null })])
  })

  it('shows it is saving and cannot be sent again or closed until the meeting is made', async () => {
    const user = userEvent.setup()
    let finish = (): void => {}
    const held = new Promise<void>((resolve) => {
      finish = resolve
    })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'add_meeting') await held
      return answer(cmd, args)
    })
    const onClose = vi.fn()
    render(<Harness blockId={blockOnDay('2031-03-14')} onClose={onClose} />)
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
    )

    await user.click(screen.getByRole('button', { name: t('meeting.create') }))
    const saving = await screen.findByRole('button', { name: t('meeting.create'), busy: true })
    expect(saving).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()

    finish()
    await created(onClose)
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'add_meeting')).toHaveLength(1)
  })

  it('closes on Escape', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness blockId={blockOnDay('2031-03-14')} onClose={onClose} />)
    await dateField()

    await user.keyboard('{Escape}')

    expect(onClose).toHaveBeenCalledOnce()
    expect(sent).toEqual([])
  })

  it('closes with its `open`, for the opener that keeps it for its exit', async () => {
    const dialog = (open: boolean) => (
      <MeetingDialog open={open} onClose={vi.fn()} onCreated={vi.fn()} />
    )
    const { rerender } = render(dialog(true))
    await dateField()

    rerender(dialog(false))

    expect(screen.queryByTestId('meeting-dialog')).toBeNull()
  })

  it('names the meeting it made in the toast, the default title included', async () => {
    const user = userEvent.setup()
    for (const [typed, title] of [
      ['Sync', 'Sync 2031-03-14'],
      ['', 'Meeting 2031-03-21'],
    ] as const) {
      vi.mocked(toast.success).mockClear()
      const onClose = vi.fn()
      const day = title.slice(-10)
      const { unmount } = render(<Harness blockId={blockOnDay(day)} onClose={onClose} />)
      await waitFor(async () => expect(await dateField()).toHaveTextContent(formatCompactDate(day)))
      if (typed !== '') await user.type(screen.getByLabelText(t('meeting.titleLabel')), typed)
      await user.click(screen.getByRole('button', { name: t('meeting.create') }))
      await created(onClose)
      const [message, options] = vi.mocked(toast.success).mock.calls[0] ?? []
      expect(message).toBe(`Created "${title}"`)
      expect(sent.at(-1)).toMatchObject({ title: title.slice(0, -11) })
      expect((options as { action?: { label: string } } | undefined)?.action?.label).toBe(
        t('action.undo'),
      )
      unmount()
    }
  })

  it('reloads the link’s page after Undo', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onCreated = vi.fn()
    render(<Harness blockId={blockOnDay('2031-03-14')} onClose={onClose} onCreated={onCreated} />)
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
    )
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))
    await created(onClose)
    const [, options] = vi.mocked(toast.success).mock.calls[0] ?? []
    const undo = (options as { action?: { onClick: () => void } } | undefined)?.action

    undo?.onClick()
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(2))
    expect(onCreated).toHaveBeenLastCalledWith(MEETING)
  })
})

describe('MeetingDialog — mutation triage (#6435)', () => {
  let warn: MockInstance<typeof logger.warn>
  let error: MockInstance<typeof logger.error>

  beforeEach(() => {
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    error = vi.spyOn(logger, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => {
    warn.mockRestore()
    error.mockRestore()
  })

  function templateIn(spaceId: string, title: string): string {
    const id = dispatch('create_page_in_space', {
      parentId: null,
      content: title,
      spaceId,
    }) as string
    dispatch('set_property', {
      blockId: id,
      key: 'template',
      value: {
        value_text: 'true',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
    return id
  }

  function templateOptions(): string[] {
    const select = document.querySelector('select')
    if (select === null) throw new Error('no template select')
    return [...select.options].map((option) => option.value)
  }

  /** Lets every IPC already answered run its continuations, then renders. */
  async function settle(): Promise<void> {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }

  function failing(command: string, failure: Error): void {
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === command) throw failure
      return dispatch(cmd, args)
    })
  }

  it('names its parts: description, template, no template and the summary choice', async () => {
    const user = userEvent.setup()
    render(<Harness blockId={blockOnDay('2031-03-14')} />)
    await waitFor(() => expect(templateOptions()).toContain(SEED_IDS.PAGE_TMPL_MEETING))

    expect(screen.getByText(t('meeting.description'))).toBeInTheDocument()
    const select = screen.getByLabelText(t('meeting.templateLabel')) as HTMLSelectElement
    expect(select.tagName).toBe('SELECT')
    expect(within(select).getByRole('option', { name: t('meeting.noTemplate') })).toHaveValue(
      'none',
    )
    await user.click(screen.getByRole('button', { name: t('meeting.addRecording') }))
    expect(screen.getByText(t('meeting.summaryLabel'), { selector: 'legend' })).toBeInTheDocument()
    expect(screen.getByRole('radiogroup')).toHaveAccessibleName(t('meeting.summaryLabel'))
  })

  it('shows today and no template until the block’s day and the templates arrive', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2030, 0, 2, 10, 0))
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'get_block' || cmd === 'query_by_property') return new Promise(() => {})
      return dispatch(cmd, args)
    })
    render(<Harness blockId={blockOnDay('2031-03-14')} />)

    expect(await dateField()).toHaveTextContent(formatCompactDate('2030-01-02'))
    expect(templateOptions()).toEqual(['none'])
  })

  it('dates a meeting with no block today, with nothing to log', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2030, 0, 2, 10, 0))
    render(<MeetingDialog open onClose={vi.fn()} onCreated={vi.fn()} />)
    await waitFor(() => expect(templateOptions()).toContain(SEED_IDS.PAGE_TMPL_MEETING))
    await settle()

    expect(await dateField()).toHaveTextContent(formatCompactDate('2030-01-02'))
    expect(warn).not.toHaveBeenCalled()
  })

  it('dates the meeting today, with nothing to log, once both reads find a page that is no day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2030, 0, 2, 10, 0))
    render(<Harness blockId={SEED_IDS.BLOCK_GS_1} />)
    await waitFor(() =>
      expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'get_block')).toHaveLength(2),
    )
    await settle()

    expect(await dateField()).toHaveTextContent(formatCompactDate('2030-01-02'))
    expect(warn).not.toHaveBeenCalled()
  })

  it('logs a block it cannot read and keeps today', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2030, 0, 2, 10, 0))
    const failure = new Error('backend down')
    failing('get_block', failure)
    render(<Harness blockId={blockOnDay('2031-03-14')} />)

    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        'MeetingDialog',
        'could not read the block’s day',
        undefined,
        failure,
      ),
    )
    expect(await dateField()).toHaveTextContent(formatCompactDate('2030-01-02'))
  })

  it('logs templates it cannot list and offers no template', async () => {
    const failure = new Error('backend down')
    failing('query_by_property', failure)
    render(<Harness blockId={blockOnDay('2031-03-14')} />)

    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        'MeetingDialog',
        'could not list the templates',
        undefined,
        failure,
      ),
    )
    expect(templateOptions()).toEqual(['none'])
  })

  it('lists the templates of the space it is in, not of the one it left', async () => {
    const work = templateIn(SEED_IDS.SPACE_WORK, 'Work Template')
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      const scope = (args as { scope?: { space_id?: string } } | undefined)?.scope
      if (cmd === 'query_by_property' && scope?.space_id === SEED_IDS.SPACE_PERSONAL) await held
      return dispatch(cmd, args)
    })
    render(<MeetingDialog open onClose={vi.fn()} onCreated={vi.fn()} />)

    await act(() => useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_WORK }))
    await waitFor(() => expect(templateOptions()).toEqual(['none', work]))
    await act(async () => {
      release()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(templateOptions()).toEqual(['none', work])
  })

  it('cannot be sent before a space is chosen', async () => {
    useSpaceStore.setState({ currentSpaceId: null })
    render(<MeetingDialog open onClose={vi.fn()} onCreated={vi.fn()} />)
    await settle()

    expect(screen.getByRole('button', { name: t('meeting.create') })).toBeDisabled()
  })

  it('names the meeting in the toast with its title trimmed on both sides', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness blockId={blockOnDay('2031-03-14')} onClose={onClose} />)
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
    )

    await user.type(screen.getByLabelText(t('meeting.titleLabel')), '  Sync  ')
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    const [message] = vi.mocked(toast.success).mock.calls[0] ?? []
    expect(message).toBe(t('meeting.created', { title: 'Sync 2031-03-14' }))
  })

  it('drops a summary file picked before switching back to written text', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness blockId={blockOnDay('2031-03-14')} onClose={onClose} />)
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
    )

    await user.click(screen.getByRole('button', { name: t('meeting.addRecording') }))
    await user.click(screen.getByRole('radio', { name: t('meeting.summaryAsFile') }))
    await user.upload(screen.getByLabelText(t('meeting.summaryFileLabel')), file('recap.txt', [83]))
    await user.click(screen.getByRole('radio', { name: t('meeting.summaryAsText') }))
    await user.type(screen.getByLabelText(t('meeting.summaryTextLabel')), 'Written.')
    await user.click(screen.getByRole('button', { name: t('meeting.create') }))

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(sent).toEqual([
      expect.objectContaining({ summary_text: 'Written.', summary_file: null }),
    ])
  })

  it('logs a refused meeting with the block it was for', async () => {
    const user = userEvent.setup()
    const blockId = blockOnDay('2031-03-14')
    const failure = new Error('backend down')
    failing('add_meeting', failure)
    render(<Harness blockId={blockId} />)
    await waitFor(async () =>
      expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
    )

    await user.click(screen.getByRole('button', { name: t('meeting.create') }))

    await waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        'MeetingDialog',
        'meeting.createFailed (IPC error)',
        { linkBlockId: blockId },
        failure,
      ),
    )
  })

  it('submits without letting the browser send the form', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const prevented: boolean[] = []
    const record = (event: Event) => prevented.push(event.defaultPrevented)
    document.addEventListener('submit', record)
    try {
      render(<Harness blockId={blockOnDay('2031-03-14')} onClose={onClose} />)
      await waitFor(async () =>
        expect(await dateField()).toHaveTextContent(formatCompactDate('2031-03-14')),
      )

      await user.click(screen.getByRole('button', { name: t('meeting.create') }))

      await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
      expect(prevented).toEqual([true])
    } finally {
      document.removeEventListener('submit', record)
    }
  })
})
