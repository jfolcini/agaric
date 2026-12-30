/**
 * Shared suggestion popup component for # and [[ pickers.
 *
 * Rendered via ReactRenderer (outside the main React tree).
 * Keyboard navigation (ArrowUp/Down, Enter) forwarded from
 * the Suggestion plugin via the imperative ref.
 */

import { Plus } from 'lucide-react'
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { PageIcon } from '@/components/common/PageIcon'
import { Kbd } from '@/components/ui/kbd'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { TruncatedText } from '@/components/ui/truncated-text'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { useListKeyboardNavigation } from '@/hooks/useListKeyboardNavigation'
import { getShortcutKeys } from '@/lib/keyboard-config/storage'
import { cn } from '@/lib/utils'

/** An item in the suggestion popup (tag or page). */
export interface PickerItem {
  id: string
  label: string
  /**
   * A page's full title, namespace included, where `label` is its leaf. The
   * `[[text]]` input rule matches on this, never on the leaf. On a create item,
   * the journal day the pick makes a page for, shown like a page it has.
   */
  title?: string
  /** When true, selecting this item creates a new page instead of linking to an existing one. */
  isCreate?: boolean
  /**
   * When true, this item was matched via a page alias (not direct
   * title). Used for visual differentiation only — exact-vs-prefix
   * Disambiguation lives on `aliasText`.
   */
  isAlias?: boolean
  /**
   * The actual alias text that matched (e.g. "pp"). Set on every
   * alias-source result, exact and prefix alike. Used by the
   * `[[text]]` input rule to tell whether the typed text is exactly
   * an alias and should auto-resolve, vs. a prefix that should not
   *.
   */
  aliasText?: string
  /** Other words that find a slash command, beside its label. */
  aliases?: string[]
  /** The day the query named, for `/date` to open its picker on. */
  word?: string
  /** A block, not a page: the `[[` picker's heading rows, which insert a block reference. */
  isBlock?: boolean
  /** Category for grouping in the slash command menu (e.g. "Tasks", "Dates"). */
  category?: string
  /** Icon component from lucide-react, rendered inline before the label. */
  icon?: React.ComponentType<{ className?: string | undefined }>
  /**
   * Native emoji glyph rendered inline before the label (the `:`
   * emoji picker). Mutually exclusive with `icon`; when set, the row shows
   * the emoji then its `:shortcode` label.
   */
  emoji?: string
  /** Secondary breadcrumb text shown below the label (e.g. parent namespace). */
  breadcrumb?: string | undefined
  /** What the item does, shown muted after the label (the slash menu's commands). */
  description?: string
  /**
   * Keyboard catalog id whose *live* binding is rendered as a right-aligned
   * chord chip (picks up user rebinds via `getShortcutKeys`). Use for items
   * backed by the keyboard catalog — e.g. the `/strike` mark → `strikethrough`.
   * Takes precedence over `keys` when both are set.
   */
  shortcutId?: string
  /**
   * Static chord string (e.g. "Ctrl + B") rendered as a right-aligned chip
   * for items with no keyboard-catalog entry — e.g. `/bold` and `/italic`,
   * which use TipTap StarterKit defaults. Ignored when `shortcutId` is set.
   */
  keys?: string
}

export interface SuggestionListProps {
  items: PickerItem[]
  command: (item: PickerItem) => void
  /** Accessible label for the suggestion listbox (e.g. "Tags", "Page links"). */
  label?: string
  /**
   * Trigger character that opened this picker (e.g. '@', '[[', '((', '/', '::').
   * Used to pick a context-appropriate empty-state message.
   */
  triggerChar?: string
  /**
   * The live query text. Used to distinguish a below-threshold empty result
   * (block-ref search needs ≥2 chars) from a genuine "no match",
   * so the empty-state can say *why* nothing is shown.
   */
  query?: string
  /**
   * Stable DOM id for the listbox container. The combobox
   * contenteditable points its `aria-controls` here, so it must be a known,
   * stable value rather than an auto-generated one.
   */
  listboxId?: string
  /**
   * Reports the currently-highlighted option's id (`suggestion-<id>`), or
   * `null` when there is no active option. The suggestion renderer
   * uses this to keep `aria-activedescendant` in sync on the FOCUSED
   * contenteditable (the listbox itself never holds focus), implementing the
   * WCAG editable-combobox pattern.
   */
  onActiveDescendantChange?: (id: string | null) => void
  ref?: React.Ref<SuggestionListRef>
}

/**
 * Default stable id for the suggestion listbox container. Only one
 * picker is open at a time (a single `.suggestion-popup` in the DOM), so a
 * constant id is unambiguous and gives `aria-controls` a fixed target.
 */
