/**
 * What a recording card's sections share: a download that toasts its failure,
 * the text read that waits to be enabled and reports a failed read, and the
 * header's fold toggle.
 */

import { renderHook, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { axe } from '@/__tests__/helpers/axe'

const mockedReadAttachment = vi.hoisted(() => vi.fn())

vi.mock('@/lib/ipc-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ipc-helpers')>()),
  readAttachment: mockedReadAttachment,
}))

import {
  downloadAttachment,
  RecordingSectionHeader,
  useAttachmentText,
} from '@/components/attachments/recording-section'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'

const att = { id: 'att-summary', filename: 'rec.summary.md', mime_type: 'text/markdown' }

describe('recording-section', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('toasts and warns when a download cannot read the file', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(toast, 'error')
    const failure = new Error('boom')
    mockedReadAttachment.mockRejectedValueOnce(failure)

    await downloadAttachment(att, 'RecordingCard')

    expect(error).toHaveBeenCalledWith(t('attachments.loadFailed'))
    expect(warn).toHaveBeenCalledWith(
      'RecordingCard',
      'download attachment failed',
      { id: 'att-summary' },
      failure,
    )
  })

  it('reads the text only once enabled, and reports a failed read', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {})
    mockedReadAttachment.mockRejectedValueOnce(new Error('boom'))
    const { result, rerender } = renderHook(({ enabled }) => useAttachmentText(att.id, enabled), {
      initialProps: { enabled: false },
    })
    expect(mockedReadAttachment).not.toHaveBeenCalled()

    rerender({ enabled: true })

    await waitFor(() => expect(result.current).toEqual({ text: null, error: true }))
    expect(mockedReadAttachment).toHaveBeenCalledWith('att-summary')
  })

  it('decodes the text it reads', async () => {
    mockedReadAttachment.mockResolvedValueOnce(new TextEncoder().encode('Shipped it.'))
    const { result } = renderHook(() => useAttachmentText(att.id, true))

    await waitFor(() => expect(result.current).toEqual({ text: 'Shipped it.', error: false }))
  })

  it('folds its section from the toggle, which reports whether it is open', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    const { container } = render(
      <RecordingSectionHeader
        att={att}
        label={t('attachment.summary')}
        expanded
        loading={false}
        onToggle={onToggle}
      />,
    )

    const toggle = screen.getByRole('button', { name: t('attachment.summary') })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await user.click(toggle)
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(await axe(container)).toHaveNoViolations()
  })
})
