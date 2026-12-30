import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

const mockedReadAttachment = vi.hoisted(() => vi.fn())

vi.mock('@/lib/ipc-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ipc-helpers')>()),
  readAttachment: mockedReadAttachment,
}))

import { AttachmentAudio } from '@/components/attachments/AttachmentAudio'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'

const att = { id: 'att-audio', filename: 'rec.ogg', mime_type: 'audio/ogg' }
const fallback = <button type="button">fallback chip</button>

/** Reports every observed element in view at once, so the byte read starts on mount. */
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

describe('AttachmentAudio', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:mock/1')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.stubGlobal('IntersectionObserver', InViewObserver)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('plays the bytes it reads', async () => {
    mockedReadAttachment.mockResolvedValue(new Uint8Array([1, 2, 3]))
    render(<AttachmentAudio att={att} fallback={fallback} />)

    expect(
      await screen.findByLabelText(t('attachment.audioLabel', { filename: 'rec.ogg' })),
    ).toHaveAttribute('src', 'blob:mock/1')
    expect(mockedReadAttachment).toHaveBeenCalledWith('att-audio')
  })

  it('shows the fallback, and warns, when the bytes cannot be read', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const failure = new Error('boom')
    mockedReadAttachment.mockRejectedValue(failure)
    const { container } = render(<AttachmentAudio att={att} fallback={fallback} />)

    expect(await screen.findByRole('button', { name: 'fallback chip' })).toBeInTheDocument()
    expect(container.querySelector('audio')).toBeNull()
    expect(warn).toHaveBeenCalledWith(
      'AttachmentAudio',
      'read audio bytes failed',
      { id: 'att-audio' },
      failure,
    )
  })

  async function loadedPlayer(): Promise<HTMLAudioElement> {
    mockedReadAttachment.mockResolvedValue(new Uint8Array([1, 2, 3]))
    const { container } = render(<AttachmentAudio att={att} fallback={fallback} />)
    await waitFor(() => expect(container.querySelector('audio')).not.toBeNull())
    return container.querySelector('audio') as HTMLAudioElement
  }

  it('plays and pauses from its own button, named for what it does next', async () => {
    const user = userEvent.setup()
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    const audio = await loadedPlayer()
    expect(audio).not.toHaveAttribute('controls')

    await user.click(screen.getByRole('button', { name: t('attachment.playFile', att) }))
    expect(play).toHaveBeenCalledTimes(1)

    Object.defineProperty(audio, 'paused', { get: () => false })
    fireEvent(audio, new Event('play'))
    await user.click(screen.getByRole('button', { name: t('attachment.pauseFile', att) }))
    expect(pause).toHaveBeenCalledTimes(1)
  })

  it('holds its seek bar until the length is known, then shows the time and seeks', async () => {
    const user = userEvent.setup()
    const audio = await loadedPlayer()
    const seeks: number[] = []
    Object.defineProperty(audio, 'currentTime', {
      get: () => seeks.at(-1) ?? 0,
      set: (time: number) => {
        seeks.push(time)
      },
    })
    const bar = screen.getByRole('slider', { name: t('attachment.seekBar', att) })
    expect(bar).toHaveAttribute('data-disabled')

    Object.defineProperty(audio, 'duration', { get: () => 75 })
    fireEvent(audio, new Event('durationchange'))
    expect(screen.getByText('0:00 / 1:15')).toBeInTheDocument()
    expect(bar).toHaveAttribute(
      'aria-valuetext',
      t('attachment.seekPosition', { time: '0:00', duration: '1:15' }),
    )

    bar.focus()
    await user.keyboard('{ArrowRight}')
    expect(seeks).toEqual([1])
  })

  it('steps through the playback speeds and back to normal', async () => {
    const user = userEvent.setup()
    const audio = await loadedPlayer()

    for (const [label, next] of [
      ['1×', 1.25],
      ['1.25×', 1.5],
      ['1.5×', 2],
      ['2×', 1],
    ] as const) {
      await user.click(
        screen.getByRole('button', { name: t('attachment.playbackRate', { rate: label }) }),
      )
      expect(audio.playbackRate).toBe(next)
    }
  })

  it('pauses what another player plays as it starts', async () => {
    const other = document.createElement('audio')
    document.body.append(other)
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    mockedReadAttachment.mockResolvedValue(new Uint8Array([1, 2, 3]))
    try {
      render(<AttachmentAudio att={att} fallback={fallback} />)
      fireEvent.play(
        await screen.findByLabelText(t('attachment.audioLabel', { filename: 'rec.ogg' })),
      )
      expect(pause.mock.contexts).toEqual([other])
    } finally {
      other.remove()
      pause.mockRestore()
    }
  })

  it('has no a11y violations with a loaded player', async () => {
    mockedReadAttachment.mockResolvedValue(new Uint8Array([1, 2, 3]))
    const { container } = render(<AttachmentAudio att={att} fallback={fallback} />)
    await waitFor(() => expect(container.querySelector('audio')).not.toBeNull())
    expect(await axe(container)).toHaveNoViolations()
  })
})
