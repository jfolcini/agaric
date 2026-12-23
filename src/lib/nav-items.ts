/**
 * Navigation manifest: the views the app can route to, with their icon and
 * label. A data manifest (icon component *references* + labels/ids) rather
 * than a component, so it lives in `lib/` where the `hooks/` consumers
 * (`useAppSpaceLifecycle`, `useViewChangeAnnouncer`) can read it without
 * importing `components/` (lib-layering guard).
 *
 * The sidebar lists the daily surfaces (`SIDEBAR_NAV_ITEMS`; a touch phone has
 * all but Tags in its bottom bar, `PhoneNavBar`) and, at the foot of its list,
 * the views a day needs less often (`SIDEBAR_LOWER_NAV_ITEMS`) above its
 * footer's Sync and Settings. The other views are opened from the Pages header
 * (Templates, Advanced query) or the Trash (Edit history); `NAV_ITEMS` carries every view, for
 * those buttons and for the header label, window title and view-change
 * announcement.
 */

import {
  Calendar,
  FileText,
  Funnel,
  History,
  LayoutTemplate,
  Network,
  Search,
  Settings,
  Tag,
  Trash2,
} from 'lucide-react'
import type { LucideIcon, LucideProps } from 'lucide-react'
import type React from 'react'
import { createElement } from 'react'

import type { View } from '@/types/view'

export interface NavItem {
  id: Exclude<View, 'page-editor'>
  icon: React.ElementType
  labelKey: string
}

/** `Icon` drawn with one more part, hidden at rest, for the sidebar row's hover gesture to move
 * (`index.css`, icon micro-animations). */
function withHiddenPart(
  Icon: LucideIcon,
  tag: 'circle' | 'path',
  attrs: Record<string, string | number>,
): (props: LucideProps) => React.ReactElement {
  return function IconWithHiddenPart(props) {
    return createElement(Icon, props, createElement(tag, { key: 'part', opacity: 0, ...attrs }))
  }
}

/** The journal's top sheet, torn off; its top edge is the perforation. */
const JournalIcon = withHiddenPart(Calendar, 'path', {
  d: 'M3 9l1.5 1 1.5-1 1.5 1 1.5-1 1.5 1 1.5-1 1.5 1 1.5-1 1.5 1 1.5-1 1.5 1 1.5-1V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
})

/** The graph's walker, a dot on its top node. */
const GraphIcon = withHiddenPart(Network, 'circle', {
  cx: 12,
  cy: 8,
  r: 1.75,
  fill: 'currentColor',
  stroke: 'none',
})

export const JOURNAL_NAV_ITEM: NavItem = {
  id: 'journal',
  icon: JournalIcon,
  labelKey: 'sidebar.journal',
}

export const PAGES_NAV_ITEM: NavItem = {
  id: 'pages',
  icon: FileText,
  labelKey: 'sidebar.pages',
}

export const SEARCH_NAV_ITEM: NavItem = {
  id: 'search',
  icon: Search,
  labelKey: 'sidebar.search',
}

/** The sidebar's main list. `page-editor` is navigated to programmatically. */
export const SIDEBAR_NAV_ITEMS: NavItem[] = [
  JOURNAL_NAV_ITEM,
  PAGES_NAV_ITEM,
  SEARCH_NAV_ITEM,
  { id: 'tags', icon: Tag, labelKey: 'sidebar.tags' },
]

/** The views at the foot of the sidebar's list, above its Sync and Settings rows. */
export const SIDEBAR_LOWER_NAV_ITEMS: NavItem[] = [
  { id: 'graph', icon: GraphIcon, labelKey: 'sidebar.graph' },
  { id: 'trash', icon: Trash2, labelKey: 'sidebar.trash' },
]

/** Settings — the sidebar footer's one nav destination. */
export const SETTINGS_NAV_ITEM: NavItem = {
  id: 'settings',
  icon: Settings,
  labelKey: 'sidebar.settings',
}

const VIEWS_OUTSIDE_SIDEBAR: NavItem[] = [
  { id: 'templates', icon: LayoutTemplate, labelKey: 'sidebar.templates' },
  { id: 'query', icon: Funnel, labelKey: 'sidebar.query' },
  { id: 'history', icon: History, labelKey: 'sidebar.history' },
]

/** Every routable view except `page-editor`, for id-keyed lookups. */
export const NAV_ITEMS: NavItem[] = [
  ...SIDEBAR_NAV_ITEMS,
  ...SIDEBAR_LOWER_NAV_ITEMS,
  ...VIEWS_OUTSIDE_SIDEBAR,
  SETTINGS_NAV_ITEM,
]
