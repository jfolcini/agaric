/**
 * Tests for EmojiPickerDialog's Dialog and mobile Sheet shells.
 *
 * The picker used to hand-roll `max-h-[80dvh]` because `SheetContent`
 * carried no cap of its own. The cap now lives in the primitive, so this
 * call site must inherit it rather than restate a divergent value.
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { EmojiPickerDialog } from '@/components/EmojiPicker/EmojiPickerDialog'
import { EDITOR_PORTAL_SELECTOR } from '@/editor/editor-portal'

vi.mock('@/components/EmojiPicker/EmojiPicker', () => ({
  EmojiPicker: () => <div data-testid="emoji-picker" />,
}))

const viewport = vi.hoisted(() => ({ mobile: true }))
vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: () => viewport.mobile,
}))

describe('EmojiPickerDialog', () => {
  beforeEach(() => {
    viewport.mobile = true
  })

  // Opened from a block, the pick inserts at the roving editor's caret: focus
  // landing in the picker must read as an editor portal to `useEditorBlur`, or
  // the editor unmounts and the emoji goes into an editor holding no block.
  it.each([
    ['dialog', false],
    ['sheet', true],
  ])('the %s is an editor portal', (_shell, mobile) => {
    viewport.mobile = mobile
    render(<EmojiPickerDialog open onOpenChange={vi.fn()} onSelect={vi.fn()} />)

    expect(screen.getByTestId('emoji-picker').closest(EDITOR_PORTAL_SELECTOR)).toBe(
      screen.getByRole('dialog'),
    )
  })

  // Mounted closed, as the page header and Markdown mode mount it, and opened twice from
  // different places: each close gives the focus back to the place that opening came from.
  it.each([
    ['dialog', false],
    ['sheet', true],
  ])('the %s gives the focus back to what had it at each opening', async (_shell, mobile) => {
    viewport.mobile = mobile
    const user = userEvent.setup()
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <textarea aria-label="Title" onKeyDown={() => setOpen(true)} />
          <textarea aria-label="Body" onKeyDown={() => setOpen(true)} />
          <EmojiPickerDialog open={open} onOpenChange={setOpen} onSelect={vi.fn()} />
        </>
      )
    }
    render(<Harness />)

    for (const name of ['Title', 'Body']) {
      const field = screen.getByRole('textbox', { name })
      await user.click(field)
      await user.keyboard('e')
      expect(await screen.findByRole('dialog')).toContainElement(
        document.activeElement as HTMLElement,
      )
      await user.keyboard('{Escape}')
      await waitFor(() => expect(field).toHaveFocus())
    }
  })

  it.each([
    ['dialog', false],
    ['sheet', true],
  ])('the %s leaves the focus where onClosed put it', async (_shell, mobile) => {
    viewport.mobile = mobile
    const user = userEvent.setup()
    function Harness() {
      const [open, setOpen] = useState(false)
      const title = useRef<HTMLInputElement>(null)
      return (
        <>
          <input ref={title} aria-label="Title" />
          <button type="button" onClick={() => setOpen(true)}>
            Pick
          </button>
          <EmojiPickerDialog
            open={open}
            onOpenChange={setOpen}
            onSelect={vi.fn()}
            onClosed={() => title.current?.focus()}
          />
        </>
      )
    }
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Pick' }))
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveFocus()
  })

  it('inherits the shared mobile sheet cap without a local height override', () => {
    render(<EmojiPickerDialog open onOpenChange={vi.fn()} onSelect={vi.fn()} />)

    const sheet = screen.getByRole('dialog')
    expect(sheet).toHaveClass('max-h-[calc(100dvh-var(--phone-header-h)-var(--safe-area-top))]')
    expect(sheet).not.toHaveClass('max-h-[80dvh]')
  })

  it('has no axe violations', async () => {
    const { baseElement } = render(
      <EmojiPickerDialog open onOpenChange={vi.fn()} onSelect={vi.fn()} />,
    )

    const results = await axe(baseElement, { rules: { region: { enabled: false } } })
    expect(results).toHaveNoViolations()
  })
})
