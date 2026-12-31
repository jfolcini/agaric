/**
 * Mobile unified-search sheet: one touch Sheet in place of in-page find, the
 * palette and find-in-files, with `'in-page'` and `'all-pages'` segments.
 * `query` bridges the segments' own stores, so switching segment re-scopes the
 * same query; cleared on close, and kept once when a result was opened.
 */

import { create } from 'zustand'

import type { View } from '@/stores/navigation'
import type { SearchSheetMode } from '@/types/search-sheet-mode'

// The mode type lives in `@/types/search-sheet-mode` so `lib/` can use it without importing `stores/`.
export type { SearchSheetMode } from '@/types/search-sheet-mode'

/** The default segment: in-page while reading a page (journal or editor), else all pages. */
export function defaultModeForView(view: View): SearchSheetMode {
  return view === 'journal' || view === 'page-editor' ? 'in-page' : 'all-pages'
}

interface SearchSheetState {
  open: boolean
  mode: SearchSheetMode
  query: string
  /** A new object for each {@link SearchSheetState.openToType}, null when opened otherwise. */
  typeRequest: object | null

  /** Open the sheet with the given default segment; all pages with the words `closeForResult` kept. */
  open$: (defaultMode: SearchSheetMode) => void
  /** Open all pages with the keyboard up, also over the open sheet: *Search* behind Android's icon. */
  openToType: () => void
  /** Close the sheet. Resets `query`; preserves `mode` for the next open. */
  close: () => void
  /** Close the sheet for a result of it to show, keeping `query`: the result may be the wrong one. */
  closeForResult: () => void
  setMode: (mode: SearchSheetMode) => void
  setQuery: (q: string) => void
}

export const useSearchSheetStore = create<SearchSheetState>((set) => ({
  open: false,
  mode: 'in-page',
  query: '',
  typeRequest: null,

  open$: (defaultMode) => {
    set((s) => ({
      open: true,
      typeRequest: null,
      mode: defaultMode,
      query: defaultMode === 'all-pages' ? s.query : '',
    }))
  },
  openToType: () => {
    set({ open: true, mode: 'all-pages', typeRequest: {} })
  },
  close: () => {
    set({ open: false, query: '' })
  },
  closeForResult: () => {
    set({ open: false })
  },
  setMode: (mode) => {
    set({ mode })
  },
  setQuery: (q) => {
    set({ query: q })
  },
}))
