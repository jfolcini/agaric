/**
 * Page icons: one emoji per page, in the `icon` property on the page.
 *
 * The key is internal (`INTERNAL_PROPERTY_KEYS`), so no property picker, column or count shows
 * it. A file can bring any text under it (an Obsidian plugin's `LiHome`): such a value stays
 * stored and is not drawn.
 */

import { unwrap } from '@/lib/app-error'
import { commands, type OpRef } from '@/lib/bindings'
import { subscribeToNameChanges } from '@/lib/name-change-bus'
import { loadPagesWithProperty } from '@/lib/pages-with-property'
import { queryClient } from '@/lib/query-client'

const ICON_PROPERTY_KEY = 'icon'

const PAGE_ICONS_QUERY_ROOT = 'pageIcons'

export function pageIconsQueryKey(spaceId: string): readonly [string, string] {
  return [PAGE_ICONS_QUERY_ROOT, spaceId]
}

/** Re-read every space's icons, after a write that did not go through `setPageIcon`. */
export function invalidatePageIcons(): void {
  void queryClient.invalidateQueries({ queryKey: [PAGE_ICONS_QUERY_ROOT] })
}

// A sync, an MCP write, an import, an undo or a restore, as for bookmarks (`starred-pages.ts`).
subscribeToNameChanges((change) => {
  if (change.kind === 'invalidated') invalidatePageIcons()
})

/** What makes a character an emoji: a pictograph in it, a flag's two letters, or a keycap. */
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[\d#*]\u{FE0F}?\u{20E3}/u

const graphemes = new Intl.Segmenter()

/** Whether `text` is exactly one emoji. */
export function isOneEmoji(text: string): boolean {
  return EMOJI.test(text) && [...graphemes.segment(text)].length === 1
}

/** The icon of each live page of `spaceId` that has one, by page id. */
export async function loadPageIcons(spaceId: string): Promise<ReadonlyMap<string, string>> {
  const icons = new Map<string, string>()
  for (const { id, row } of await loadPagesWithProperty(spaceId, ICON_PROPERTY_KEY)) {
    if (row.value_text !== null && isOneEmoji(row.value_text)) icons.set(id, row.value_text)
  }
  return icons
}

/** Store `icon` as the page's, or remove the page's with `null`. */
export async function writePageIcon(pageId: string, icon: string | null): Promise<OpRef[]> {
  const written =
    icon === null
      ? unwrap(await commands.deleteProperty(pageId, ICON_PROPERTY_KEY))
      : unwrap(
          await commands.setProperty(pageId, ICON_PROPERTY_KEY, {
            value_text: icon,
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          }),
        )
  return written.op_refs
}
