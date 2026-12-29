/**
 * Reload the page a meeting's link landed on. A meeting made from the
 * palette is linked from its day's journal, a page this dialog has no store
 * for, so the mounted journal reloads it the way an MCP write does.
 */

import { reloadChangedPageStores } from '@/hooks/useSyncEvents'
import { unwrap } from '@/lib/app-error'
import type { MeetingResult } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'

/** The page a meeting's link is on, its own without a link; `null` when that cannot be read. */
export async function meetingLinkPage(created: MeetingResult): Promise<string | null> {
  if (created.link_block_id === null) return created.page_id
  try {
    const link = unwrap(await commands.getBlock(created.link_block_id))
    return link.page_id ?? link.id
  } catch (err) {
    logger.warn('meetingLinkPage', 'could not find the meeting’s link', undefined, err)
    return null
  }
}

export async function reloadMeetingLink(created: MeetingResult): Promise<void> {
  const page = await meetingLinkPage(created)
  const pages = page === null ? undefined : [...new Set([page, created.page_id])]
  // The meeting is a step of its link's page: that history stands.
  reloadChangedPageStores(pages, { reanchorUndo: false })
}
