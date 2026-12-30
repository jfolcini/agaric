import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { levelOf, MicrophoneLevel } from '@/components/attachments/MicrophoneLevel'

afterEach(() => vi.unstubAllGlobals())

describe('levelOf', () => {
  it.each([
    ['a dead microphone', 0, 0],
    ['a room with nobody speaking', 0.001, 0],
    ['speech', 0.0316, 0.6],
    ['a shout', 1, 1],
  ])('%s', (_what, sample, level) => {
    expect(levelOf(new Float32Array(256).fill(sample))).toBeCloseTo(level, 2)
  })
})

describe('MicrophoneLevel', () => {
  it('shows no bar where the level cannot be read: an empty one says the microphone is dead', () => {
    vi.stubGlobal('AudioContext', undefined)
    render(<MicrophoneLevel stream={{} as MediaStream} />)
    expect(screen.getByTestId('microphone-level')).not.toBeVisible()
  })

  it('shows what the microphone hears, and lets it go', async () => {
    const close = vi.fn(() => Promise.resolve())
    vi.stubGlobal(
      'AudioContext',
      class {
        close = close
        createAnalyser = () => ({
          fftSize: 256,
          getFloatTimeDomainData: (samples: Float32Array) => void samples.fill(1),
        })
        createMediaStreamSource = () => ({ connect: () => {} })
      },
    )
    const { container, unmount } = render(<MicrophoneLevel stream={{} as MediaStream} />)
    const bar = screen.getByTestId('microphone-level').firstElementChild as HTMLElement
    expect(bar.style.transform).toBe('scaleX(1)')
    expect(await axe(container)).toHaveNoViolations()
    unmount()
    expect(close).toHaveBeenCalledOnce()
  })
})
