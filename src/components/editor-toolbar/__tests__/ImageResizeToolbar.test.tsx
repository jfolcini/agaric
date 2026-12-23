import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { t } from '@/lib/i18n'

// `ImageResizeToolbar` now calls `commands.setProperty`
// from `@/lib/bindings` directly instead of the hand-written wrapper.
const mockedSetProperty = vi.fn().mockResolvedValue({ status: 'ok', data: {} })
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      setProperty: (...args: unknown[]) => mockedSetProperty(...args),
    },
  }
})

import {
  DEFAULT_IMAGE_ALIGNMENT,
  type ImageAlignment,
  IMAGE_ALIGNMENTS,
  IMAGE_WIDTH_PRESET_VALUES,
  IMAGE_WIDTH_PRESETS,
  ImageResizeToolbar,
  snapToPreset,
} from '@/components/editor-toolbar/ImageResizeToolbar'

/**
 * Render helper so width-focused tests don't have to spell out the alignment
 * props every time. Pass overrides for whatever a test cares about.
 */
function renderToolbar(
  props: Partial<React.ComponentProps<typeof ImageResizeToolbar>> = {},
): ReturnType<typeof render> {
  return render(
    <ImageResizeToolbar
      blockId={props.blockId ?? 'B1'}
      currentWidth={props.currentWidth ?? '100'}
      onWidthChange={props.onWidthChange ?? vi.fn()}
      currentAlignment={props.currentAlignment ?? DEFAULT_IMAGE_ALIGNMENT}
      onAlignmentChange={props.onAlignmentChange ?? vi.fn()}
    />,
  )
}

