import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useReversalMessage } from '@/hooks/useReversalMessage'
import { registerActiveDraftFlush } from '@/lib/active-draft-flush'
import type { UndoResult } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import { useUndoStore, withoutStep } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

const { revertOps } = vi.hoisted(() => ({ revertOps: vi.fn() }))
vi.mock('@/lib/bindings', () => ({ commands: { revertOps } }))
vi.mock('@/lib/notify', () => ({
  notify: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    dismiss: vi.fn(),
    undo: vi.fn(() => 'message'),
  }),
}))

const REVERSAL = { device_id: 'D', seq: 9 }
const words = { undone: t('undo.undoneMessage'), failed: t('undo.undoFailedMessage') }
const write = (seq: number) =>
  useUndoStore.getState().onNewAction('PAGE', [{ device_id: 'D', seq }])

/** Say that one change was reverted; the *Undo* of that message. */
function said(): () => Promise<void> {
  const { result } = renderHook(() => useReversalMessage(vi.fn()))
  const results = [{ new_op_ref: REVERSAL }] as unknown as UndoResult[]
  result.current(t('history.revertSuccess', { count: 1 }), results, words)
  const press = vi.mocked(notify.undo).mock.lastCall?.[1]
  return () => act(async () => press?.())
}

beforeEach(() => {
  vi.clearAllMocks()
  revertOps.mockResolvedValue({ status: 'ok', data: [] })
  useUndoStore.setState({ pages: new Map(), viewStart: 0, passedOver: false })
})

describe('useReversalMessage', () => {
  it('takes the reversal back while nothing newer is written, also with older steps about', async () => {
    write(1)
    const undo = said()
    // Another view comes up, which is no change.
    useUndoStore.getState().beginView()
    expect(notify.dismiss).not.toHaveBeenCalled()

    await undo()
    expect(revertOps).toHaveBeenCalledExactlyOnceWith([REVERSAL])
    expect(notify).toHaveBeenCalledWith(words.undone, expect.anything())
  })

  it('goes once something newer is written, which its Undo would overwrite', async () => {
    write(1)
    const undo = said()
    write(2)
    expect(notify.dismiss).toHaveBeenCalledExactlyOnceWith('message')

    await undo()
    expect(revertOps).not.toHaveBeenCalled()
  })

  it('goes once something newer is changed that is no step of undo, as by another revert', async () => {
    said()
    await withoutStep(Promise.resolve())
    expect(notify.dismiss).toHaveBeenCalledExactlyOnceWith('message')
  })

  it('counts what is being typed as Undo is pressed', async () => {
    const undo = said()
    const unregister = registerActiveDraftFlush('BLOCK', () => Promise.resolve(write(2)))
    await undo()
    unregister()

    expect(revertOps).not.toHaveBeenCalled()
    expect(notify.error).toHaveBeenCalledExactlyOnceWith(words.failed)
  })

  it('waits for the save of a line just left, whose step comes with its answer', async () => {
    const undo = said()
    const recorded = holdUndo('PAGE')
    await undo()
    await act(async () => {
      write(2)
      recorded()
    })

    expect(revertOps).not.toHaveBeenCalled()
  })
})
