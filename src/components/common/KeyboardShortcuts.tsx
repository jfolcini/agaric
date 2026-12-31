/**
 * KeyboardShortcuts — help panel showing all available keyboard shortcuts (UX #9).
 *
 * Triggered by pressing `?` globally (when not editing a block) or via
 * a sidebar button. A right-side Sheet, or a bottom sheet on a phone. Where no
 * keyboard has shown itself it is the writing guide: the syntax alone.
 */

import { ChevronRight, Keyboard, Settings as SettingsIcon } from 'lucide-react'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ShortcutKeys } from '@/components/common/ShortcutKeys'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { getCurrentShortcuts, getShortcutKeys } from '@/lib/keyboard-config'
import { shortcutMatcher } from '@/lib/keyboard-config/filter'
import { CLOSE_ALL_OVERLAYS_EVENT } from '@/lib/overlay-events'
import { PREFERENCES, writePreference } from '@/lib/preferences'
import { acceleratorToKeys, loadQuickCaptureShortcut } from '@/lib/quick-capture-shortcut'
import { cn } from '@/lib/utils'
import { useNavigationStore } from '@/stores/navigation'

interface ShortcutDef {
  keys: string
  condition?: string
  description: string
  isCustom?: boolean
}

function buildShortcutGroups(): { category: string; shortcuts: ShortcutDef[] }[] {
  const current = getCurrentShortcuts()
  const groupMap = new Map<string, ShortcutDef[]>()
  for (const s of current) {
    const list = groupMap.get(s.category) ?? []
    list.push({
      keys: s.keys,
      description: s.description,
      ...(s.condition != null && { condition: s.condition }),
      ...(s.isCustom && { isCustom: true }),
    })
    groupMap.set(s.category, list)
  }
  // Quick-capture lives outside `getCurrentShortcuts()` because it has its
  // own per-platform default + storage flow (`loadQuickCaptureShortcut`,
  // owned by SettingsView → QuickCaptureRow). Surface it here so the help
  // sheet announces the OS-global hotkey alongside the in-app bindings.
  groupMap.set('keyboard.category.quickCapture', [
    {
      keys: acceleratorToKeys(loadQuickCaptureShortcut()),
      description: 'keyboard.quickCapture.openDialog',
    },
  ])
  return Array.from(groupMap.entries()).map(([category, shortcuts]) => ({ category, shortcuts }))
}

// The "Essential" group. A small, hand-curated set of the
// triggers a new user needs first. Rendered above the full
// per-category shortcut list (which is generated from the keyboard-config
// catalog) so it is the first thing seen in the help sheet. It reads as a
// quick-start cheat sheet.
//
// Chord entries carry a `shortcutId` so their keys
// resolve live from the keybinding registry (`getShortcutKeys`), keeping the
// cheat sheet in sync with user rebinds — exactly like the catalog list below
// and like `CommandsModeBody`/`BlockContextMenu`. The platform mod key (⌘ vs
// Ctrl) is substituted at render time by `Kbd`. The remaining entries
// are literal characters a user types in the editor (`/`, `[[`, `@`), which
// are not rebindable shortcuts, so they keep their literal `keys`.
interface EssentialEntry {
  /** Literal chord, used only when `shortcutId` is absent. */
  keys?: string
  /** Catalog id whose live binding (incl. rebinds) supplies the keys. */
  shortcutId?: string
  description: string
}

const ESSENTIAL_ENTRIES: EssentialEntry[] = [
  { shortcutId: 'saveBlock', description: 'keyboard.essential.newLine' },
  { shortcutId: 'indentBlockTab', description: 'keyboard.essential.indent' },
  { shortcutId: 'cycleTaskState', description: 'keyboard.essential.task' },
  { shortcutId: 'paletteOpen', description: 'keyboard.essential.find' },
  { shortcutId: 'undoLastPageOp', description: 'keyboard.essential.undo' },
  { keys: '/', description: 'keyboard.essential.slash' },
  { keys: '[[', description: 'keyboard.essential.link' },
  { keys: '@', description: 'keyboard.essential.tag' },
  { shortcutId: 'focusSearch', description: 'keyboard.essential.search' },
]

