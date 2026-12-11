/**
 * Tests for InternetFallbackOffer (#7414).
 *
 * The backend is a mocked `commands` pair over an in-memory settings store,
 * so the assertions are on what the store holds after an interaction.
 */

import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { InternetFallbackOffer } from '@/components/peers/InternetFallbackOffer'

interface Settings {
  enabled: boolean
}

const mockGetSettings = vi.fn()
const mockSetSettings = vi.fn()
vi.mock('@/lib/bindings', () => ({
  commands: {
    getSyncRelaySettings: (...args: unknown[]) => mockGetSettings(...args),
    setSyncRelaySettings: (...args: unknown[]) => mockSetSettings(...args),
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

const ok = <T,>(data: T) => ({ status: 'ok' as const, data })

let stored: Settings

beforeEach(() => {
  vi.clearAllMocks()
  stored = { enabled: false }
  mockGetSettings.mockImplementation(() => Promise.resolve(ok({ ...stored })))
  mockSetSettings.mockImplementation((next: Settings) => {
    stored = { ...next }
    return Promise.resolve(ok(null))
  })
})

const turnOn = () => screen.findByRole('button', { name: 'Turn on internet fallback' })

describe('InternetFallbackOffer', () => {
  it('offers the fallback when it is off on this device', async () => {
    render(<InternetFallbackOffer scanned />)
    expect(await turnOn()).toBeInTheDocument()
    expect(screen.getByTestId('internet-fallback-offer')).toHaveTextContent(
      "If the two devices aren't on the same network, the internet fallback can connect them.",
    )
  })

  it('turns the fallback on and says what is left to do', async () => {
    const user = userEvent.setup()
    render(<InternetFallbackOffer scanned />)
    await user.click(await turnOn())
    await waitFor(() => {
      expect(stored).toEqual({ enabled: true })
    })
    expect(screen.getByTestId('internet-fallback-offer')).toHaveTextContent(
      'Internet fallback is on. Turn it on on the other device too, restart Agaric on both, then pair again.',
    )
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('renders nothing for a typed code, and does not read the setting', async () => {
    const { container } = render(<InternetFallbackOffer scanned={false} />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(container).toBeEmptyDOMElement()
    expect(mockGetSettings).not.toHaveBeenCalled()
  })

  it('renders nothing when the fallback is already on', async () => {
    stored = { enabled: true }
    const { container } = render(<InternetFallbackOffer scanned />)
    await waitFor(() => {
      expect(mockGetSettings).toHaveBeenCalledTimes(1)
    })
    // Lets the load settle, so the empty render is the answer, not the wait for one.
    await act(async () => {
      await Promise.resolve()
    })
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing when the setting cannot be read', async () => {
    mockGetSettings.mockRejectedValue(new Error('db locked'))
    const { container } = render(<InternetFallbackOffer scanned />)
    await waitFor(() => {
      expect(mockGetSettings).toHaveBeenCalledTimes(1)
    })
    // Lets the load settle, so the empty render is the answer, not the wait for one.
    await act(async () => {
      await Promise.resolve()
    })
    expect(container).toBeEmptyDOMElement()
  })

  it('a rejected save toasts and keeps the offer', async () => {
    const user = userEvent.setup()
    mockSetSettings.mockRejectedValue(new Error('disk full'))
    render(<InternetFallbackOffer scanned />)
    await user.click(await turnOn())
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to save the internet fallback setting')
    })
    expect(stored).toEqual({ enabled: false })
    expect(await turnOn()).toBeEnabled()
  })

  it('has no a11y violations', async () => {
    const { container } = render(<InternetFallbackOffer scanned />)
    await turnOn()
    expect(await axe(container)).toHaveNoViolations()
  })
})
