/**
 * Tests for `FormattingToolbar/RefsAndBlocksGroup` — the popover-trigger
 * renderers (Format / Turn into / Table ops / Insert table).
 *
 * Pins two contracts against REAL Radix popovers (no popover mock):
 *  1. Trigger activation: keyboard Enter/Space (click with `detail === 0`)
 *     toggles the popover; right/middle-click pointerdown is inert.
 *  2. Focus preservation: the popovers must not auto-focus their content on
 *     open, and Escape-dismiss must not strand DOM focus outside the editor —
 *     the same guards the Format popover carries. These popovers anchor
 *     to a `PopoverAnchor` (no `PopoverTrigger`), so Radix's default
 *     onCloseAutoFocus would drop focus onto `document.body`.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import type React from 'react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  renderFormatButton,
  renderTablePickerButton,
  renderTableOpsButton,
  renderTurnIntoButton,
} from '@/components/FormattingToolbar/RefsAndBlocksGroup'
import { t } from '@/lib/i18n'

// Heavy popover children are irrelevant here — replace each with a single
// tabbable button so Radix's autofocus has a target to (wrongly) grab.
vi.mock('@/components/editor-toolbar/FormatMenu', () => ({
  FormatMenu: () => (
    <button type="button" data-testid="format-menu-item">
      format
    </button>
  ),
}))
vi.mock('@/components/editor-toolbar/TurnIntoMenu', () => ({
  TurnIntoMenu: () => (
    <button type="button" data-testid="turn-into-menu-item">
      turn
    </button>
  ),
}))
vi.mock('@/components/TableOpsSelector', () => ({
  TableOpsSelector: () => (
    <button type="button" data-testid="table-ops-item">
      ops
    </button>
  ),
}))
vi.mock('@/components/editor-toolbar/TablePicker', () => ({
  TablePicker: () => (
    <button type="button" data-testid="table-picker-item">
      pick
    </button>
  ),
}))

vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  // Says whether a press-and-hold opens it: `PopoverAnchor` overrides a
  // trigger's `data-slot`, so that is how these show they are IconButtons.
  Tooltip: ({
    children,
    openOnLongPress,
  }: {
    children: React.ReactNode
    openOnLongPress?: boolean
  }) => (
    <span data-testid="tooltip" data-open-on-long-press={openOnLongPress ? 'true' : undefined}>
      {children}
    </span>
  ),
  TooltipTrigger: ({ children }: { children: React.ReactNode; asChild?: boolean }) => (
    <>{children}</>
  ),
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <span data-testid="tooltip-content">{children}</span>
  ),
}))

const editor = {
  view: { focus: vi.fn(), hasFocus: () => document.activeElement?.tagName === 'INPUT' },
} as unknown as Editor

type Renderer = (props: {
  editor: Editor
  mode: 'inline'
  t: (key: string) => string
  open: boolean
  setOpen: (next: boolean | ((prev: boolean) => boolean)) => void
  onOverflowClose: () => void
}) => React.ReactElement

/**
 * Controlled harness: an editor-stand-in input plus the popover trigger under
 * test, so open/close cycles run against real Radix focus management.
 */
function Harness({
  renderButton,
  initialOpen = false,
}: {
  renderButton: Renderer
  initialOpen?: boolean
}) {
  const [open, setOpen] = useState(initialOpen)
  return (
    <div>
      <input data-testid="editor-stand-in" aria-label="editor" />
      {renderButton({ editor, mode: 'inline', t, open, setOpen, onOverflowClose: vi.fn() })}
    </div>
  )
}

interface Surface {
  name: string
  renderButton: Renderer
  triggerLabel: string
  contentTestId: string
}

const surfaces: Surface[] = [
  {
    name: 'Turn into',
    renderButton: (props) => renderTurnIntoButton(props),
    triggerLabel: 'toolbar.turnInto',
    contentTestId: 'turn-into-menu-item',
  },
  {
    name: 'Table ops',
    renderButton: (props) => renderTableOpsButton(props),
    triggerLabel: 'toolbar.tableOps',
    contentTestId: 'table-ops-item',
  },
  {
    name: 'Insert table',
    renderButton: (props) => renderTablePickerButton(props),
    triggerLabel: 'toolbar.insertTable',
    contentTestId: 'table-picker-item',
  },
  {
    name: 'Format',
    renderButton: (props) => renderFormatButton(props),
    triggerLabel: 'toolbar.format',
    contentTestId: 'format-menu-item',
  },
]

