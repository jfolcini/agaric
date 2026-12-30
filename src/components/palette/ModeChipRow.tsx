/**
 * Mode-chip row + footer hint — the chrome above/below the palette
 * input. Extracted from CommandPalette.tsx.
 */

import { ArrowLeftRight } from 'lucide-react'
import type React from 'react'
import type { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import type { PaletteMode } from '@/stores/useCommandPaletteStore'

/**
 * Mode-chip row — the visible affordance for switching modes. Renders
 * as a thin header strip above the input.
 *
 * Clicking the chip flips the store mode WITHOUT
 * writing to the input. The `>` input prefix remains a one-way entry
 * shortcut (handled by the mode router in `PaletteBody`); the chip is
 * the way back to search.
 *
 * Toggling does not clear the query. The store
 * remembers a query per mode (`queryByMode`); `setMode` restores it
 * so flipping back to the previous mode feels responsive, not
 * destructive (VSCode Cmd+P / Cmd+Shift+P parity).
 *
 * Single-step exit semantics: a cycle through the modes would force users to
 * click repeatedly to escape any non-search mode. From search the chip enters
 * commands; from any other mode it returns to search. Tags and
 * help are entered via the `#` / `?` prefixes, surfaced in the
 * `modeHint` text on the search-mode chip row.
 */
export function ModeChipRow({
  mode,
  setMode,
  links,
  t,
}: {
  mode: PaletteMode
  setMode: (m: PaletteMode) => void
  /** Something waits for a `[[` link, so its prefix is named too. */
  links: boolean
  t: ReturnType<typeof useTranslation>['t']
}): React.ReactElement {
  function toggleMode() {
    if (mode === 'search') {
      setMode('commands')
    } else {
      setMode('search')
    }
  }
  const label =
    mode === 'commands'
      ? t('palette.modeCommands')
      : mode === 'tags'
        ? t('palette.modeTags')
        : mode === 'help'
          ? t('palette.modeHelp')
          : t('palette.modeSearch')
  // Only the search-mode hint surfaces the prefix vocabulary —
  // other modes don't benefit from showing it.
  const searchHint = links
    ? `${t('palette.modeHint')} · ${t('palette.modeHintLink')}`
    : t('palette.modeHint')
  const hint = mode === 'search' ? searchHint : t('palette.modeBackHint')
  // A ghost button: at rest the mode reads as a label, not as a second action beside the input.
  // Its padding lines its icon up with the input's search icon.
  return (
    <div
      className="flex items-center justify-between border-b py-1 pr-10 pl-0.5 text-xs"
      data-testid="palette-mode-row"
    >
      <Button
        variant="ghost"
        size="xs"
        onClick={toggleMode}
        className="text-muted-foreground"
        aria-label={t('palette.modeChipLabel', { mode: label })}
        data-testid="palette-mode-chip"
      >
        {/* `ArrowLeftRight` reads as a bidirectional
            toggle. `ChevronRight` previously implied a one-way
            drill-in, which is the wrong affordance signal. */}
        <ArrowLeftRight aria-hidden="true" />
        {label}
      </Button>
      {/* drop `aria-hidden` so SR users can discover the
          prefix shortcuts. The hint is short and informational, so it
          lives in the visible header rather than a tooltip. */}
      <span className="text-muted-foreground">{hint}</span>
    </div>
  )
}

/**
 * Footer hint — surfaces the modifier-key affordances (Enter / mod+Enter
 * / Tab / Esc) as `<kbd>` chips so power users can scan the shortcuts
 * without reading prose. Hidden in link mode and commands mode
 * because the modifier-key vocabulary changes per mode.
 *
 * `<kbd>`-rendered chord chips match Raycast / Linear.
 */
export function PaletteFooterHint({
  newTab,
  t,
}: {
  /** Enter opens in a new tab here, so no chord for one is named. */
  newTab: boolean
  t: ReturnType<typeof useTranslation>['t']
}): React.ReactElement {
  return (
    <div
      className="flex items-center gap-3 border-t px-3 py-1.5 text-xs text-muted-foreground"
      data-testid="palette-footer-hint"
    >
      {/* #1005 — canonical <Kbd>. The adjacent text labels the action, so
          the glyph chips are decorative → aria-hidden. */}
      <span className="inline-flex items-center gap-1">
        <Kbd keys="Enter" aria-hidden="true" />
        {newTab ? t('palette.footerHintOpenNewTab') : t('palette.footerHintOpen')}
      </span>
      {!newTab && (
        <span className="inline-flex items-center gap-1">
          {/* The new-tab handler takes Ctrl or ⌘; `Kbd` shows the one this platform uses. */}
          <Kbd keys="Ctrl + Enter" aria-hidden="true" />
          {t('palette.footerHintNewTab')}
        </span>
      )}
      <span className="inline-flex items-center gap-1">
        <Kbd keys="Tab" aria-hidden="true" />
        {t('palette.footerHintActions')}
      </span>
      <span className="inline-flex items-center gap-1">
        <Kbd keys="Esc" aria-hidden="true" />
        {t('palette.footerHintClose')}
      </span>
    </div>
  )
}