describe('ImageResizeToolbar', () => {
  it('renders 4 preset buttons (25%, 50%, 75%, 100%)', () => {
    renderToolbar()

    expect(screen.getByTestId('image-resize-25')).toBeInTheDocument()
    expect(screen.getByTestId('image-resize-50')).toBeInTheDocument()
    expect(screen.getByTestId('image-resize-75')).toBeInTheDocument()
    expect(screen.getByTestId('image-resize-100')).toBeInTheDocument()
  })

  it('displays percentage text for each preset', () => {
    renderToolbar()

    expect(screen.getByText('25%')).toBeInTheDocument()
    expect(screen.getByText('50%')).toBeInTheDocument()
    expect(screen.getByText('75%')).toBeInTheDocument()
    expect(screen.getByText('100%')).toBeInTheDocument()
  })

  it('click fires onWidthChange with correct value', async () => {
    const user = userEvent.setup()
    const onWidthChange = vi.fn()
    renderToolbar({ onWidthChange })

    await user.click(screen.getByTestId('image-resize-50'))
    expect(onWidthChange).toHaveBeenCalledWith('50')
  })

  it('click calls setProperty with image_width', async () => {
    const user = userEvent.setup()
    renderToolbar()

    await user.click(screen.getByTestId('image-resize-25'))
    expect(mockedSetProperty).toHaveBeenCalledWith('B1', 'image_width', {
      value_text: '25',
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    })
  })

  // IPC error-path (AGENTS.md § Testing › Conventions / check-ipc-error-path.mjs). On a failed
  // `setProperty` save the toolbar reverts the optimistic width back to the
  // previous `currentWidth` and surfaces a `notify.error` toast (which
  // forwards to the globally-mocked sonner `toast.error`).
  it('reverts the width and shows an error toast when setProperty rejects', async () => {
    const user = userEvent.setup()
    const onWidthChange = vi.fn()
    mockedSetProperty.mockRejectedValueOnce(new Error('boom'))
    renderToolbar({ currentWidth: '100', onWidthChange })

    await user.click(screen.getByTestId('image-resize-25'))

    // Optimistic update fires first with the clicked preset...
    expect(onWidthChange).toHaveBeenNthCalledWith(1, '25')
    // ...then the rejection reverts back to the previous width and toasts.
    await waitFor(() => {
      expect(onWidthChange).toHaveBeenNthCalledWith(2, '100')
    })
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('imageResize.saveFailed'))
  })

  // Per-preset coverage: each width preset (25/50/75/100), when
  // clicked, must fire onWidthChange AND persist image_width with that exact
  // value — not just the 25/50 representatives the older tests exercised.
  it.each([...IMAGE_WIDTH_PRESETS])(
    'clicking the $value% preset updates width and persists image_width=$value',
    async (preset) => {
      const user = userEvent.setup()
      const onWidthChange = vi.fn()
      // Start from a different width so the click is always a real change.
      renderToolbar({ currentWidth: preset.value === '25' ? '100' : '25', onWidthChange })

      await user.click(screen.getByTestId(`image-resize-${preset.value}`))

      expect(onWidthChange).toHaveBeenCalledWith(preset.value)
      expect(mockedSetProperty).toHaveBeenCalledWith('B1', 'image_width', {
        value_text: preset.value,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      })
    },
  )

  it('checks the current width and the current alignment, each in its own named group', () => {
    const { rerender } = renderToolbar({ currentWidth: '25', currentAlignment: 'right' })
    const checked = (group: string) =>
      within(screen.getByRole('radiogroup', { name: t(group) }))
        .getAllByRole('radio', { checked: true })
        .map((radio) => radio.getAttribute('aria-label'))

    expect(checked('imageResize.toolbar')).toEqual([t('imageResize.small')])
    expect(checked('imageAlign.toolbar')).toEqual([t('imageAlign.right')])

    rerender(
      <ImageResizeToolbar
        blockId="B1"
        currentWidth="100"
        onWidthChange={vi.fn()}
        currentAlignment="left"
        onAlignmentChange={vi.fn()}
      />,
    )
    expect(checked('imageResize.toolbar')).toEqual([t('imageResize.full')])
    expect(checked('imageAlign.toolbar')).toEqual([t('imageAlign.left')])
  })

  it('pressing the current width again saves nothing', async () => {
    const user = userEvent.setup()
    const onWidthChange = vi.fn()
    mockedSetProperty.mockClear()
    renderToolbar({ currentWidth: '50', onWidthChange })

    await user.click(screen.getByTestId('image-resize-50'))
    expect(onWidthChange).not.toHaveBeenCalled()
    expect(mockedSetProperty).not.toHaveBeenCalled()
  })

  it('exports IMAGE_WIDTH_PRESETS with 4 entries', () => {
    expect(IMAGE_WIDTH_PRESETS).toHaveLength(4)
    expect(IMAGE_WIDTH_PRESETS.map((p) => p.value)).toEqual(['25', '50', '75', '100'])
  })

  // ---- #212 item 4: alignment ----

  it('renders three alignment buttons (left/center/right)', () => {
    renderToolbar()

    expect(screen.getByTestId('image-align-left')).toBeInTheDocument()
    expect(screen.getByTestId('image-align-center')).toBeInTheDocument()
    expect(screen.getByTestId('image-align-right')).toBeInTheDocument()
  })

  it('exports IMAGE_ALIGNMENTS with left/center/right and a center default', () => {
    expect(IMAGE_ALIGNMENTS.map((a) => a.value)).toEqual(['left', 'center', 'right'])
    expect(DEFAULT_IMAGE_ALIGNMENT).toBe('center')
  })

  it('clicking an alignment fires onAlignmentChange and persists image_alignment', async () => {
    const user = userEvent.setup()
    const onAlignmentChange = vi.fn()
    renderToolbar({ onAlignmentChange })

    await user.click(screen.getByTestId('image-align-left'))

    expect(onAlignmentChange).toHaveBeenCalledWith('left' as ImageAlignment)
    expect(mockedSetProperty).toHaveBeenCalledWith('B1', 'image_alignment', {
      value_text: 'left',
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    })
  })

  // Per-alignment coverage: each alignment (left/center/right), when
  // clicked, must fire onAlignmentChange AND persist image_alignment with that
  // exact value — the older test only exercised `left`.
  it.each([...IMAGE_ALIGNMENTS])(
    'clicking the $value alignment updates alignment and persists image_alignment=$value',
    async (align) => {
      const user = userEvent.setup()
      const onAlignmentChange = vi.fn()
      // Start from a different alignment so the click is always a real change.
      renderToolbar({
        currentAlignment: align.value === 'center' ? 'left' : 'center',
        onAlignmentChange,
      })

      await user.click(screen.getByTestId(`image-align-${align.value}`))

      expect(onAlignmentChange).toHaveBeenCalledWith(align.value as ImageAlignment)
      expect(mockedSetProperty).toHaveBeenCalledWith('B1', 'image_alignment', {
        value_text: align.value,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      })
    },
  )

  it('has no a11y violations', async () => {
    const { container } = renderToolbar()

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // ---- #294 item 6: drag-to-resize snapping ----

  describe('snapToPreset', () => {
    it('exposes the numeric preset values matching the labelled presets', () => {
      expect(IMAGE_WIDTH_PRESET_VALUES).toEqual([25, 50, 75, 100])
    })

    it('returns the exact preset when the value already matches', () => {
      expect(snapToPreset(25)).toBe('25')
      expect(snapToPreset(50)).toBe('50')
      expect(snapToPreset(75)).toBe('75')
      expect(snapToPreset(100)).toBe('100')
    })

    it('snaps an arbitrary percent to the nearest preset', () => {
      expect(snapToPreset(30)).toBe('25')
      expect(snapToPreset(40)).toBe('50')
      expect(snapToPreset(60)).toBe('50')
      expect(snapToPreset(70)).toBe('75')
      expect(snapToPreset(90)).toBe('100')
    })

    it('clamps below/above the preset range to the closest endpoint', () => {
      expect(snapToPreset(5)).toBe('25')
      expect(snapToPreset(140)).toBe('100')
    })

    it('resolves an exact tie to the smaller preset', () => {
      // 37.5 is equidistant from 25 and 50 — first-wins keeps the smaller one.
      expect(snapToPreset(37.5)).toBe('25')
    })
  })
})