export const SUGGESTION_LISTBOX_ID = 'suggestion-listbox'

export interface SuggestionListRef {
  onKeyDown: (opts: { event: KeyboardEvent }) => boolean
}

// One width for the list and the empty state, so the popup does not resize as
// the query moves between them.
const POPUP_WIDTH = 'w-[22rem] max-w-[calc(100vw-2rem)]'

export const SuggestionList = ({
  ref,
  items: given,
  command,
  label,
  triggerChar,
  query,
  listboxId = SUGGESTION_LISTBOX_ID,
  onActiveDescendantChange,
}: SuggestionListProps) => {
  const { t } = useTranslation()
  const keyboardHints = useKeyboardHints()
  const listRef = useRef<HTMLDivElement>(null)

  // A category's rows together, categories as first met: the order drawn is the order the keys walk.
  const items = useMemo(() => {
    const categories = [...new Set(given.map((item) => item.category))]
    return given.toSorted((a, b) => categories.indexOf(a.category) - categories.indexOf(b.category))
  }, [given])

  const selectItem = useCallback(
    (index: number) => {
      const item = items[index]
      if (item) command(item)
    },
    [items, command],
  )

  const {
    focusedIndex: selectedIndex,
    setFocusedIndex: setSelectedIndex,
    handleKeyDown,
  } = useListKeyboardNavigation({
    itemCount: items.length,
    // The results, not the query: while the next ones load, the query is already new and the old
    // ones are still listed.
    resetKey: items,
    wrap: true,
    homeEnd: true,
    pageUpDown: true,
    onSelect: selectItem,
  })

  // A list that opens or scrolls under a resting pointer sends its rows pointer events too, at the
  // place the last one had. Told by the place, since not every WebView fills in `movementX`.
  const pointerAt = useRef<{ x: number; y: number } | null>(null)
  const selectOnMove = ({ clientX: x, clientY: y }: React.PointerEvent, index: number) => {
    const last = pointerAt.current
    pointerAt.current = { x, y }
    if (last && (last.x !== x || last.y !== y)) setSelectedIndex(index)
  }

  // Each row's DOM id. An item listed twice (the slash menu's Recent band repeats
  // catalog items) keeps `suggestion-<id>` on its first row and adds `~<index>`
  // on a later one, which no item id contains, so the ids stay unique.
  const optionIds = useMemo(() => {
    const seen = new Set<string>()
    return items.map((item, index) => {
      const id = seen.has(item.id) ? `suggestion-${item.id}~${index}` : `suggestion-${item.id}`
      seen.add(item.id)
      return id
    })
  }, [items])

  // The id of the currently-highlighted option, or null when there is
  // no active row (empty list). This is the source of truth fed to the FOCUSED
  // contenteditable's `aria-activedescendant` (the listbox stays unfocused).
  const activeDescendantId = optionIds[selectedIndex] ?? null

  // Scroll selected item into view on keyboard navigation
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const selected = list.querySelector('[aria-selected="true"]')
    if (selected) {
      selected.scrollIntoView?.({ block: 'nearest' })
    }
  }, [selectedIndex])

  // Report the active option id to the renderer so it can mirror it as
  // `aria-activedescendant` on the contenteditable that actually holds focus.
  // Fires on every highlight move (arrow nav) and on every results change.
  useEffect(() => {
    onActiveDescendantChange?.(activeDescendantId)
  }, [activeDescendantId, onActiveDescendantChange])

  useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }) => handleKeyDown(event),
  }))

  // Group items by category while preserving flat index for keyboard navigation.
  // Items without a category are rendered ungrouped.
  const hasCategories = items.some((item) => item.category)

  // Build ordered groups: [ { category, items: [ { item, flatIndex } ] } ]
  const groups = useMemo(() => {
    if (!hasCategories) return null
    const groupMap = new Map<string, Array<{ item: PickerItem; flatIndex: number }>>()
    const groupOrder: string[] = []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (!item) continue
      const cat = item.category ?? ''
      if (!groupMap.has(cat)) {
        groupMap.set(cat, [])
        groupOrder.push(cat)
      }
      groupMap.get(cat)?.push({ item, flatIndex: i })
    }
    return groupOrder.map((cat) => ({ category: cat, items: groupMap.get(cat) ?? [] }))
  }, [items, hasCategories])

  // The `[[` picker lists a page's headings once a `#` follows its name.
  const headingHint =
    triggerChar === '[[' && query !== undefined && query !== '' && !query.includes('#')

  if (items.length === 0) {
    // The block-ref search ('((') returns [] for queries under
    // 2 chars (useBlockResolve `searchBlockRefs`), which reads as "broken"
    // rather than "keep typing". Distinguish that below-threshold case from
    // a genuine no-match and tell the user to keep going. Mirror the
    // resolver's normalisation (strip trailing ')' + trim).
    const blockRefBelowThreshold =
      triggerChar === '((' && query != null && query.replace(/\)+$/, '').trim().length < 2
    // Pick a context-appropriate empty-state message based on the
    // trigger character. Falls back to the generic "No results" for triggers
    // without a tailored copy (e.g. '/', '::').
    const emptyKey = blockRefBelowThreshold
      ? 'suggestion.hint.minChars'
      : triggerChar === '[['
        ? 'suggestion.noResults.blockLink'
        : triggerChar === '@'
          ? 'suggestion.noResults.atTag'
          : triggerChar === '(('
            ? 'suggestion.noResults.blockRef'
            : triggerChar === ':'
              ? 'suggestion.noResults.emoji'
              : 'suggestion.noResults'
    return (
      // Name the live region so AT announces it in context
      // ("Tags: No results") rather than a bare, origin-less message. Mirrors
      // the listbox's `aria-label` below.
      <output
        className={cn(
          'suggestion-empty block rounded-md border bg-popover px-3 py-2 text-sm text-muted-foreground shadow-(--shadow-floating)',
          POPUP_WIDTH,
        )}
        aria-live="polite"
        aria-label={label ?? 'Suggestions'}
      >
        {t(emptyKey)}
      </output>
    )
  }

  const renderItemContent = (item: PickerItem) => {
    if (item.isCreate && item.title === undefined) {
      return (
        <span className="flex items-center">
          <Plus className="mr-2 h-4 w-4 shrink-0 text-primary coarse:h-[18px] coarse:w-[18px]" />
          {t('suggestion.create')} <strong className="ml-1">{item.label}</strong>
        </span>
      )
    }
    const Icon = item.icon
    const labelNode = item.breadcrumb ? (
      <span className="flex min-w-0 flex-col">
        <TruncatedText>{item.label}</TruncatedText>
        <TruncatedText
          className="text-xs text-muted-foreground"
          data-testid="suggestion-breadcrumb"
        >
          {item.breadcrumb}
        </TruncatedText>
      </span>
    ) : item.description !== undefined ? (
      // The hidden dash keeps the row one sentence to a screen reader.
      <span className="flex min-w-0 items-baseline gap-2">
        <span className="shrink-0">{item.label}</span>
        <span className="sr-only"> — </span>
        <TruncatedText
          className="text-xs text-muted-foreground"
          data-testid="suggestion-description"
        >
          {item.description}
        </TruncatedText>
      </span>
    ) : (
      item.label
    )
    if (item.emoji) {
      // The `:` emoji picker. Show the native glyph then its
      // `:shortcode` so the binding is reinforced as the user scans.
      return (
        <span className="flex items-center">
          <span className="mr-2 text-base leading-none" aria-hidden="true">
            {item.emoji}
          </span>
          <TruncatedText>{`:${item.label}`}</TruncatedText>
        </span>
      )
    }
    if (Icon) {
      return (
        <span className={cn('flex min-w-0 items-center', item.breadcrumb && 'items-start')}>
          <PageIcon
            pageId={item.id}
            className="mr-2 mt-0.5 coarse:size-[18px]"
            fallback={
              <Icon className="mr-2 mt-0.5 h-4 w-4 shrink-0 text-muted-foreground coarse:h-[18px] coarse:w-[18px]" />
            }
          />
          {labelNode}
        </span>
      )
    }
    return labelNode
  }

  // Right-aligned chord chips for a row's keyboard shortcut. Prefers the live
  // catalog binding (`shortcutId`, picks up rebinds); falls back to a static
  // `keys` string for marks with no catalog entry (Bold/Italic). Returns null
  // when neither is set so non-mark rows keep their existing layout.
  // Keyboard-only, like the footer (`useKeyboardHints`).
  const renderShortcut = (item: PickerItem) => {
    const keys = item.shortcutId ? getShortcutKeys(item.shortcutId) : (item.keys ?? '')
    if (keys.length === 0 || !keyboardHints) return null
    return (
      <span
        className="ml-auto inline-flex items-center pl-2"
        aria-hidden="true"
        data-testid={`suggestion-shortcut-${item.id}`}
      >
        <Kbd keys={keys} />
      </span>
    )
  }

  const renderItem = (item: PickerItem, index: number) => (
    <button
      key={item.id}
      id={optionIds[index]}
      className={cn(
        'suggestion-item flex w-full items-center rounded-sm px-2 py-1.5 text-left text-sm transition-colors coarse:py-3 coarse:min-h-(--touch-target) touch-target focus-ring-visible focus-visible:-outline-offset-3',
        index === selectedIndex && 'bg-accent text-accent-foreground',
        item.isCreate && item.title === undefined && 'border-t border-border/50',
      )}
      data-testid="suggestion-item"
      onClick={() => selectItem(index)}
      // preventDefault on pointerdown so focus never leaves the editor
      // when an item is clicked (belt-and-suspenders with the portal blur-guard,
      // matching the bubble-menu mark buttons).
      onPointerDown={(e) => e.preventDefault()}
      onPointerMove={(e) => selectOnMove(e, index)}
      type="button"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- role="option" on the clickable suggestion <button>; native <option> can't host the rich item content + click/pointer handlers
      role="option"
      aria-selected={index === selectedIndex}
    >
      {renderItemContent(item)}
      {renderShortcut(item)}
    </button>
  )

  return (
    <div
      className={cn(
        'suggestion-list rounded-md border bg-popover p-1 shadow-(--shadow-floating)',
        POPUP_WIDTH,
      )}
      data-editor-portal
    >
      {/* #1102 — live result-count status. Announced on EVERY update (the
          previous `aria-live` lived only in the empty branch), so AT users hear
          how many suggestions are available as they type. Visually hidden;
          purely an announcement channel for the editable-combobox pattern. */}
      <output className="sr-only" aria-live="polite" data-testid="suggestion-status">
        {t('suggestion.results.count', { count: items.length })}
      </output>
      {/* `[&>div]:!block` keeps Radix's `display: table` content wrapper at the
          viewport width; otherwise a long breadcrumb widens it and every row
          is clipped without an ellipsis. */}
      <ScrollArea className="max-h-[min(300px,40vh)]" viewportClassName="[&>div]:!block">
        <div
          ref={listRef}
          // Stable id so the combobox contenteditable's `aria-controls`
          // (set by the suggestion renderer on `editor.view.dom`) has a target.
          id={listboxId}
          // Scale the whole list up on coarse pointers so the label,
          // breadcrumb and kbd chip grow in lockstep with the `py-3` rows
          // (the footer keeps its own `text-xs` outside this container).
          className="flex flex-col gap-0.5 coarse:text-base"
          data-testid="suggestion-list"
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom editor-suggestion listbox driven by aria-activedescendant; <datalist>/<select> can't host the grouped clickable <button> options
          role="listbox"
          aria-label={label ?? 'Suggestions'}
          // The editable-combobox source of truth for the active option
          // lives on the FOCUSED contenteditable (driven by the renderer via
          // `onActiveDescendantChange`); the unfocused listbox mirrors it so the
          // relationship is also expressed structurally for AT that inspects it.
          aria-activedescendant={activeDescendantId ?? undefined}
          tabIndex={0}
        >
          {groups
            ? groups.map((group, groupIdx) => (
                <fieldset
                  key={group.category || '__ungrouped__'}
                  className="border-none p-0 m-0"
                  aria-labelledby={group.category ? `${listboxId}-group-${groupIdx}` : undefined}
                >
                  {group.category && (
                    <>
                      {groupIdx > 0 && <Separator className="my-1" />}
                      <div
                        role="none"
                        id={`${listboxId}-group-${groupIdx}`}
                        className="px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground"
                        data-testid="suggestion-category"
                      >
                        {t(group.category)}
                      </div>
                    </>
                  )}
                  {group.items.map(({ item, flatIndex }) => renderItem(item, flatIndex))}
                </fieldset>
              ))
            : items.map((item, index) => renderItem(item, index))}
        </div>
      </ScrollArea>
      {headingHint && (
        <p className="border-t border-border/50 px-2 py-1 text-xs text-muted-foreground">
          {t('suggestion.hint.headings')}
        </p>
      )}
      {/* Keyboard-only (`useKeyboardHints`): a touch screen without a hardware
          keyboard has no keys to press. Decorative → `aria-hidden`. */}
      {keyboardHints && (
        <div
          className="flex items-center gap-2 border-t border-border/50 px-2 py-1 text-xs text-muted-foreground select-none"
          data-testid="suggestion-list-footer"
          aria-hidden="true"
        >
          <span>{t('suggestion.footer.navigate')}</span>
          <span className="text-border">·</span>
          <span>{t('suggestion.footer.select')}</span>
          <span className="text-border">·</span>
          <span>{t('suggestion.footer.close')}</span>
        </div>
      )}
    </div>
  )
}

SuggestionList.displayName = 'SuggestionList'
