/**
 * Object URLs for attachment bytes, one per attachment shared by every image
 * that shows it.
 *
 * The roving editor swaps a block between its static render and its editor node
 * view on every focus and blur, and the block tree unmounts rows scrolled out of
 * view. A URL made per mount read the whole file over IPC again each time and
 * showed the image's placeholder until it arrived. An attachment's bytes never
 * change under its id (ids are never reused; a rename changes only the
 * filename), so an entry needs no content invalidation: each mounted image holds
 * a lease, and an entry no one holds stays idle for the next mount until the
 * idle set outgrows its bound.
 *
 * Entries are keyed by id and blob type: an `<img>` draws an SVG blob only when
 * the blob says `image/svg+xml`, so the inline renderer's untyped blob must not
 * stand in for the attachment list's typed one.
 */

import { subscribeToAttachmentInvalidation } from '@/lib/attachment-invalidation'
import { bytesToBlob } from '@/lib/attachment-utils'
import { readAttachment } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'

/**
 * An idle entry keeps its bytes in memory: enough for the images of a screen or
 * two scrolled away and back, few enough that a long page of screenshots does
 * not pin them all.
 */
export const MAX_IDLE_ATTACHMENT_OBJECT_URLS = 24

interface Entry {
  readonly key: string
  readonly id: string
  holders: number
  /** `null` until the read resolves, and again once revoked. */
  url: string | null
  readonly ready: Promise<string>
}

export interface AttachmentObjectUrlLease {
  /** Resolves to the object URL, valid until `release`; rejects when the read fails. */
  readonly ready: Promise<string>
  readonly release: () => void
}

const entries = new Map<string, Entry>()
/** Entries no one holds, least recently released first. */
const idle = new Set<Entry>()

function keyOf(id: string, mimeType: string): string {
  return `${id} ${mimeType}`
}

/** Revoke an entry's URL once nothing can show it: no holder, and gone from the map. */
function revokeIfOrphaned(entry: Entry): void {
  if (entry.holders > 0 || entries.get(entry.key) === entry || entry.url === null) return
  URL.revokeObjectURL(entry.url)
  entry.url = null
}

/** Take an entry out of the map, so the next acquire reads the bytes again. */
function forget(entry: Entry): void {
  idle.delete(entry)
  if (entries.get(entry.key) === entry) entries.delete(entry.key)
  revokeIfOrphaned(entry)
}

// Deferred, so that an image unmounting and its successor mounting in the same
// commit hand the entry over before an eviction can revoke the URL the new
// image already rendered.
function trimIdle(): void {
  for (const entry of idle) {
    if (idle.size <= MAX_IDLE_ATTACHMENT_OBJECT_URLS) return
    forget(entry)
  }
}

function load(id: string, mimeType: string): Entry {
  const ready = readAttachment(id).then(
    (bytes) => {
      const url = URL.createObjectURL(bytesToBlob(bytes, mimeType))
      entry.url = url
      revokeIfOrphaned(entry)
      return url
    },
    (err: unknown) => {
      logger.warn('attachment-object-urls', 'read attachment bytes failed', { id }, err)
      forget(entry)
      throw err
    },
  )
  const entry: Entry = { key: keyOf(id, mimeType), id, holders: 0, url: null, ready }
  return entry
}

function release(entry: Entry): void {
  entry.holders -= 1
  if (entry.holders > 0) return
  if (entries.get(entry.key) !== entry) {
    revokeIfOrphaned(entry)
    return
  }
  idle.add(entry)
  queueMicrotask(trimIdle)
}

/**
 * Hold the object URL for an attachment's bytes as a blob of `mimeType` (`''`
 * for an untyped blob), reading the bytes only when no entry has them yet.
 */
export function acquireAttachmentObjectUrl(id: string, mimeType: string): AttachmentObjectUrlLease {
  const key = keyOf(id, mimeType)
  let entry = entries.get(key)
  if (entry === undefined) {
    entry = load(id, mimeType)
    entries.set(key, entry)
  }
  entry.holders += 1
  idle.delete(entry)
  const held = entry
  return { ready: held.ready, release: () => release(held) }
}

/** The URL an entry already has, for a mount to show in its first render. */
export function peekAttachmentObjectUrl(id: string, mimeType: string): string | null {
  return entries.get(keyOf(id, mimeType))?.url ?? null
}

/**
 * Forget a deleted attachment: an idle entry is revoked now, a held one when its
 * last holder lets go, and the next mount reads again.
 */
export function dropAttachmentObjectUrls(id: string): void {
  for (const entry of entries.values()) {
    if (entry.id === id) forget(entry)
  }
}

// A revert or a restore can delete an attachment behind the app's back.
// Subscribed at import: only a test reset clears these subscribers, in files
// that render no image.
subscribeToAttachmentInvalidation(() => {
  for (const entry of idle) forget(entry)
})

/** Test-only reset. Imported directly by tests; not part of the public surface. */
export function _resetAttachmentObjectUrlsForTest(): void {
  entries.clear()
  idle.clear()
}