/** Resolve an Essential entry's display chord — live from the registry when
 * it references a catalog id, else its literal `keys`. */
function essentialKeys(entry: EssentialEntry): string {
  if (entry.shortcutId) return getShortcutKeys(entry.shortcutId)
  return entry.keys ?? ''
}

interface DeepLinkEntry {
  path: string
  description: string
}

// Mirrors the three hosts the Rust router (`src-tauri/src/deeplink/mod.rs`
// `parse_deep_link`) accepts. Keep in sync with that file — any new host
// added there must appear here so the help sheet stays accurate.
const DEEP_LINK_ENTRIES: DeepLinkEntry[] = [
  { path: 'agaric://block/<ULID>', description: 'keyboard.deepLinks.block' },
  { path: 'agaric://page/<ULID>', description: 'keyboard.deepLinks.page' },
  { path: 'agaric://settings/<tab>', description: 'keyboard.deepLinks.settings' },
  { path: 'agaric://settings/safe-mode', description: 'keyboard.deepLinks.safeMode' },
]

interface SyntaxEntry {
  syntax: string
  description: string
}

const SYNTAX_ENTRIES: SyntaxEntry[] = [
  { syntax: '**text**', description: 'keyboard.syntax.bold' },
  { syntax: '*text*', description: 'keyboard.syntax.italic' },
  { syntax: '`text`', description: 'keyboard.syntax.inlineCode' },
  { syntax: '~~text~~', description: 'keyboard.syntax.strikethrough' },
  { syntax: '==text==', description: 'keyboard.syntax.highlight' },
  { syntax: '# Heading', description: 'keyboard.syntax.heading' },
  { syntax: '> quote', description: 'keyboard.syntax.blockquote' },
  { syntax: '```lang', description: 'keyboard.syntax.codeBlock' },
  { syntax: '- [ ] task', description: 'keyboard.syntax.todoCheckbox' },
  { syntax: '- [x] task', description: 'keyboard.syntax.doneCheckbox' },
  { syntax: '@tag', description: 'keyboard.syntax.tagReference' },
  { syntax: '[[page]]', description: 'keyboard.syntax.pageLink' },
  { syntax: '((block))', description: 'keyboard.syntax.blockReference' },
  { syntax: '/command', description: 'keyboard.syntax.slashCommand' },
  // Previously undocumented inline-syntax triggers.
  { syntax: ':', description: 'keyboard.syntax.emoji' },
  { syntax: '::', description: 'keyboard.syntax.properties' },
  { syntax: '<u>', description: 'keyboard.syntax.underline' },
]

interface KeyboardShortcutsProps {
  /** Controlled open state — used by the sidebar button. */
  open?: boolean
  /** Callback when the sheet open state changes. */
  onOpenChange?: (open: boolean) => void
}

