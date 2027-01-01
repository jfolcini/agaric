/**
 * Tests for the privacy-gated image render, shared by the editor node
 * view and the static renderer.
 *
 * Covers: external placeholder + domain + Load in click mode; clicking Load
 * loads the image (and remembers the host); never-mode placeholder has no Load;
 * allowlisted / always show the real `<img>`; local/data srcs always render the
 * `<img>`; a11y.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { GatedImage } from '@/components/rendering/GatedImage'
import { _resetAttachmentObjectUrlsForTest } from '@/lib/attachment-object-urls'
import {
  EXTERNAL_IMAGE_ALLOWLIST_KEY,
  EXTERNAL_IMAGE_POLICY_KEY,
} from '@/lib/external-image-policy'

// Resolving an `attachment:<id>` ref reads the bytes over IPC.
// `readAttachment` lives in `@/lib/ipc-helpers` (the migration floor).
const mockReadAttachment = vi.fn()
vi.mock('@/lib/ipc-helpers', () => ({
  readAttachment: (...args: unknown[]) => mockReadAttachment(...args),
}))

afterEach(() => {
  localStorage.clear()
  mockReadAttachment.mockReset()
})

describe('GatedImage — local/data srcs always load', () => {
  it('renders the real <img> for a relative src under default policy', () => {
    render(<GatedImage src="/favicon.svg" alt="logo" />)
    const img = screen.getByTestId('image-rendered')
    expect(img.getAttribute('src')).toBe('/favicon.svg')
    expect(screen.queryByTestId('image-external-blocked')).toBeNull()
  })

  it('lazy-loads and async-decodes the real <img> to limit layout shift (#1642)', () => {
    render(<GatedImage src="/favicon.svg" alt="logo" />)
    const img = screen.getByTestId('image-rendered')
    expect(img.getAttribute('loading')).toBe('lazy')
    expect(img.getAttribute('decoding')).toBe('async')
  })

  it('falls back to the labelled broken-image placeholder on load error', () => {
    render(<GatedImage src="/missing.png" alt="a cat" />)
    fireEvent.error(screen.getByTestId('image-rendered'))
    expect(screen.queryByTestId('image-rendered')).toBeNull()
    expect(screen.getByTestId('image-broken').textContent).toContain('a cat')
  })
})

describe('GatedImage — width and overlay (#4712)', () => {
  it('draws the <img> at the given width, and at its natural size without one', () => {
    const { rerender } = render(<GatedImage src="/c.png" alt="a cat" width={300} />)
    expect((screen.getByTestId('image-rendered') as HTMLImageElement).style.width).toBe('300px')

    rerender(<GatedImage src="/c.png" alt="a cat" width={null} />)
    expect(screen.getByTestId('image-rendered').getAttribute('style')).toBeNull()
  })

  it('draws the overlay beside the real <img>, given what it loads', () => {
    render(
      <GatedImage
        src="/c.png"
        alt="a cat"
        renderOverlay={(src) => <span data-testid="overlay">{src}</span>}
      />,
    )
    const img = screen.getByTestId('image-rendered')
    expect(screen.getByTestId('overlay').parentElement).toBe(img.parentElement)
    expect(screen.getByTestId('overlay')).toHaveTextContent('/c.png')
  })

  it('puts no overlay on a withheld or broken image', () => {
    const overlay = () => <span data-testid="overlay" />
    const { unmount } = render(
      <GatedImage src="https://images.example.com/cat.png" alt="cat" renderOverlay={overlay} />,
    )
    expect(screen.getByTestId('image-external-blocked')).toBeTruthy()
    expect(screen.queryByTestId('overlay')).toBeNull()
    unmount()

    render(<GatedImage src="/missing.png" alt="cat" renderOverlay={overlay} />)
    fireEvent.error(screen.getByTestId('image-rendered'))
    expect(screen.getByTestId('image-broken')).toBeTruthy()
    expect(screen.queryByTestId('overlay')).toBeNull()
  })
})

describe('GatedImage — click mode (default)', () => {
  it('shows a placeholder with the domain and a Load button (no <img>)', () => {
    render(<GatedImage src="https://images.example.com/cat.png" alt="cat" />)
    expect(screen.queryByTestId('image-rendered')).toBeNull()
    const blocked = screen.getByTestId('image-external-blocked')
    expect(blocked).toBeTruthy()
    expect(screen.getByTestId('image-external-domain').textContent).toBe('images.example.com')
    expect(screen.getByTestId('image-load-button')).toBeTruthy()
  })

  it('clicking Load loads the image and remembers the host', async () => {
    const user = userEvent.setup()
    render(<GatedImage src="https://images.example.com/cat.png" alt="cat" />)
    await user.click(screen.getByTestId('image-load-button'))

    // The real <img> is now mounted with the external src…
    const img = screen.getByTestId('image-rendered')
    expect(img.getAttribute('src')).toBe('https://images.example.com/cat.png')
    expect(screen.queryByTestId('image-external-blocked')).toBeNull()
    // …and the host was persisted to the allowlist.
    expect(localStorage.getItem(EXTERNAL_IMAGE_ALLOWLIST_KEY)).toContain('images.example.com')
  })

  it('auto-loads an already-allowlisted host', () => {
    localStorage.setItem(EXTERNAL_IMAGE_ALLOWLIST_KEY, JSON.stringify(['images.example.com']))
    render(<GatedImage src="https://images.example.com/cat.png" alt="cat" />)
    expect(screen.getByTestId('image-rendered').getAttribute('src')).toBe(
      'https://images.example.com/cat.png',
    )
  })

  it('does NOT auto-load evil-example.com when only example.com is allowlisted', () => {
    localStorage.setItem(EXTERNAL_IMAGE_ALLOWLIST_KEY, JSON.stringify(['example.com']))
    render(<GatedImage src="https://evil-example.com/cat.png" alt="cat" />)
    expect(screen.queryByTestId('image-rendered')).toBeNull()
    expect(screen.getByTestId('image-external-domain').textContent).toBe('evil-example.com')
  })
})

describe('GatedImage — never mode', () => {
  it('shows a muted placeholder with NO Load button', () => {
    localStorage.setItem(EXTERNAL_IMAGE_POLICY_KEY, 'never')
    render(<GatedImage src="https://images.example.com/cat.png" alt="cat" />)
    expect(screen.queryByTestId('image-rendered')).toBeNull()
    expect(screen.getByTestId('image-external-blocked')).toBeTruthy()
    expect(screen.queryByTestId('image-load-button')).toBeNull()
    expect(screen.getByTestId('image-external-blocked-note')).toBeTruthy()
  })
})

describe('GatedImage — always mode', () => {
  it('renders the real <img> for an external src', () => {
    localStorage.setItem(EXTERNAL_IMAGE_POLICY_KEY, 'always')
    render(<GatedImage src="https://images.example.com/cat.png" alt="cat" />)
    expect(screen.getByTestId('image-rendered').getAttribute('src')).toBe(
      'https://images.example.com/cat.png',
    )
  })
})

describe('GatedImage — a11y', () => {
  it('blocked placeholder has no a11y violations', async () => {
    const { container } = render(<GatedImage src="https://images.example.com/cat.png" alt="cat" />)
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('GatedImage — attachment ref resolution (#1434)', () => {
  let createObjectURL: MockInstance<typeof URL.createObjectURL>
  let revokeObjectURL: MockInstance<typeof URL.revokeObjectURL>
  beforeEach(() => {
    _resetAttachmentObjectUrlsForTest()
    createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:obj')
    revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  })
  afterEach(() => {
    createObjectURL.mockRestore()
    revokeObjectURL.mockRestore()
  })

  it('resolves `attachment:<id>` to an object URL and renders the <img>', async () => {
    mockReadAttachment.mockResolvedValue(new Uint8Array([1, 2, 3]))

    render(<GatedImage src="attachment:ATT_1" alt="pasted" />)

    // The attachment bytes are read by id, then the <img> renders the object URL.
    await waitFor(() => {
      expect(screen.getByTestId('image-rendered').getAttribute('src')).toBe('blob:obj')
    })
    expect(mockReadAttachment).toHaveBeenCalledWith('ATT_1')
    expect(screen.getByTestId('image-rendered').getAttribute('alt')).toBe('pasted')
    // A deferred picture holds a print up.
    expect(screen.getByTestId('image-rendered').getAttribute('loading')).not.toBe('lazy')
  })

  it('shows the broken-image placeholder when the attachment fails to load', async () => {
    mockReadAttachment.mockRejectedValue(new Error('gone'))

    render(<GatedImage src="attachment:MISSING" alt="pasted" />)

    await waitFor(() => {
      expect(screen.getByTestId('image-broken')).toBeTruthy()
    })
    expect(screen.queryByTestId('image-rendered')).toBeNull()
  })

  it('keeps the object URL for a remount, which shows it at once without reading again', async () => {
    mockReadAttachment.mockResolvedValue(new Uint8Array([9]))

    const { unmount } = render(<GatedImage src="attachment:ATT_2" alt="x" />)
    await waitFor(() => {
      expect(screen.getByTestId('image-rendered')).toBeTruthy()
    })
    unmount()
    expect(revokeObjectURL).not.toHaveBeenCalled()

    render(<GatedImage src="attachment:ATT_2" alt="x" />)
    expect(screen.getByTestId('image-rendered').getAttribute('src')).toBe('blob:obj')
    expect(screen.queryByTestId('image-broken')).toBeNull()
    expect(mockReadAttachment).toHaveBeenCalledTimes(1)
  })

  it('never shows the previous attachment while the next one loads', async () => {
    createObjectURL.mockReturnValueOnce('blob:a').mockReturnValueOnce('blob:b')
    let resolveB: (bytes: Uint8Array) => void = () => {}
    mockReadAttachment.mockImplementation((id: string) =>
      id === 'ATT_A'
        ? Promise.resolve(new Uint8Array([1]))
        : new Promise<Uint8Array>((resolve) => {
            resolveB = resolve
          }),
    )

    const { rerender } = render(<GatedImage src="attachment:ATT_A" alt="x" />)
    await waitFor(() => {
      expect(screen.getByTestId('image-rendered').getAttribute('src')).toBe('blob:a')
    })
    rerender(<GatedImage src="attachment:ATT_B" alt="x" />)
    expect(screen.queryByTestId('image-rendered')).toBeNull()
    expect(screen.getByTestId('image-broken')).toBeTruthy()

    resolveB(new Uint8Array([2]))
    await waitFor(() => {
      expect(screen.getByTestId('image-rendered').getAttribute('src')).toBe('blob:b')
    })
  })
})
