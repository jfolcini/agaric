/**
 * Commands-mode body (+ the `ShortcutChips` row affordance). Extracted
 * from CommandPalette.tsx.
 */

import { RotateCcw } from 'lucide-react'
import type React from 'react'
import { useMemo, useState } from 'react'
import type { useTranslation } from 'react-i18next'

import { CommandEmpty, CommandGroup, CommandItem } from '@/components/ui/command'
import { Kbd } from '@/components/ui/kbd'
import { allPaletteCommands, type PaletteCommandSpec } from '@/hooks/palette-commands'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { useOnlineStatus } from '@/hooks/useOnlineStatus'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useIsReadingAloud, useReadAloudSupported } from '@/hooks/useReadAloud'
import { useStarredPages } from '@/hooks/useStarredPages'
import { getShortcutKeys } from '@/lib/keyboard-config/storage'
import { isMobilePlatform } from '@/lib/platform'
import { isOnThisDevice, searchSettings } from '@/lib/settings-index'
import { letterCount, wordsBegin } from '@/lib/word-starts'
import { keepCaret } from '@/stores/close-palette'
import { pageOnScreen } from '@/stores/page-on-screen'
import { addRecentCommand, getRecentCommands } from '@/stores/recent-commands'
import { useSyncStore } from '@/stores/sync'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'

type Translate = ReturnType<typeof useTranslation>['t']

interface Shortcut {
  shortcutId: string
  keysOf: () => string
}

/**
 * Right-aligned chord chip group rendered inside a `<CommandItem>`.
 * Reads its keys live so a rebind takes effect on the
 * next render, and renders through `Kbd`, which shows the catalog's
 * `Ctrl` as this platform's mod key. Returns null when the binding is
 * empty (e.g. a deleted-then-not-rebound binding) so the row layout stays
 * consistent — no empty `<span>` placeholder.
 */
function ShortcutChips({ shortcutId, keysOf }: Shortcut): React.ReactElement | null {
  const keys = keysOf()
  if (keys.length === 0) return null
  return (
    <Kbd
      keys={keys}
      className="ml-auto"
      aria-hidden="true"
      data-testid={`palette-cmd-shortcut-${shortcutId}`}
    />
  )
}

type RenderedCommand = Pick<PaletteCommandSpec, 'id' | 'category' | 'icon' | 'setting'> & {
  shortcut?: Shortcut
  label: string
  keywords: string
  run: () => void
}

/** The commands this device and moment can run, named in the current language. */
function useOfferedCommands(
  onClose: () => void,
  onEscalate: (q: string) => void,
  t: Translate,
): readonly RenderedCommand[] {
  const speech = useReadAloudSupported()
  const reading = useIsReadingAloud()
  const keyboard = useKeyboardHints()
  const phoneLayout = usePhoneLayout()
  const online = useOnlineStatus()
  const syncing = useSyncStore((s) => s.state === 'syncing')
  const { isStarred } = useStarredPages()
  const page = pageOnScreen()
  const bookmarked = page && isStarred(page.pageId)
  return useMemo(() => {
    const offered = {
      speech,
      reading,
      keyboard,
      desktop: !isMobilePlatform(),
      notPhone: !phoneLayout,
      canSync: online && !syncing,
      pageWithBookmark: bookmarked === true,
      pageWithoutBookmark: bookmarked === false,
    }
    return allPaletteCommands()
      .filter((c) => c.requires === undefined || offered[c.requires])
      .filter((c) => c.setting === undefined || isOnThisDevice(c.setting, keyboard))
      .map((c) => {
        const rendered: RenderedCommand = {
          id: c.id,
          category: c.category,
          icon: c.icon,
          label: t(c.labelKey, { name: c.labelName?.() }),
          keywords: c.keywordsKey === undefined ? '' : t(c.keywordsKey),
          run: () => c.run({ onClose, onEscalate }),
        }
        const { shortcutId = c.id, keys } = c
        const keysOf = c.shortcutId === undefined ? keys : () => getShortcutKeys(shortcutId)
        if (keysOf !== undefined && keyboard) rendered.shortcut = { shortcutId, keysOf }
        if (c.setting !== undefined) rendered.setting = c.setting
        return rendered
      })
  }, [t, onEscalate, onClose, speech, reading, keyboard, phoneLayout, online, syncing, bookmarked])
}

/** Remembers the command for the recents before it closes the palette; Quit would lead them at the next start. */
function runTracked(c: RenderedCommand): void {
  if (c.id !== 'quit') addRecentCommand(c.id)
  if (c.category !== 'action') keepCaret()
  c.run()
}

function CommandRow({ command: c }: { command: RenderedCommand }): React.ReactElement {
  return (
    <CommandItem
      value={`cmd:${c.id}`}
      onSelect={() => runTracked(c)}
      data-testid={`palette-cmd-${c.id}`}
      className="gap-2"
    >
      <c.icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
      <span>{c.label}</span>
      {c.shortcut && <ShortcutChips {...c.shortcut} />}
    </CommandItem>
  )
}

/** The commands `isNamed` keeps, then the sections of Settings it keeps with what the search there finds. */
function findCommands(
  commands: readonly RenderedCommand[],
  typed: string,
  isNamed: (c: RenderedCommand) => boolean,
): { named: readonly RenderedCommand[]; settings: readonly RenderedCommand[] } {
  const isSection = (c: RenderedCommand) => c.id.startsWith('settings-')
  const named = commands.filter((c) => c.category !== 'setting' && !isSection(c) && isNamed(c))
  const sections = commands.filter((c) => isSection(c) && isNamed(c))
  const kept = new Set([...named, ...sections])
  const rows = searchSettings(typed).flatMap(
    (entry) => commands.find((c) => c.setting === entry && !kept.has(c)) ?? [],
  )
  return { named, settings: [...sections, ...rows] }
}

