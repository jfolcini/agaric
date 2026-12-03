/**
 * The shared, refcounted object URLs for attachment bytes: one read per entry,
 * no revoke while held, a bounded idle set evicted least recently released
 * first, no cached failure, and deletes and invalidations that drop entries.
 */

import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'

import { recordAttachmentInvalidation } from '@/lib/attachment-invalidation'
import {
  _resetAttachmentObjectUrlsForTest,
  acquireAttachmentObjectUrl,
  dropAttachmentObjectUrls,
  MAX_IDLE_ATTACHMENT_OBJECT_URLS,
  peekAttachmentObjectUrl,
} from '@/lib/attachment-object-urls'

const mockReadAttachment = vi.hoisted(() => vi.fn())
vi.mock('@/lib/ipc-helpers', () => ({
  readAttachment: (...args: unknown[]) => mockReadAttachment(...args),
}))

/** Let the idle trim, queued as a microtask on release, run. */
const afterRelease = () => Promise.resolve()

describe('attachment object URLs', () => {
  let createObjectURL: MockInstance<typeof URL.createObjectURL>
  let revokeObjectURL: MockInstance<typeof URL.revokeObjectURL>

  beforeEach(() => {
    _resetAttachmentObjectUrlsForTest()
    mockReadAttachment.mockReset()
    mockReadAttachment.mockResolvedValue(new Uint8Array([1, 2, 3]))
    let made = 0
    createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:t/${++made}`)
    revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  })

  afterEach(() => {
    createObjectURL.mockRestore()
    revokeObjectURL.mockRestore()
  })

  it('reads once for concurrent holders of the same attachment', async () => {
    const first = acquireAttachmentObjectUrl('A', '')
    const second = acquireAttachmentObjectUrl('A', '')

    expect(await first.ready).toBe('blob:t/1')
    expect(await second.ready).toBe('blob:t/1')
    expect(mockReadAttachment).toHaveBeenCalledTimes(1)
    expect(mockReadAttachment).toHaveBeenCalledWith('A')
  })

  it('hands a released URL to the next holder without reading or revoking', async () => {
    const first = acquireAttachmentObjectUrl('A', '')
    await first.ready
    first.release()
    await afterRelease()

    expect(peekAttachmentObjectUrl('A', '')).toBe('blob:t/1')
    const second = acquireAttachmentObjectUrl('A', '')
    expect(await second.ready).toBe('blob:t/1')
    expect(mockReadAttachment).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).not.toHaveBeenCalled()
  })

  it('peeks nothing before the bytes arrive', async () => {
    const lease = acquireAttachmentObjectUrl('A', '')
    expect(peekAttachmentObjectUrl('A', '')).toBeNull()
    await lease.ready
    expect(peekAttachmentObjectUrl('A', '')).toBe('blob:t/1')
  })

  it('keeps an entry per blob type, so a typed blob is never replaced by an untyped one', async () => {
    const untyped = acquireAttachmentObjectUrl('A', '')
    const svg = acquireAttachmentObjectUrl('A', 'image/svg+xml')

    expect(await untyped.ready).toBe('blob:t/1')
    expect(await svg.ready).toBe('blob:t/2')
    expect(mockReadAttachment).toHaveBeenCalledTimes(2)
    const blobTypes = createObjectURL.mock.calls.map(([blob]) => (blob as Blob).type)
    expect(blobTypes).toEqual(['', 'image/svg+xml'])
  })

  it('evicts the least recently released idle entry past the bound, never a held one', async () => {
    const held = acquireAttachmentObjectUrl('HELD', '')
    const heldUrl = await held.ready
    const ids = Array.from({ length: MAX_IDLE_ATTACHMENT_OBJECT_URLS + 1 }, (_, i) => `ID${i}`)
    const leases = ids.map((id) => acquireAttachmentObjectUrl(id, ''))
    const urls = await Promise.all(leases.map((lease) => lease.ready))

    // Released last to first: the last id goes idle first.
    for (const lease of leases.toReversed()) lease.release()
    await afterRelease()

    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith(urls.at(-1))
    expect(peekAttachmentObjectUrl(`ID${MAX_IDLE_ATTACHMENT_OBJECT_URLS}`, '')).toBeNull()
    expect(peekAttachmentObjectUrl('ID0', '')).toBe(urls[0])
    expect(peekAttachmentObjectUrl('HELD', '')).toBe(heldUrl)
  })

  it('evicts only after the current task, so images remounted in one commit keep their URLs', async () => {
    const ids = Array.from({ length: MAX_IDLE_ATTACHMENT_OBJECT_URLS + 1 }, (_, i) => `ID${i}`)
    const leases = ids.map((id) => acquireAttachmentObjectUrl(id, ''))
    const urls = await Promise.all(leases.map((lease) => lease.ready))

    for (const lease of leases) lease.release()
    const remounted = ids.map((id) => acquireAttachmentObjectUrl(id, ''))
    await afterRelease()

    expect(await Promise.all(remounted.map((lease) => lease.ready))).toEqual(urls)
    expect(mockReadAttachment).toHaveBeenCalledTimes(ids.length)
    expect(revokeObjectURL).not.toHaveBeenCalled()
  })

  it('does not cache a failed read: the next holder reads again', async () => {
    mockReadAttachment.mockRejectedValueOnce(new Error('not synced yet'))
    const failed = acquireAttachmentObjectUrl('A', '')
    await expect(failed.ready).rejects.toThrow('not synced yet')
    failed.release()

    const retry = acquireAttachmentObjectUrl('A', '')
    expect(await retry.ready).toBe('blob:t/1')
    expect(mockReadAttachment).toHaveBeenCalledTimes(2)
  })

  it('revokes an idle entry on delete, and the next holder reads again', async () => {
    const lease = acquireAttachmentObjectUrl('A', '')
    await lease.ready
    lease.release()

    dropAttachmentObjectUrls('A')

    expect(revokeObjectURL).toHaveBeenCalledWith('blob:t/1')
    expect(peekAttachmentObjectUrl('A', '')).toBeNull()
    expect(await acquireAttachmentObjectUrl('A', '').ready).toBe('blob:t/2')
    expect(mockReadAttachment).toHaveBeenCalledTimes(2)
  })

  it('keeps a held entry alive through a delete until its last holder releases it', async () => {
    const lease = acquireAttachmentObjectUrl('A', '')
    await lease.ready

    dropAttachmentObjectUrls('A')

    expect(revokeObjectURL).not.toHaveBeenCalled()
    expect(await acquireAttachmentObjectUrl('A', '').ready).toBe('blob:t/2')
    expect(mockReadAttachment).toHaveBeenCalledTimes(2)
    lease.release()
    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:t/1')
  })

  it('drops the idle entries on an invalidation and keeps the held ones', async () => {
    const idle = acquireAttachmentObjectUrl('IDLE', '')
    await idle.ready
    idle.release()
    const held = acquireAttachmentObjectUrl('HELD', '')
    await held.ready

    recordAttachmentInvalidation()

    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:t/1')
    expect(peekAttachmentObjectUrl('IDLE', '')).toBeNull()
    expect(peekAttachmentObjectUrl('HELD', '')).toBe('blob:t/2')
  })
})
