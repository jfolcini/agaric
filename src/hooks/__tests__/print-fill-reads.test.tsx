/**
 * A print waits for what the rows it fills in read. The rows show no sign of
 * these reads, so each call has to say so itself (`printWaitsFor`).
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { deferred, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { fetchAndCacheLinks } from '@/components/block-tree/use-block-link-resolve'
import { BatchAttachmentsProvider } from '@/hooks/useBatchAttachments'
import { BatchPropertiesProvider } from '@/hooks/useBatchPropertyRows'
import { readAttachment } from '@/lib/ipc-helpers'
import { fillPageForPrint } from '@/lib/print-fill'

const FRAMES_MS = 200

it.each<[command: string, read: () => unknown]>([
  [
    'list_attachments_batch',
    () => render(<BatchAttachmentsProvider blockIds={['B1']}>x</BatchAttachmentsProvider>),
  ],
  [
    'get_batch_properties',
    () => render(<BatchPropertiesProvider blockIds={['B1']}>x</BatchPropertiesProvider>),
  ],
  ['batch_resolve', () => fetchAndCacheLinks(new Set(['B1']), 'SPACE_1', () => false)],
  ['read_attachment', () => readAttachment('ATT_1')],
])('waits for %s', async (command, read) => {
  vi.useFakeTimers()
  const answer = deferred<unknown>()
  // The strict fallback fails any read but the row's own.
  vi.mocked(invoke).mockImplementation(mockInvokeCommands({ [command]: () => answer.promise }))
  const printed = vi.fn()

  read()
  void fillPageForPrint().then(printed)
  await act(() => vi.advanceTimersByTimeAsync(FRAMES_MS))
  expect(vi.mocked(invoke).mock.calls.map(([asked]) => asked)).toEqual([command])
  expect(printed).not.toHaveBeenCalled()

  answer.resolve(command === 'batch_resolve' ? [] : {})
  await act(() => vi.advanceTimersByTimeAsync(FRAMES_MS))
  expect(printed).toHaveBeenCalledOnce()
  vi.useRealTimers()
})
