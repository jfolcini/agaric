/**
 * TemplatePicker — `/template`'s list. The focus path that keeps the roving
 * editor mounted, and the place at the caret, show only in a browser:
 * `e2e/templates.spec.ts`.
 */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { TemplatePicker } from '@/components/block-tree/TemplatePicker'
import { EDITOR_PORTAL_SELECTOR } from '@/editor/editor-portal'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { t } from '@/lib/i18n'
import { overlayBackHandler } from '@/stores/back-handlers'
import { useNavigationStore } from '@/stores/navigation'

vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: vi.fn(() => false) }))

const templatePages = [
  { id: 'T1', content: 'Meeting Notes', preview: 'Agenda, notes, action items' },
  { id: 'T2', content: 'Weekly Review', preview: null },
  { id: 'T3', content: '', preview: 'Empty title template' },
]

const focusEditor = vi.fn()
const editor = {
  isDestroyed: false,
  state: { selection: { from: 1 } },
  view: { coordsAtPos: () => ({ left: 0, right: 0, top: 0, bottom: 16 }) },
  commands: { focus: focusEditor },
} as never

const onSelect = vi.fn<(templatePageId: string) => void>()
const onClose = vi.fn<() => void>()

const picker = () => (
  <TemplatePicker
    editor={editor}
    templatePages={templatePages}
    onSelect={onSelect}
    onClose={onClose}
  />
)

const field = () => screen.getByRole('combobox')
const rows = () => screen.getAllByRole('option')
const chosen = () => screen.getByRole('option', { selected: true })
const manageRow = () => screen.getByRole('option', { name: t('slash.manageTemplates') })

describe('TemplatePicker', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(usePhoneLayout).mockReturnValue(false)
  })

  it('lists the templates with their previews, and Manage templates last', () => {
    render(picker())

    expect(rows().map((row) => row.textContent)).toEqual([
      'Meeting NotesAgenda, notes, action items',
      'Weekly Review',
      'UntitledEmpty title template',
      t('slash.manageTemplates'),
    ])
    expect(screen.queryByText(t('templates.noSearchResults'))).not.toBeInTheDocument()
  })

  it('typing a name and Enter picks that template', async () => {
    const user = userEvent.setup()
    render(picker())
    expect(field()).toHaveFocus()

    await user.keyboard('week')
    expect(chosen()).toHaveTextContent('Weekly Review')
    await user.keyboard('{Enter}')

    expect(onSelect.mock.calls).toEqual([['T2']])
  })

  it('a text that names no template says so, and leaves the way to the Templates view', async () => {
    const user = userEvent.setup()
    render(picker())

    await user.keyboard('zebra')
    expect(screen.getByText(t('templates.noSearchResults'))).toBeInTheDocument()
    expect(rows()).toEqual([manageRow()])
    expect(chosen()).toBe(manageRow())

    await user.clear(field())
    expect(rows()).toHaveLength(4)
    expect(chosen()).toHaveTextContent('Meeting Notes')
  })

  it('the arrows, Home and End move through the rows, wrapping, with the focus in the field', async () => {
    const user = userEvent.setup()
    render(picker())
    expect(chosen()).toBe(rows()[0])

    await user.keyboard('{ArrowDown}')
    expect(chosen()).toBe(rows()[1])
    await user.keyboard('{End}')
    expect(chosen()).toBe(manageRow())
    await user.keyboard('{ArrowDown}')
    expect(chosen()).toBe(rows()[0])
    await user.keyboard('{ArrowUp}')
    expect(chosen()).toBe(manageRow())
    await user.keyboard('{Home}')
    expect(chosen()).toBe(rows()[0])
    expect(field()).toHaveFocus()
  })

  it('a click picks a template', async () => {
    const user = userEvent.setup()
    render(picker())
    await user.click(screen.getByText('Meeting Notes'))
    expect(onSelect.mock.calls).toEqual([['T1']])
  })

  it('ends with the way to the Templates view', async () => {
    const user = userEvent.setup()
    useNavigationStore.setState({ currentView: 'journal' })
    render(picker())

    await user.click(manageRow())

    expect(useNavigationStore.getState().currentView).toBe('templates')
    expect(onClose).toHaveBeenCalledOnce()
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('Escape closes it', async () => {
    const user = userEvent.setup()
    render(picker())
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a click outside closes it, and nothing outside takes one', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    render(
      <>
        <p>Outside</p>
        {picker()}
      </>,
    )
    expect(document.body.style.pointerEvents).toBe('none')
    await user.click(screen.getByText('Outside'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes on Android’s Back', () => {
    render(picker())
    expect(overlayBackHandler()).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('gives the editor the focus as it goes, unless something else has it', async () => {
    const ui = (open: boolean) => (
      <>
        <button type="button">Other</button>
        {open && picker()}
      </>
    )
    const { rerender } = render(ui(true))
    // Radix gives the focus back a task after the picker goes.
    const settled = () => new Promise((resolve) => setTimeout(resolve))
    await settled()
    focusEditor.mockClear()
    rerender(ui(false))
    await settled()
    expect(focusEditor).toHaveBeenCalledTimes(1)

    rerender(ui(true))
    rerender(ui(false))
    screen.getByRole('button', { name: 'Other' }).focus()
    await settled()
    expect(focusEditor).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])(
    'is an editor portal with no a11y violation (phone: %s)',
    async (phone) => {
      vi.mocked(usePhoneLayout).mockReturnValue(phone)
      render(picker())
      const dialog = screen.getByRole('dialog', { name: t('slash.templatePicker') })
      expect(dialog.closest(EDITOR_PORTAL_SELECTOR)).not.toBeNull()
      expect(await axe(document.body)).toHaveNoViolations()
    },
  )
})
