import { useEffect, useState } from 'react'

import { acquireAttachmentObjectUrl, peekAttachmentObjectUrl } from '@/lib/attachment-object-urls'

export interface AttachmentObjectUrl {
  /** `null` while the bytes load, after a failed read, and for no attachment. */
  url: string | null
  error: boolean
}

interface Settled extends AttachmentObjectUrl {
  id: string
  mimeType: string
}

/**
 * The shared object URL for attachment `id` as a blob of `mimeType`
 * (`attachment-object-urls`), held while the caller stays mounted. A URL that
 * another image holds or left idle shows in the first render, so a remount draws
 * no placeholder; otherwise the bytes are read once `canRead` holds. A null `id`
 * is inert.
 */
export function useAttachmentObjectUrl(
  id: string | null,
  mimeType: string,
  canRead = true,
): AttachmentObjectUrl {
  const cached = id === null ? null : peekAttachmentObjectUrl(id, mimeType)
  const holds = id !== null && (canRead || cached !== null)
  const [settled, setSettled] = useState<Settled | null>(null)

  useEffect(() => {
    if (id === null || !holds) return
    const lease = acquireAttachmentObjectUrl(id, mimeType)
    let current = true
    lease.ready.then(
      (url) => {
        if (current) setSettled({ id, mimeType, url, error: false })
      },
      () => {
        if (current) setSettled({ id, mimeType, url: null, error: true })
      },
    )
    return () => {
      current = false
      lease.release()
    }
  }, [id, mimeType, holds])

  if (id === null) return { url: null, error: false }
  if (settled?.id === id && settled.mimeType === mimeType) {
    return { url: settled.url, error: settled.error }
  }
  return { url: cached, error: false }
}
