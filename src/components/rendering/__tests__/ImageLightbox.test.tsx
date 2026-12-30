/**
 * Tests for ImageLightbox component.
 *
 * Validates:
 *  - Renders the current image when open; nothing when closed
 *  - Close button / Escape close the dialog (Radix-provided)
 *  - Single image: no nav chrome, arrow keys ignored
 *  - Multiple images: prev/next buttons + counter, arrow-key navigation,
 *    end-clamping disables the boundary button, out-of-range index clamps
 *  - Download button callback
 *  - A finger's sideways stroke turns to the next picture, up to the last
 *  - Dark ink on a clear ground gets a light one
 *  - axe(container) a11y audit
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { ImageLightbox, type LightboxImage } from '@/components/rendering/ImageLightbox'

const darkInk = vi.fn(() => false)
vi.mock('@/lib/dark-ink', () => ({ isDarkInkOnClear: () => darkInk() }))

const IMAGES: LightboxImage[] = [
  { src: 'blob:one', alt: 'one.png' },
  { src: 'blob:two', alt: 'two.png' },
  { src: 'blob:three', alt: 'three.png' },
]

const SINGLE: LightboxImage[] = [{ src: 'blob:one', alt: 'one.png' }]

const noop = (): void => {}

function renderLightbox(
  props: Partial<React.ComponentProps<typeof ImageLightbox>> = {},
): ReturnType<typeof vi.fn> {
  const onIndexChange = vi.fn()
  render(
    <ImageLightbox
      images={IMAGES}
      index={0}
      onIndexChange={onIndexChange}
      open
      onOpenChange={vi.fn()}
      {...props}
    />,
  )
  return onIndexChange
}

function renderLightboxContainer(props: Partial<React.ComponentProps<typeof ImageLightbox>> = {}): {
  container: HTMLElement
} {
  return render(
    <ImageLightbox
      images={IMAGES}
      index={0}
      onIndexChange={noop}
      open
      onOpenChange={noop}
      {...props}
    />,
  )
}

describe('ImageLightbox', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders the current image when open', () => {
    renderLightbox()
    const img = screen.getByTestId('lightbox-image')
    expect(img).toBeVisible()
    expect(img).toHaveAttribute('src', 'blob:one')
    expect(img).toHaveAttribute('alt', 'one.png')
  })

  it('does not render the image when closed', () => {
    renderLightbox({ open: false })
    expect(screen.queryByTestId('lightbox-image')).not.toBeInTheDocument()
  })

  describe('broken-image fallback (#2281)', () => {
    it('swaps the image for a labelled fallback when it fails to load', () => {
      renderLightbox({ images: SINGLE })
      const img = screen.getByTestId('lightbox-image')
      fireEvent.error(img)

      const fallback = screen.getByTestId('lightbox-image-error')
      expect(fallback).toBeInTheDocument()
      // The image element is unmounted; the fallback carries the alt text +
      // the "couldn't load image" message.
      expect(screen.queryByTestId('lightbox-image')).not.toBeInTheDocument()
      expect(fallback).toHaveTextContent('one.png')
      expect(fallback).toHaveTextContent("Couldn't load image")
    })

    it('keeps the Download button inside the fallback', () => {
      const onDownload = vi.fn()
      renderLightbox({ images: SINGLE, onDownload })
      fireEvent.error(screen.getByTestId('lightbox-image'))

      const openBtn = screen.getByTestId('lightbox-error-download')
      fireEvent.click(openBtn)
      expect(onDownload).toHaveBeenCalledTimes(1)
      // The regular zoom cluster is hidden once the image errored.
      expect(screen.queryByTestId('lightbox-zoom-controls')).not.toBeInTheDocument()
    })

    it('recovers to the image on a fresh open', () => {
      const { rerender } = render(
        <ImageLightbox images={SINGLE} index={0} onIndexChange={noop} open onOpenChange={noop} />,
      )
      fireEvent.error(screen.getByTestId('lightbox-image'))
      expect(screen.getByTestId('lightbox-image-error')).toBeInTheDocument()

      // Close then reopen — the fallback resets and the image renders again.
      rerender(
        <ImageLightbox
          images={SINGLE}
          index={0}
          onIndexChange={noop}
          open={false}
          onOpenChange={noop}
        />,
      )
      rerender(
        <ImageLightbox images={SINGLE} index={0} onIndexChange={noop} open onOpenChange={noop} />,
      )
      expect(screen.getByTestId('lightbox-image')).toBeInTheDocument()
      expect(screen.queryByTestId('lightbox-image-error')).not.toBeInTheDocument()
    })
  })

  it('renders nothing when there are no images', () => {
    const { container } = render(
      <ImageLightbox images={[]} index={0} onIndexChange={noop} open onOpenChange={noop} />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('Escape key closes the dialog (Radix)', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    renderLightbox({ onOpenChange })
    await user.keyboard('{Escape}')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  describe('a click on the ground', () => {
    const ground = () => screen.getByTestId('lightbox-ground')

    it('closes the viewer', () => {
      const onOpenChange = vi.fn()
      renderLightbox({ onOpenChange })
      fireEvent.pointerDown(ground(), { pointerId: 1, clientX: 10, clientY: 10 })
      fireEvent.click(ground(), { clientX: 12, clientY: 10 })
      expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
    })

    it('closes nothing after a press on the picture, or a drag', () => {
      const onOpenChange = vi.fn()
      renderLightbox({ onOpenChange })
      // A captured pointer gives its click to the ground.
      fireEvent.pointerDown(screen.getByTestId('lightbox-image'), { pointerId: 1 })
      fireEvent.click(ground())
      fireEvent.pointerDown(ground(), { pointerId: 1, clientX: 10, clientY: 10 })
      fireEvent.click(ground(), { clientX: 60, clientY: 10 })
      expect(onOpenChange).not.toHaveBeenCalled()
    })
  })

  it('puts dark ink on a clear ground on white, and the next picture back on black', () => {
    const picture = () => screen.getByTestId('lightbox-image')
    const { rerender } = render(
      <ImageLightbox images={IMAGES} index={0} onIndexChange={noop} open onOpenChange={noop} />,
    )
    darkInk.mockReturnValue(true)
    fireEvent.load(picture())
    expect(picture()).toHaveClass('bg-white')

    darkInk.mockReturnValue(false)
    rerender(
      <ImageLightbox images={IMAGES} index={1} onIndexChange={noop} open onOpenChange={noop} />,
    )
    fireEvent.load(picture())
    expect(picture()).not.toHaveClass('bg-white')
  })

  it('renders the Download button only when onDownload is provided', () => {
    const { rerender } = render(
      <ImageLightbox images={IMAGES} index={0} onIndexChange={noop} open onOpenChange={noop} />,
    )
    expect(screen.queryByTestId('lightbox-download')).not.toBeInTheDocument()
    rerender(
      <ImageLightbox
        images={IMAGES}
        index={0}
        onIndexChange={noop}
        open
        onOpenChange={noop}
        onDownload={vi.fn()}
      />,
    )
    expect(screen.getByTestId('lightbox-download')).toBeInTheDocument()
  })

  it('calls onDownload when the Download button is clicked', async () => {
    const user = userEvent.setup()
    const onDownload = vi.fn()
    renderLightbox({ onDownload })
    await user.click(screen.getByTestId('lightbox-download'))
    expect(onDownload).toHaveBeenCalledTimes(1)
  })

  // Prev/next/open-Download buttons use the canonical focus-ring-visible
  // utility, not the legacy 2px ring.
  it('#1092: nav + Download buttons use focus-ring-visible (no legacy 2px ring)', () => {
    renderLightbox({ onDownload: vi.fn() })
    for (const testId of ['lightbox-prev', 'lightbox-next', 'lightbox-download']) {
      const btn = screen.getByTestId(testId)
      expect(btn.className).toContain('focus-ring-visible')
      expect(btn.className).not.toContain('focus-visible:ring-2')
      expect(btn.className).not.toContain('focus-visible:ring-ring')
    }
  })

  describe('single image', () => {
    it('shows no navigation chrome', () => {
      render(
        <ImageLightbox images={SINGLE} index={0} onIndexChange={noop} open onOpenChange={noop} />,
      )
      expect(screen.queryByTestId('lightbox-prev')).not.toBeInTheDocument()
      expect(screen.queryByTestId('lightbox-next')).not.toBeInTheDocument()
      expect(screen.queryByTestId('lightbox-counter')).not.toBeInTheDocument()
    })

    it('ignores arrow keys (no navigation)', async () => {
      const user = userEvent.setup()
      const onIndexChange = vi.fn()
      render(
        <ImageLightbox
          images={SINGLE}
          index={0}
          onIndexChange={onIndexChange}
          open
          onOpenChange={noop}
        />,
      )
      await user.keyboard('{ArrowRight}{ArrowLeft}')
      expect(onIndexChange).not.toHaveBeenCalled()
    })
  })

  describe('multiple images', () => {
    it('shows prev/next buttons and a counter', () => {
      renderLightbox({ index: 1 })
      expect(screen.getByTestId('lightbox-prev')).toBeInTheDocument()
      expect(screen.getByTestId('lightbox-next')).toBeInTheDocument()
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 of 3')
    })

    it('navigates to the next image when Next is clicked', async () => {
      const user = userEvent.setup()
      const onIndexChange = renderLightbox({ index: 0 })
      await user.click(screen.getByTestId('lightbox-next'))
      expect(onIndexChange).toHaveBeenCalledWith(1)
    })

    it('navigates to the previous image when Prev is clicked', async () => {
      const user = userEvent.setup()
      const onIndexChange = renderLightbox({ index: 2 })
      await user.click(screen.getByTestId('lightbox-prev'))
      expect(onIndexChange).toHaveBeenCalledWith(1)
    })

    it('navigates with ArrowRight / ArrowLeft keys (controlled)', async () => {
      const user = userEvent.setup()
      function Harness(): React.ReactElement {
        const [index, setIndex] = React.useState(1)
        return (
          <ImageLightbox
            images={IMAGES}
            index={index}
            onIndexChange={setIndex}
            open
            onOpenChange={noop}
          />
        )
      }
      render(<Harness />)
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 of 3')
      await user.keyboard('{ArrowRight}')
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('3 of 3')
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', 'blob:three')
      await user.keyboard('{ArrowLeft}')
      await user.keyboard('{ArrowLeft}')
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 of 3')
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', 'blob:one')
    })

    it('disables Prev at the first image and does not navigate via key', async () => {
      const user = userEvent.setup()
      const onIndexChange = renderLightbox({ index: 0 })
      expect(screen.getByTestId('lightbox-prev')).toBeDisabled()
      await user.keyboard('{ArrowLeft}')
      expect(onIndexChange).not.toHaveBeenCalled()
    })

    it('disables Next at the last image and does not navigate via key', async () => {
      const user = userEvent.setup()
      const onIndexChange = renderLightbox({ index: 2 })
      expect(screen.getByTestId('lightbox-next')).toBeDisabled()
      await user.keyboard('{ArrowRight}')
      expect(onIndexChange).not.toHaveBeenCalled()
    })

    it('turns to the next picture on a stroke to the left, and stops at the last', () => {
      const stroke = (from: number, to: number) => {
        const ground = screen.getByTestId('lightbox-ground')
        fireEvent.pointerDown(ground, { pointerId: 1, pointerType: 'touch', clientX: from })
        fireEvent.pointerUp(ground, { pointerId: 1, pointerType: 'touch', clientX: to })
      }
      const onIndexChange = renderLightbox({ index: 1 })
      stroke(300, 200)
      stroke(200, 300)
      expect(onIndexChange.mock.calls).toEqual([[2], [0]])
      cleanup()
      const atLast = renderLightbox({ index: 2 })
      stroke(300, 200)
      expect(atLast).not.toHaveBeenCalled()
    })

    it('clamps an out-of-range index to the last image', () => {
      renderLightbox({ index: 99 })
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', 'blob:three')
      expect(screen.getByTestId('lightbox-next')).toBeDisabled()
    })

    it('has no a11y violations', async () => {
      const { container } = render(
        <ImageLightbox images={IMAGES} index={1} onIndexChange={noop} open onOpenChange={noop} />,
      )
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // ---- #294 item 7: zoom / pan ----
  describe('zoom and pan', () => {
    it('starts at 100% (no badge, scale(1))', () => {
      renderLightbox()
      expect(screen.queryByTestId('lightbox-zoom-badge')).not.toBeInTheDocument()
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(1)')
    })

    it('the "+" key zooms in and reveals the zoom badge', () => {
      renderLightbox()
      fireEvent.keyDown(window, { key: '+' })
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(1.25)')
      expect(screen.getByTestId('lightbox-zoom-badge')).toHaveTextContent('125%')
    })

    it('the "-" key zooms back out and the "0" key resets to 100%', () => {
      renderLightbox()
      fireEvent.keyDown(window, { key: '+' })
      fireEvent.keyDown(window, { key: '+' })
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(1.5)')
      fireEvent.keyDown(window, { key: '-' })
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(1.25)')
      fireEvent.keyDown(window, { key: '0' })
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(1)')
      expect(screen.queryByTestId('lightbox-zoom-badge')).not.toBeInTheDocument()
    })

    it('does not zoom below 100%', () => {
      renderLightbox()
      fireEvent.keyDown(window, { key: '-' })
      fireEvent.keyDown(window, { key: '-' })
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(1)')
    })

    it('clamps zoom at the 400% maximum', () => {
      renderLightbox()
      for (let i = 0; i < 20; i++) fireEvent.keyDown(window, { key: '+' })
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(4)')
      expect(screen.getByTestId('lightbox-zoom-badge')).toHaveTextContent('400%')
    })

    it('arrow keys pan (not navigate) while zoomed in', () => {
      const onIndexChange = renderLightbox({ index: 1 })
      fireEvent.keyDown(window, { key: '+' })
      fireEvent.keyDown(window, { key: 'ArrowRight' })
      fireEvent.keyDown(window, { key: 'ArrowLeft' })
      // Zoomed: arrows pan the image, so navigation must not fire.
      expect(onIndexChange).not.toHaveBeenCalled()
    })

    it('arrow keys navigate again once zoom is reset', () => {
      const onIndexChange = renderLightbox({ index: 1 })
      fireEvent.keyDown(window, { key: '+' })
      fireEvent.keyDown(window, { key: '0' })
      fireEvent.keyDown(window, { key: 'ArrowRight' })
      expect(onIndexChange).toHaveBeenCalledWith(2)
    })

    it('wheel up zooms in', () => {
      renderLightbox()
      fireEvent.wheel(screen.getByTestId('lightbox-image'), { deltaY: -100 })
      expect(screen.getByTestId('lightbox-zoom-badge')).toHaveTextContent('122%')
    })

    it('wheel handler is bound as a native non-passive listener (#2760)', () => {
      // Regression guard: the wheel-zoom handler must be attached via a native
      // `addEventListener('wheel', ..., { passive: false })`, not JSX `onWheel`
      // (React's root wheel listener is passive, making `preventDefault()` a
      // no-op and logging a Chromium console error per wheel tick). A
      // `cancelable` wheel event dispatched straight at the image should be
      // canceled — `dispatchEvent` returns `false` once `preventDefault()` has
      // been called on a cancelable event.
      renderLightbox()
      const canceled = fireEvent.wheel(screen.getByTestId('lightbox-image'), {
        deltaY: -100,
        cancelable: true,
      })
      expect(canceled).toBe(false)
    })

    it('resets zoom when navigating to another image', () => {
      function Harness(): React.ReactElement {
        const [index, setIndex] = React.useState(0)
        return (
          <ImageLightbox
            images={IMAGES}
            index={index}
            onIndexChange={setIndex}
            open
            onOpenChange={noop}
          />
        )
      }
      render(<Harness />)
      fireEvent.keyDown(window, { key: '+' })
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(1.25)')
      // Reset zoom, then navigate; the new image should be back at 100%.
      fireEvent.keyDown(window, { key: '0' })
      fireEvent.click(screen.getByTestId('lightbox-next'))
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(1)')
    })
  })

  // ---- #1104: on-screen zoom control cluster ----
  describe('zoom controls (on-screen)', () => {
    it('renders the three zoom buttons (in, out, reset)', () => {
      renderLightbox()
      expect(screen.getByTestId('lightbox-zoom-in')).toBeInTheDocument()
      expect(screen.getByTestId('lightbox-zoom-out')).toBeInTheDocument()
      expect(screen.getByTestId('lightbox-zoom-reset')).toBeInTheDocument()
    })

    it('surfaces the +/-/0 shortcuts in the accessible names', () => {
      renderLightbox()
      // `withShortcut` appends the configured binding (shared graphZoom* ids).
      expect(screen.getByTestId('lightbox-zoom-in')).toHaveAttribute(
        'aria-label',
        'Zoom in (+ / =)',
      )
      expect(screen.getByTestId('lightbox-zoom-out')).toHaveAttribute('aria-label', 'Zoom out (-)')
      expect(screen.getByTestId('lightbox-zoom-reset')).toHaveAttribute(
        'aria-label',
        'Reset zoom (0)',
      )
    })

    // ZoomControls' binding reaches the tooltip, not only the accessible name.
    it.each([
      ['lightbox-zoom-in', 'Zoom in', '+/='],
      ['lightbox-zoom-out', 'Zoom out', '-'],
      ['lightbox-zoom-reset', 'Reset zoom', '0'],
    ])('%s shows %s and its binding on hover', async (testId, name, keys) => {
      const user = userEvent.setup()
      renderLightbox()
      fireEvent.keyDown(window, { key: '+' })
      const button = screen.getByTestId(testId)
      expect(button).toHaveAttribute('data-slot', 'icon-button')

      await user.hover(button)

      const tip = (await screen.findAllByRole('tooltip'))[0]
      expect(tip).toHaveTextContent(name)
      const keycaps = Array.from(tip?.querySelectorAll('kbd') ?? []).map((k) => k.textContent)
      expect(keycaps.join('/')).toBe(keys)
    })

    it('clicking ZoomIn increases the zoom and reveals the badge', async () => {
      const user = userEvent.setup()
      renderLightbox()
      await user.click(screen.getByTestId('lightbox-zoom-in'))
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(1.25)')
      expect(screen.getByTestId('lightbox-zoom-badge')).toHaveTextContent('125%')
    })

    it('clicking ZoomOut decreases the zoom', async () => {
      const user = userEvent.setup()
      renderLightbox()
      await user.click(screen.getByTestId('lightbox-zoom-in'))
      await user.click(screen.getByTestId('lightbox-zoom-in'))
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(1.5)')
      await user.click(screen.getByTestId('lightbox-zoom-out'))
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(1.25)')
    })

    it('clicking Reset returns to 100% and hides the badge', async () => {
      const user = userEvent.setup()
      renderLightbox()
      await user.click(screen.getByTestId('lightbox-zoom-in'))
      await user.click(screen.getByTestId('lightbox-zoom-in'))
      await user.click(screen.getByTestId('lightbox-zoom-reset'))
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(1)')
      expect(screen.queryByTestId('lightbox-zoom-badge')).not.toBeInTheDocument()
    })

    it('disables ZoomOut and Reset at 100% (min); ZoomIn stays enabled', () => {
      renderLightbox()
      expect(screen.getByTestId('lightbox-zoom-out')).toBeDisabled()
      expect(screen.getByTestId('lightbox-zoom-reset')).toBeDisabled()
      expect(screen.getByTestId('lightbox-zoom-in')).toBeEnabled()
    })

    it('enables ZoomOut and Reset once zoomed in', async () => {
      const user = userEvent.setup()
      renderLightbox()
      await user.click(screen.getByTestId('lightbox-zoom-in'))
      expect(screen.getByTestId('lightbox-zoom-out')).toBeEnabled()
      expect(screen.getByTestId('lightbox-zoom-reset')).toBeEnabled()
    })

    it('disables ZoomIn at the 400% maximum', () => {
      renderLightbox()
      for (let i = 0; i < 20; i++) fireEvent.keyDown(window, { key: '+' })
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(4)')
      expect(screen.getByTestId('lightbox-zoom-in')).toBeDisabled()
      expect(screen.getByTestId('lightbox-zoom-out')).toBeEnabled()
    })

    it('keyboard and on-screen controls stay in sync', async () => {
      const user = userEvent.setup()
      renderLightbox()
      fireEvent.keyDown(window, { key: '+' })
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(1.25)')
      await user.click(screen.getByTestId('lightbox-zoom-in'))
      expect(screen.getByTestId('lightbox-image').style.transform).toContain('scale(1.5)')
    })

    it('has no a11y violations with the zoom controls present', async () => {
      const { container } = renderLightboxContainer()
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })
})
