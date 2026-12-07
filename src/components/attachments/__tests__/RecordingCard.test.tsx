/**
 * RecordingCard: the summary section reads as a document and folds, its
 * same-page links jump to its headings, each section's header downloads its
 * file, touches stay off the block row, and an unreadable summary falls back
 * to its chip. The section order is pinned in `AttachmentRenderer.test.tsx`.
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { axe } from '@/__tests__/helpers/axe'

const mockedReadAttachment = vi.hoisted(() => vi.fn())
const mockedTriggerDownload = vi.hoisted(() => vi.fn())

vi.mock('@/lib/ipc-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ipc-helpers')>()),
  readAttachment: mockedReadAttachment,
}))

vi.mock('@/lib/attachment-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/attachment-utils')>()),
  triggerDownload: mockedTriggerDownload,
}))

import { RecordingCard } from '@/components/attachments/RecordingCard'
import { t } from '@/lib/i18n'

const SUMMARY = [
  '[Action items](#action-items)',
  'We shipped it.',
  '## Action items',
  '- [ ] Write the notes',
].join('\n\n')

const audio = { id: 'att-audio', filename: 'rec.ogg', mime_type: 'audio/ogg' }
const summary = { id: 'att-summary', filename: 'rec.summary.md', mime_type: 'text/markdown' }
const summaryBytes = new TextEncoder().encode(SUMMARY)

/** Reports every observed element in view at once, so the reads start on mount. */
class InViewObserver {
  callback: IntersectionObserverCallback
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback
  }
  observe(target: Element): void {
    this.callback(
      [{ target, isIntersecting: true } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    )
  }
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
}

function renderCard() {
  return render(
    <RecordingCard
      audio={audio}
      summary={summary}
      fallback={(att) => <button type="button">{`chip ${att.filename}`}</button>}
    />,
  )
}

describe('RecordingCard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:mock/1')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.stubGlobal('IntersectionObserver', InViewObserver)
    mockedReadAttachment.mockImplementation(async (id: string) =>
      id === summary.id ? summaryBytes : new Uint8Array([1, 2, 3]),
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('shows the summary open, a paragraph each and its tasks checkable at a glance', async () => {
    renderCard()

    const body = await screen.findByTestId('recording-summary-body')
    expect(screen.getByRole('button', { name: t('attachment.summary') })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(Array.from(body.querySelectorAll('p'), (p) => p.textContent)).toEqual([
      'Action items',
      'We shipped it.',
      `${t('block.taskState.todo')}Write the notes`,
    ])
  })

  it('folds the summary from its header', async () => {
    const user = userEvent.setup()
    renderCard()
    await screen.findByTestId('recording-summary-body')

    await user.click(screen.getByRole('button', { name: t('attachment.summary') }))

    expect(screen.queryByTestId('recording-summary-body')).toBeNull()
    expect(screen.getByRole('button', { name: t('attachment.summary') })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
  })

  it('jumps to the summary heading a same-page link names', async () => {
    const user = userEvent.setup()
    const scrollIntoView = vi
      .spyOn(Element.prototype, 'scrollIntoView')
      .mockImplementation(() => {})
    renderCard()
    const body = await screen.findByTestId('recording-summary-body')

    await user.click(within(body).getByRole('link', { name: 'Action items' }))

    expect(scrollIntoView.mock.contexts).toEqual([
      within(body).getByRole('heading', { name: 'Action items' }),
    ])
  })

  it("downloads a section's file from its header", async () => {
    const user = userEvent.setup()
    renderCard()
    await screen.findByTestId('recording-summary-body')

    await user.click(screen.getByRole('button', { name: t('attachment.downloadFile', summary) }))

    expect(mockedTriggerDownload).toHaveBeenCalledWith(
      summaryBytes,
      'text/markdown',
      'rec.summary.md',
    )
  })

  it('keeps touches anywhere on the card from reaching the block row', async () => {
    const rowTouch = vi.fn()
    render(
      <div onTouchStart={rowTouch} onTouchMove={rowTouch} onTouchEnd={rowTouch}>
        <RecordingCard audio={audio} summary={summary} fallback={() => null} />
      </div>,
    )
    const toggle = screen.getByRole('button', { name: t('attachment.summary') })

    fireEvent.touchStart(toggle)
    fireEvent.touchMove(toggle)
    fireEvent.touchEnd(toggle)

    expect(rowTouch).not.toHaveBeenCalled()
  })

  it('shows the file chip for a summary it cannot read', async () => {
    mockedReadAttachment.mockImplementation(async (id: string) => {
      if (id === summary.id) throw new Error('boom')
      return new Uint8Array([1, 2, 3])
    })
    renderCard()

    expect(await screen.findByRole('button', { name: 'chip rec.summary.md' })).toBeInTheDocument()
    expect(screen.queryByTestId('recording-summary')).toBeNull()
  })

  it('has no a11y violations with the summary open', async () => {
    const { container } = renderCard()
    await screen.findByTestId('recording-summary-body')
    await waitFor(() => expect(container.querySelector('audio')).not.toBeNull())
    expect(await axe(container)).toHaveNoViolations()
  })
})
