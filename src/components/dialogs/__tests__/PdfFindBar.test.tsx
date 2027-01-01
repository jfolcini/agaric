/**
 * PdfFindBar: what it asks pdf.js's find controller over the event bus, and the count it shows.
 * That pdf.js finds and marks the words is `e2e/pdf-viewer-keys.spec.ts`'s.
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { EventBus } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import { createRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { PdfFindBar } from '@/components/dialogs/PdfFindBar'
import { t } from '@/lib/i18n'

type Listener = (evt: object) => void

function fakeBus() {
  const listeners = new Map<string, Set<Listener>>()
  return {
    on: (name: string, cb: Listener) => {
      listeners.set(name, (listeners.get(name) ?? new Set()).add(cb))
    },
    off: (name: string, cb: Listener) => {
      listeners.get(name)?.delete(cb)
    },
    dispatch: vi.fn(),
    report: (name: string, current: number, total: number) =>
      act(() => {
        for (const cb of listeners.get(name) ?? []) cb({ matchesCount: { current, total } })
      }),
  }
}

let bus: ReturnType<typeof fakeBus>
const onClose = vi.fn()
const asked = () => bus.dispatch.mock.lastCall
const field = () => screen.getByRole('textbox', { name: t('pdfViewer.find') })

function mount() {
  return render(
    <PdfFindBar
      eventBusRef={{ current: bus as unknown as EventBus }}
      inputRef={createRef()}
      onClose={onClose}
    />,
  )
}

beforeEach(() => {
  bus = fakeBus()
  onClose.mockClear()
})

describe('PdfFindBar', () => {
  it('starts a search as you type, and goes on with Enter, Shift+Enter, F3 and the buttons', async () => {
    const user = userEvent.setup()
    mount()
    await user.type(field(), 'ab')
    expect(asked()).toEqual(['find', expect.objectContaining({ type: '', query: 'ab' })])
    bus.report('updatefindmatchescount', 1, 2)

    const again = (findPrevious: boolean) => [
      'find',
      expect.objectContaining({ type: 'again', query: 'ab', findPrevious }),
    ]
    const steps: Array<[() => unknown, boolean]> = [
      [() => user.keyboard('{Enter}'), false],
      [() => user.keyboard('{Shift>}{Enter}{/Shift}'), true],
      [() => fireEvent.keyDown(field(), { key: 'F3' }), false],
      [() => fireEvent.keyDown(field(), { key: 'F3', shiftKey: true }), true],
      [() => user.click(screen.getByRole('button', { name: t('findInPage.nextMatch') })), false],
      [() => user.click(screen.getByRole('button', { name: t('findInPage.previousMatch') })), true],
    ]
    for (const [step, previous] of steps) {
      bus.dispatch.mockClear()
      await step()
      expect(bus.dispatch.mock.calls).toEqual([again(previous)])
    }
  })

  it('shows the count of both reports', () => {
    mount()
    expect(screen.getByTestId('pdf-find-counter')).toHaveTextContent('0 of 0')
    bus.report('updatefindmatchescount', 1, 4)
    expect(screen.getByTestId('pdf-find-counter')).toHaveTextContent('1 of 4')
    bus.report('updatefindcontrolstate', 2, 4)
    expect(screen.getByTestId('pdf-find-counter')).toHaveTextContent('2 of 4')
  })

  it('takes the marks off the pages when it goes', async () => {
    const { unmount } = mount()
    await userEvent.click(screen.getByRole('button', { name: t('pdfViewer.closeFind') }))
    expect(onClose).toHaveBeenCalledOnce()
    unmount()
    expect(asked()?.[0]).toBe('findbarclose')
  })

  it('has no a11y violations', async () => {
    const { container } = mount()
    expect(await axe(container)).toHaveNoViolations()
  })
})