const MIN_TYPED = 3
const MAX_MATCHING = 3

/**
 * The commands a search without `>` names: the typed text begins a word of their
 * name or of their other names.
 */
export function useMatchingCommands(
  typed: string,
  onClose: () => void,
  onEscalate: (q: string) => void,
  t: Translate,
): readonly RenderedCommand[] {
  const commands = useOfferedCommands(onClose, onEscalate, t)
  if (letterCount(typed) < MIN_TYPED) return []
  const { named, settings } = findCommands(commands, typed, (c) =>
    wordsBegin(typed, `${c.label} ${c.keywords}`),
  )
  return [...named, ...settings].slice(0, MAX_MATCHING)
}

export function MatchingCommands({
  commands,
  t,
}: {
  commands: readonly RenderedCommand[]
  t: Translate
}): React.ReactElement | null {
  if (commands.length === 0) return null
  return (
    <CommandGroup heading={t('palette.modeCommands')} data-testid="palette-matching-commands">
      {commands.map((c) => (
        <CommandRow key={c.id} command={c} />
      ))}
    </CommandGroup>
  )
}

/**
 * Commands-mode body — v1 ships a small static registry of
 * navigation + action commands. Future modes (`nav`, `spaces`,
 * `agents`, `settings`) move into their own files; the registry is
 * intentionally inline here to keep v1 footprint small.
 *
 * cmdk filters via its own `value`-string match because we set
 * `shouldFilter={false}` on the root — so we pass the user's
 * post-`>` query down explicitly and filter the registry here, then
 * render only the surviving commands.
 *
 * `navigateOnly` renders just the Navigate group, without the sections of
 * Settings: search mode's first open, before any page is recent, lists it.
 */
export function CommandsModeBody({
  onEscalate,
  onClose,
  t,
  navigateOnly = false,
}: {
  onEscalate: (q: string) => void
  onClose: () => void
  t: Translate
  navigateOnly?: boolean
}): React.ReactElement {
  // The mode router at the parent (`PaletteBody`) has
  // already stripped the leading `>` from the store query when the
  // user typed it as the entry shortcut. Filtering by `query` directly
  // is correct; calling `commandsModeQuery(query)` here would shift
  // off another character (so `>set` filtered as `et`, missing the
  // `go-settings` row).
  const query = useCommandPaletteStore((s) => s.query)
  // The first open's list stays whole while the first letters wait for their answer.
  const filter = navigateOnly ? '' : query.toLowerCase().trim()

  const commands = useOfferedCommands(onClose, onEscalate, t)
  const { named, settings } = useMemo(
    () =>
      findCommands(
        commands,
        filter,
        (c) => c.label.toLowerCase().includes(filter) || wordsBegin(filter, c.keywords),
      ),
    [commands, filter],
  )

  // Recent commands strip. Only rendered when the
  // filter is empty (typed input hides it so the registry filter has
  // the floor). Read once at mount; the list is small and the palette
  // re-mounts every open.
  const [recents] = useState(() => getRecentCommands())

  // Build the visible recent rows by joining ids against the registry.
  // Recents whose command id no longer exists in the registry (stale
  // localStorage from an older build) are silently skipped.
  const recentRows = useMemo(() => {
    if (navigateOnly || filter.length > 0) return []
    const byId = new Map(commands.map((c) => [c.id, c]))
    return recents
      .map((r) => byId.get(r.id))
      .filter((c): c is (typeof commands)[number] => c != null)
  }, [recents, commands, filter, navigateOnly])

  if (named.length + settings.length + recentRows.length === 0) {
    return (
      <CommandEmpty data-testid="palette-commands-empty">{t('palette.commandsEmpty')}</CommandEmpty>
    )
  }

  const navigateItems = named.filter((c) => c.category === 'navigate')
  const actionItems = navigateOnly ? [] : named.filter((c) => c.category === 'action')

  return (
    <>
      {recentRows.length > 0 && (
        <CommandGroup
          heading={t('palette.recentCommandsTitle')}
          data-testid="palette-commands-recent"
        >
          {recentRows.map((c) => (
            <CommandItem
              key={`recent-${c.id}`}
              value={`cmd-recent:${c.id}`}
              onSelect={() => runTracked(c)}
              data-testid={`palette-cmd-recent-${c.id}`}
              className="gap-2"
            >
              <RotateCcw
                className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span className="truncate">{c.label}</span>
              {c.shortcut && <ShortcutChips {...c.shortcut} />}
            </CommandItem>
          ))}
        </CommandGroup>
      )}
      {navigateItems.length > 0 && (
        <CommandGroup
          heading={t('palette.cmdGroupNavigate')}
          data-testid="palette-commands-navigate"
        >
          {navigateItems.map((c) => (
            <CommandRow key={c.id} command={c} />
          ))}
        </CommandGroup>
      )}
      {actionItems.length > 0 && (
        <CommandGroup heading={t('palette.cmdGroupAction')} data-testid="palette-commands-action">
          {actionItems.map((c) => (
            <CommandRow key={c.id} command={c} />
          ))}
        </CommandGroup>
      )}
      {settings.length > 0 && !navigateOnly && (
        <CommandGroup heading={t('sidebar.settings')} data-testid="palette-commands-settings">
          {settings.map((c) => (
            <CommandRow key={c.id} command={c} />
          ))}
        </CommandGroup>
      )}
    </>
  )
}
