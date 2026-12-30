/** The page each PDF was left at on this device, so that the reader opens there again. */

import { PREFERENCES, readPreference, writePreference } from '@/lib/preferences'

/** PDFs remembered; the one read longest ago is forgotten first. */
const KEPT = 200

/** The page to go on from; 1 for a PDF not read here yet. */
export function lastPdfPage(attachmentId: string | undefined): number {
  return readPreference(PREFERENCES.pdfPages).find(([id]) => id === attachmentId)?.[1] ?? 1
}

export function rememberPdfPage(attachmentId: string, page: number): void {
  const others = readPreference(PREFERENCES.pdfPages).filter(([id]) => id !== attachmentId)
  writePreference(PREFERENCES.pdfPages, [...others, [attachmentId, page] as const].slice(-KEPT))
}
