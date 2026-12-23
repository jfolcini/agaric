/**
 * Per-row action-menu action-set builder. Extracted from
 * CommandPalette.tsx.
 */

import type { useTranslation } from 'react-i18next'

import type { PaletteAction } from '@/components/palette/PaletteActionMenu'

/** Row types that expose a Tab / `…` action menu. */
export type ActionMenuRowType = 'recent' | 'page' | 'block'

/**
 * Build the action set for the currently-open
 * action menu. Pulled out of `PaletteBody` so the inner component
 * stays under oxlint's eslint/complexity budget as more row types
 * and actions land.
 *
 * `rowKeysOpen` is false in `[[` mode, where Enter on the row inserts the link,
 * and where Enter opens in a new tab, so the menu names no key for its two open
 * actions.
 */
export function buildActionMenuActions(
  rowType: ActionMenuRowType,
  pinned: boolean,
  t: ReturnType<typeof useTranslation>['t'],
  rowKeysOpen = true,
): readonly PaletteAction[] {
  const open: PaletteAction = {
    id: 'open',
    label: rowType === 'block' ? t('palette.actionOpenPage') : t('palette.actionOpen'),
    ...(rowKeysOpen && { hint: '↵' }),
  }
  const newTab: PaletteAction = {
    id: 'open-new-tab',
    label: t('palette.actionOpenNewTab'),
    ...(rowKeysOpen && { hint: 'Ctrl + Enter' }),
  }
  const reveal: PaletteAction = { id: 'reveal-in-pages', label: t('palette.actionReveal') }
  // Pages copy a pasteable `[[ULID]]` page link (the block row's
  // sibling copies `((ULID))`), never a bare ULID, which pastes as dead text.
  const copyPageLink: PaletteAction = {
    id: 'copy-page-link',
    label: t('palette.actionCopyPageLink'),
  }
  if (rowType === 'recent') {
    return [
      open,
      newTab,
      pinned
        ? { id: 'remove-bookmark', label: t('palette.actionRemoveBookmark') }
        : { id: 'bookmark', label: t('palette.actionBookmark') },
      reveal,
      copyPageLink,
      { id: 'remove-from-recents', label: t('palette.actionRemoveFromRecents') },
    ]
  }
  if (rowType === 'page') return [open, newTab, reveal, copyPageLink]
  return [open, newTab, reveal, { id: 'copy-block-link', label: t('palette.actionCopyBlockLink') }]
}
