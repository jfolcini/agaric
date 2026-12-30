/**
 * How large each attached picture is, on this device, so that its place is kept while its bytes are
 * read: without it the text under a picture moves down as the picture arrives.
 */

import { PREFERENCES, readPreference, writePreference } from '@/lib/preferences'

/** Pictures remembered; the one first seen longest ago is forgotten first. */
const KEPT = 500

export interface PictureSize {
  width: number
  height: number
}

export function pictureSize(attachmentId: string): PictureSize | null {
  const known = readPreference(PREFERENCES.pictureSizes).find(([id]) => id === attachmentId)
  return known ? { width: known[1], height: known[2] } : null
}

export function rememberPictureSize(attachmentId: string, { width, height }: PictureSize): void {
  if (width === 0 || height === 0 || pictureSize(attachmentId) !== null) return
  const others = readPreference(PREFERENCES.pictureSizes)
  writePreference(
    PREFERENCES.pictureSizes,
    [...others, [attachmentId, width, height] as const].slice(-KEPT),
  )
}

/** An empty picture of `size`, which lays out as the real one will. */
export function blankPicture({ width, height }: PictureSize): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}
