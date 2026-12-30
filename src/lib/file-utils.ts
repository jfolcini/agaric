import { formatBytes } from '@/lib/format'
import { logger } from '@/lib/logger'

/** Simple extension-based MIME type guesser for attachment uploads. */
export function guessMimeType(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() || ''
  const mimeMap: Record<string, string> = {
    // Images
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    webp: 'image/webp',
    // Documents
    pdf: 'application/pdf',
    txt: 'text/plain',
    md: 'text/markdown',
    json: 'application/json',
    html: 'text/html',
    css: 'text/css',
    js: 'application/javascript',
    // Office
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    // Media
    webm: 'video/webm',
    mp4: 'video/mp4',
    mov: 'video/quicktime',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    // Archives
    zip: 'application/zip',
    tar: 'application/x-tar',
  }
  return mimeMap[ext] || 'application/octet-stream'
}

/** The bytes `base64` encodes. */
export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const encoded = atob(base64)
  const bytes = new Uint8Array(encoded.length)
  // `Uint8Array.from` takes seconds for a large file.
  for (let i = 0; i < encoded.length; i++) bytes[i] = encoded.charCodeAt(i)
  return bytes
}

/** How much of a WebM file is read for its track list, which stands before the media. */
const WEBM_HEAD_BYTES = 65_536

/**
 * `video/webm` as `audio/webm` when the file holds sound alone, as a voice note does: browsers go
 * by the extension and call every `.webm` a video. A track names its codec `A_…` or `V_…`.
 */
async function webmMimeType(file: File): Promise<string> {
  try {
    const head = await file.slice(0, WEBM_HEAD_BYTES).text()
    const soundAlone = /A_(OPUS|VORBIS)/.test(head) && !/V_(VP|AV1|MPEG)/.test(head)
    return soundAlone ? 'audio/webm' : 'video/webm'
  } catch (err) {
    logger.warn('file-utils', 'reading a .webm failed', undefined, err)
    return 'video/webm'
  }
}

/**
 * Extract file info from a dropped, pasted or picked File object.
 *
 * `fsPath` is the Tauri-specific `File.path` property — only available
 * when the file is dragged from the OS file manager (not from browser sources).
 * Returns null when unavailable.
 */
export async function extractFileInfo(file: File): Promise<{
  filename: string
  mimeType: string
  sizeBytes: number
  fsPath: string | null
}> {
  const filename = file.name || `pasted-${Date.now()}`
  const labelled = file.type || guessMimeType(filename)
  return {
    filename,
    mimeType: labelled === 'video/webm' ? await webmMimeType(file) : labelled,
    sizeBytes: file.size,
    fsPath: (file as File & { path?: string }).path ?? null,
  }
}

/**
 * Maximum attachment size accepted by the backend — 50 MB.
 * Mirrors the Rust-side cap; keep the two in sync.
 */
export const MAX_ATTACHMENT_BYTES = 52_428_800

/**
 * MIME types the backend accepts for bytes-over-IPC attachments.
 * Anything outside this allow-list is rejected server-side; we mirror the
 * check client-side so the UI can fail fast with a clear message instead of
 * round-tripping bytes only to have the IPC reject them.
 *
 * Prefix entries (ending in `/`) match any subtype under that top-level type.
 */
const ALLOWED_MIME_PREFIXES = ['image/', 'audio/', 'text/'] as const
const ALLOWED_MIME_EXACT = [
  'application/pdf',
  'application/json',
  'application/zip',
  'application/x-tar',
] as const

/** Whether a MIME type is on the backend attachment allow-list. */
function isMimeAllowed(mimeType: string): boolean {
  return (
    ALLOWED_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix)) ||
    (ALLOWED_MIME_EXACT as readonly string[]).includes(mimeType)
  )
}

/**
 * Pure validator mirroring the backend attachment allow-list + size cap
 *. Returns a discriminated result so callers can surface the
 * `reason` directly in a toast.
 *
 * The `reason` strings are i18n keys (resolved by the caller via `t()`).
 * `i18nContext` carries interpolation values for the richer toast copy
 * (filename, size).
 */
export function isAttachmentAllowed(
  filename: string,
  mimeType: string,
  sizeBytes: number,
): { ok: true } | { ok: false; reason: string; i18nContext: { filename?: string; size?: string } } {
  if (!isMimeAllowed(mimeType)) {
    return {
      ok: false,
      reason: 'blockTree.attachmentTypeNotAllowed',
      i18nContext: { filename },
    }
  }
  if (sizeBytes > MAX_ATTACHMENT_BYTES) {
    return {
      ok: false,
      reason: 'blockTree.attachmentTooLarge',
      i18nContext: { size: formatBytes(sizeBytes) },
    }
  }
  return { ok: true }
}

/**
 * Encode a `Blob` (a `File` is one) as base64, the shape upload bytes cross IPC
 * in (Rust `agaric_core::base64_bytes`). `FileReader` encodes natively
 * and off the UI thread, where one JS number per byte costs seconds for a
 * recording.
 */
export function blobToBase64(blob: Blob): Promise<string> {
  // WebKit's data URL for an empty blob is a bare `data:`, with no comma to cut at.
  if (blob.size === 0) return Promise.resolve('')
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => {
      const dataUrl = reader.result as string
      resolve(dataUrl.slice(dataUrl.indexOf(',') + 1))
    })
    reader.addEventListener('error', () => reject(reader.error))
    reader.readAsDataURL(blob)
  })
}