export function KeyboardShortcuts({
  open: controlledOpen,
  onOpenChange,
}: KeyboardShortcutsProps): React.ReactElement {
  const [internalOpen, setInternalOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const filterRef = useRef<HTMLInputElement>(null)
  const { t } = useTranslation()
  const phoneLayout = usePhoneLayout()
  const keyboardHints = useKeyboardHints()

  const isControlled = controlledOpen !== undefined
  const open = isControlled ? controlledOpen : internalOpen

  // oxlint-disable-next-line react-hooks/exhaustive-deps -- rebuild from localStorage when sheet opens
  const shortcutGroups = useMemo(() => buildShortcutGroups(), [open])

  // Filter visible shortcuts by description, key text, or category.
  const filtering = filter.trim() !== ''
  const filteredGroups = useMemo(() => {
    if (!filtering) return shortcutGroups
    const matches = shortcutMatcher(filter, t)
    return shortcutGroups
      .map((group) => ({
        category: group.category,
        shortcuts: group.shortcuts.filter((s) => matches({ ...s, category: group.category })),
      }))
      .filter((group) => group.shortcuts.length > 0)
  }, [shortcutGroups, filtering, filter, t])

  const setOpen = useCallback(
    (value: boolean) => {
      if (isControlled) {
        onOpenChange?.(value)
      } else {
        setInternalOpen(value)
        onOpenChange?.(value)
      }
    },
    [isControlled, onOpenChange],
  )

  // The global `showShortcuts` keydown listener (default `?`) lives in
  // `useAppDialogs`: App.tsx mounts this sheet on its first opening, so
  // a listener in here could not open it.

  // Close the sheet when the global "close all overlays" shortcut
  // fires (Escape by default). Radix already handles Escape when focus is
  // inside the sheet, but if focus has drifted elsewhere we still want the
  // sheet to dismiss.
  useEffect(() => {
    function handleClose() {
      setOpen(false)
    }
    window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, handleClose)
    return () => window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, handleClose)
  }, [setOpen])

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent
        side={phoneLayout ? 'bottom' : 'right'}
        className={phoneLayout ? undefined : 'sm:max-w-lg'}
        // `/help` opens it from a line, which keeps its editor and gets the caret back.
        data-editor-portal=""
        // The filter takes focus with no ring: the user did not put it there.
        onOpenAutoFocus={(e) => {
          if (!filterRef.current) return
          e.preventDefault()
          filterRef.current.focus({ focusVisible: false })
        }}
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            {keyboardHints && <Keyboard className="h-5 w-5" />}
            {t(keyboardHints ? 'shortcuts.title' : 'help.guideTitle')}
          </SheetTitle>
          <SheetDescription>
            {t(keyboardHints ? 'keyboard.sheetDescription' : 'help.guideDescription')}
          </SheetDescription>
          {keyboardHints && (
            <Input
              ref={filterRef}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t('keyboard.filterPlaceholder')}
              aria-label={t('keyboard.filterLabel')}
              className="mt-2"
              data-testid="shortcuts-filter"
            />
          )}
        </SheetHeader>
        <SheetBody data-testid="shortcuts-table">
          {/* #3501 — every `<table>` below MUST keep `table-fixed`. Radix's
              ScrollArea Viewport wraps its children in an internal
              `display: table; min-width: 100%` div so it can measure content
              size; that wrapper shrink-to-fits its widest child. With the
              default `table-layout: auto`, an unwrappable cell (e.g. the
              deep-links table's `agaric://settings/<tab>` code span, which
              has no space to wrap at) forces this table's column to its
              *minimum content width*, which the wrapper then adopts — and
              because the viewport's `overflow-x` is `hidden` (this
              ScrollArea is vertical-only), the excess silently clips instead
              of scrolling. `table-fixed` makes each table honour its `w-full`
              constraint instead of inflating to fit content, so the sheet
              stays within its 360px surface on a phone. Verified via
              `expectNoHorizontalOverflow` in `e2e/mobile-overflow.spec.ts`.

              `table-fixed` alone is NOT sufficient (PR #3520 review): it
              stops the *column* growing, but `<td>` overflow is `visible`,
              so an unwrappable cell (the deep-links `<code>` chips, 23
              monospace chars with no break opportunity) renders past its
              column boundary and OVERLAPS the next column's text instead of
              clipping — invisible to the guard above because the overlap
              stays inside the sheet's own right edge. `break-all` on the
              `<code>` chips (below) is what actually lets those cells
              shrink to the fixed column width, by giving the browser a
              character-level break point. Measured at 360px: without
              `break-all` the deep-links chip is ~165px wide against a
              ~94.5px column — ~71px of overlap into the Action column's
              text. `KeyboardShortcuts.test.tsx` asserts both classes are
              present on all four tables so this invariant is enforced in
              CI (not just this e2e file, which stays local-only). */}
          {keyboardHints && (
            <>
              {/* "Essential" group: the triggers a new
              user needs first, surfaced above the full catalog-driven list. A filter hides it: its
              shortcuts are in the groups below too. */}
              {!filtering && (
                <table className="w-full table-fixed text-sm" data-testid="essential-table">
                  {/* `<col>` widths (not `th` widths) because `table-layout: fixed`
                  sizes columns from the FIRST row of the table — this table's
                  first row is the colSpan=2 section title, which spans both
                  columns and so carries no per-column width info. A `<col>`
                  element's width is read independent of row order (CSS 2.1
                  17.5.2.1 rule 1, ahead of any cell-derived width), so it's
                  the only way to keep the column proportions on a table whose
                  header-with-widths row isn't literally row one. Half the
                  width from `sm` up keeps a chord like `Ctrl + Shift + Arrow
                  Right` on one line. */}
                  <colgroup>
                    <col className="w-1/3 sm:w-1/2" />
                    <col className="w-2/3 sm:w-1/2" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th
                        colSpan={2}
                        className="pb-1 text-left text-xs font-medium text-muted-foreground"
                        data-testid="essential-section-title"
                      >
                        {t('keyboard.category.essential')}
                      </th>
                    </tr>
                    <tr className="border-b">
                      <th className="pb-2 text-left font-semibold text-foreground">
                        {t('keyboard.shortcutHeader')}
                      </th>
                      <th className="pb-2 text-left font-semibold text-foreground">
                        {t('keyboard.actionHeader')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {ESSENTIAL_ENTRIES.map((entry) => (
                      <tr key={entry.description} className="border-b last:border-0">
                        <td className="py-3 pr-4">
                          <span className="inline-flex flex-wrap items-center gap-1">
                            <ShortcutKeys keys={essentialKeys(entry)} size="md" />
                          </span>
                        </td>
                        <td className="py-3 text-muted-foreground">{t(entry.description)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <table
                className={cn('w-full table-fixed text-sm', !filtering && 'mt-6')}
                data-testid="shortcuts-list-table"
              >
                {/* Same columns as `essential-table`, whose header row it shares while both show. */}
                <colgroup>
                  <col className="w-1/3 sm:w-1/2" />
                  <col className="w-2/3 sm:w-1/2" />
                </colgroup>
                {filtering && (
                  <thead>
                    <tr className="border-b">
                      <th className="pb-2 text-left font-semibold text-foreground">
                        {t('keyboard.shortcutHeader')}
                      </th>
                      <th className="pb-2 text-left font-semibold text-foreground">
                        {t('keyboard.actionHeader')}
                      </th>
                    </tr>
                  </thead>
                )}
                <tbody>
                  {filteredGroups.length === 0 && (
                    <tr>
                      <td
                        colSpan={2}
                        className="py-6 text-center text-sm text-muted-foreground"
                        data-testid="shortcuts-filter-empty"
                      >
                        {t('keyboard.filterEmpty')}
                      </td>
                    </tr>
                  )}
                  {filteredGroups.map((group) => (
                    <React.Fragment key={group.category}>
                      <tr>
                        <td
                          colSpan={2}
                          className="sticky top-0 z-10 bg-popover pt-4 pb-1 text-xs font-medium text-muted-foreground"
                        >
                          {t(group.category)}
                        </td>
                      </tr>
                      {group.shortcuts.map((shortcut) => (
                        <tr
                          key={`${shortcut.keys}-${shortcut.condition ?? ''}-${shortcut.description}`}
                          className="border-b last:border-0"
                        >
                          <td className="py-3 pr-4">
                            <span className="inline-flex flex-wrap items-center gap-1">
                              <ShortcutKeys keys={shortcut.keys} size="md" />
                              {shortcut.condition && (
                                <small className="text-xs text-muted-foreground font-normal">
                                  {t(shortcut.condition)}
                                </small>
                              )}
                              {shortcut.isCustom && (
                                <Badge tone="secondary" className="ml-1 text-xs">
                                  {t('keyboard.settings.customized')}
                                </Badge>
                              )}
                            </span>
                          </td>
                          <td className="py-3 text-muted-foreground">{t(shortcut.description)}</td>
                        </tr>
                      ))}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </>
          )}
          <table
            className={cn('w-full table-fixed text-sm', keyboardHints && 'mt-6')}
            data-testid="syntax-table"
          >
            {/* See `essential-table`'s colgroup comment above. */}
            <colgroup>
              <col className="w-1/3" />
              <col className="w-2/3" />
            </colgroup>
            <thead>
              <tr className="border-b">
                <th className="pb-2 text-left font-semibold text-foreground">
                  {t('shortcuts.syntaxSection')}
                </th>
                <th className="pb-2 text-left font-semibold text-foreground">
                  {t('keyboard.descriptionHeader')}
                </th>
              </tr>
            </thead>
            <tbody>
              {SYNTAX_ENTRIES.map((entry) => (
                <tr key={entry.syntax} className="border-b last:border-0">
                  <td className="py-3 pr-4">
                    <code className="break-all rounded-sm border border-border bg-muted px-1.5 py-0.5 font-mono text-xs">
                      {entry.syntax}
                    </code>
                  </td>
                  <td className="py-3 text-muted-foreground">{t(entry.description)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {/* Deep links — `agaric://…` URLs the OS routes back into the app.
              Listed so power users discover the scheme without grepping
              the codebase. Hosts must mirror `parse_deep_link` in
              `src-tauri/src/deeplink/mod.rs`. */}
          {keyboardHints && (
            <table className="w-full table-fixed text-sm mt-6" data-testid="deep-links-table">
              {/* See `essential-table`'s colgroup comment above — this table
                also opens with colSpan=2 title/description rows, so `<col>`
                is required (not just preferred) here too. */}
              <colgroup>
                <col className="w-1/3" />
                <col className="w-2/3" />
              </colgroup>
              <thead>
                <tr className="border-b">
                  <th
                    colSpan={2}
                    className="pb-1 text-left font-semibold text-foreground"
                    data-testid="deep-links-section-title"
                  >
                    {t('keyboard.section.deepLinks')}
                  </th>
                </tr>
                <tr>
                  <td colSpan={2} className="pb-2 text-xs text-muted-foreground">
                    {t('keyboard.deepLinks.description')}
                  </td>
                </tr>
                <tr className="border-b">
                  <th className="pb-2 text-left font-semibold text-foreground">
                    {t('keyboard.deepLinks.pathHeader')}
                  </th>
                  <th className="pb-2 text-left font-semibold text-foreground">
                    {t('keyboard.deepLinks.actionHeader')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {DEEP_LINK_ENTRIES.map((entry) => (
                  <tr key={entry.path} className="border-b last:border-0">
                    <td className="py-3 pr-4">
                      <code className="break-all rounded-sm border border-border bg-muted px-1.5 py-0.5 font-mono text-xs">
                        {entry.path}
                      </code>
                    </td>
                    <td className="py-3 text-muted-foreground">{t(entry.description)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </SheetBody>
        {/*  sub-fix 7: footer link into Settings → Keyboard so users
            discover that shortcuts are customisable. */}
        {keyboardHints && (
          <SheetFooter className="border-t pt-4">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setOpen(false)
                // A write failure (storage disabled, private mode etc.) is
                // logged and swallowed by writePreference.
                writePreference(PREFERENCES.settingsActiveTab, 'keyboard')
                // ALSO write the store handoff slot SettingsView subscribes
                // to while mounted. The localStorage write above only lands on a
                // fresh mount; when Settings is already the current view it is
                // ignored, so without this the Keyboard tab never opens. Mirrors
                // the deep-link router / the welcome modal's actions.
                useNavigationStore.getState().setPendingSettingsTab('keyboard')
                useNavigationStore.getState().setView('settings')
              }}
              data-testid="keyboard-customize-button"
            >
              <SettingsIcon className="h-4 w-4" />
              {t('keyboard.customizeButton')}
              <ChevronRight className="ml-auto" aria-hidden="true" />
            </Button>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  )
}