describe('RefsAndBlocksGroup popover triggers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  afterEach(() => {
    delete document.documentElement.dataset['pointer']
  })

  describe.each(surfaces)(
    '$name trigger activation',
    ({ renderButton, triggerLabel, contentTestId }) => {
      it('opens the popover on a keyboard-generated click (detail === 0)', async () => {
        render(<Harness renderButton={renderButton} />)
        const trigger = screen.getByRole('button', { name: t(triggerLabel) })
        fireEvent.click(trigger, { detail: 0 })
        expect(await screen.findByTestId(contentTestId)).toBeInTheDocument()
      })

      it('ignores right-click and middle-click pointerdown', () => {
        render(<Harness renderButton={renderButton} />)
        const trigger = screen.getByRole('button', { name: t(triggerLabel) })
        fireEvent.pointerDown(trigger, { button: 2 })
        fireEvent.pointerDown(trigger, { button: 1 })
        expect(screen.queryByTestId(contentTestId)).not.toBeInTheDocument()
      })

      it('toggles on primary pointerdown without double-firing through the trailing click', () => {
        render(<Harness renderButton={renderButton} />)
        const trigger = screen.getByRole('button', { name: t(triggerLabel) })
        fireEvent.pointerDown(trigger, { button: 0 })
        // The browser still delivers a click after pointerdown — the popover
        // must stay open (not toggle shut again).
        fireEvent.click(trigger, { detail: 1 })
        expect(screen.getByTestId(contentTestId)).toBeInTheDocument()
      })
    },
  )

  // The icon-only triggers are IconButtons, so a touch press-and-hold
  // shows the tooltip; Table ops names itself on its face and has no tooltip.
  it.each([
    ['toolbar.turnInto', 'toolbar.turnIntoTip', renderTurnIntoButton],
    ['toolbar.insertTable', 'toolbar.insertTableTip', renderTablePickerButton],
    ['toolbar.format', 'toolbar.formatTip', renderFormatButton],
  ] as const)('the %s trigger is an IconButton with its tooltip', (label, tip, renderButton) => {
    render(<Harness renderButton={(props) => renderButton(props)} />)
    const tooltip = screen.getByTestId('tooltip')
    expect(tooltip).toHaveAttribute('data-open-on-long-press', 'true')
    expect(within(tooltip).getByRole('button', { name: t(label) })).toBeInTheDocument()
    expect(within(tooltip).getByTestId('tooltip-content')).toHaveTextContent(t(tip))
  })

  it('the Table ops trigger, which shows its name, has no tooltip', () => {
    render(<Harness renderButton={(props) => renderTableOpsButton(props)} />)
    expect(screen.getByRole('button', { name: t('toolbar.tableOps') })).toHaveTextContent(
      t('toolbar.tableOps'),
    )
    expect(screen.queryByTestId('tooltip')).not.toBeInTheDocument()
  })

  describe.each(surfaces)(
    '$name focus preservation (#1958 guards)',
    ({ renderButton, triggerLabel, contentTestId }) => {
      it('does not steal DOM focus from the editor when a press opens it', async () => {
        document.documentElement.dataset['pointer'] = ''
        render(<Harness renderButton={renderButton} />)
        const editorStandIn = screen.getByTestId('editor-stand-in')
        act(() => {
          editorStandIn.focus()
        })
        const trigger = screen.getByRole('button', { name: t(triggerLabel) })
        fireEvent.pointerDown(trigger, { button: 0 })
        expect(await screen.findByTestId(contentTestId)).toBeInTheDocument()
        // Radix's default onOpenAutoFocus would move focus into the popover.
        expect(document.activeElement).toBe(editorStandIn)
        // An input method's words have the arrows first.
        expect(fireEvent.keyDown(editorStandIn, { key: 'ArrowDown', isComposing: true })).toBe(true)
        // The next arrow key goes to the rows, not to the caret.
        expect(fireEvent.keyDown(editorStandIn, { key: 'ArrowDown' })).toBe(false)
        expect(screen.getByTestId(contentTestId)).toHaveFocus()
      })

      it('takes the focus when a key opens it', async () => {
        render(<Harness renderButton={renderButton} />)
        act(() => screen.getByTestId('editor-stand-in').focus())
        fireEvent.click(screen.getByRole('button', { name: t(triggerLabel) }), { detail: 0 })
        await waitFor(() => expect(screen.getByTestId(contentTestId)).toHaveFocus())
      })

      it('does not strand focus on <body> after Escape-dismiss', async () => {
        document.documentElement.dataset['pointer'] = ''
        render(<Harness renderButton={renderButton} />)
        const editorStandIn = screen.getByTestId('editor-stand-in')
        act(() => {
          editorStandIn.focus()
        })
        fireEvent.pointerDown(screen.getByRole('button', { name: t(triggerLabel) }), { button: 0 })
        expect(await screen.findByTestId(contentTestId)).toBeInTheDocument()
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
        await waitFor(() => {
          expect(screen.queryByTestId(contentTestId)).not.toBeInTheDocument()
        })
        // Radix's default onCloseAutoFocus has no trigger to restore to (these
        // popovers use PopoverAnchor), so without the guard focus lands on body.
        expect(document.activeElement).toBe(editorStandIn)
      })
    },
  )

  it('has no a11y violations with the Turn into popover open', async () => {
    const { container } = render(
      <Harness renderButton={(props) => renderTurnIntoButton(props)} initialOpen />,
    )
    await waitFor(
      async () => {
        expect(await axe(container)).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })
})
