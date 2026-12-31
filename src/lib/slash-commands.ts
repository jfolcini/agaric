/**
 * Slash-command catalog and search helpers.
 *
 * Data tables for the /-menu. Split out from `useBlockSlashCommands` so tests,
 * editor extensions, and other components can consume the metadata without
 * pulling in the hook's state machine and Tauri IPC surface.
 *
 * Any new slash command goes in one of these arrays; a new array joins
 * `SLASH_COMMAND_FAMILIES`, so the menu searches it and the reference drawer
 * lists it.
 */

import {
  AlertTriangle,
  Blocks,
  Bold,
  Calendar,
  CalendarX,
  CircleHelp,
  Code,
  CopyPlus,
  FileOutput,
  Grid3x3,
  Hash,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Highlighter,
  Info,
  Italic,
  LayoutTemplate,
  Lightbulb,
  Link2,
  List,
  ListOrdered,
  MapPin,
  Mic,
  Minus,
  Paperclip,
  Parentheses,
  Pilcrow,
  Quote,
  Repeat,
  Replace,
  Search,
  Signal,
  Smile,
  Square,
  SquareCheck,
  SquareDot,
  SquareX,
  StickyNote,
  Strikethrough,
  Superscript,
  Tag,
  Timer,
  UserCircle,
  Users,
  XCircle,
} from 'lucide-react'
import { matchSorter, rankings } from 'match-sorter'

import type { PickerItem } from '@/editor/SuggestionList'
import type { PropertyDefinition } from '@/lib/bindings'
import { isInternalPropertyKey } from '@/lib/block-utils'
import { DATE_ICONS } from '@/lib/date-icons'
import { matchesSearchFolded } from '@/lib/fold-for-search'
import {
  FOLDED_RESERVED_KEYS,
  foldPropertyKey,
  isInlinePropertyKey,
} from '@/lib/inline-property-parse'
import type { RecentCommand } from '@/lib/preferences'
import { propertyDefsQueryKey } from '@/lib/property-caches'
import { getPropertyKeys } from '@/lib/property-keys-cache'
import { queryClient } from '@/lib/query-client'
import type { TodoState } from '@/lib/task-states'

/**
 * Synthetic category for the "Recent" band the slash menu prepends
 * on an empty query. Joins the top recent slash ids against `SLASH_COMMANDS`
 * (skipping stale ids) and re-tags them with this category so
 * `SuggestionList`'s category grouping renders them as their own band above
 * the full list — mirroring the command palette's recents strip.
 */
export const RECENT_SLASH_CATEGORY = 'slashCommand.categories.recent'

/**
 * Build the "Recent" band for the empty-query slash menu: the most-recently
 * run base commands, re-tagged with {@link RECENT_SLASH_CATEGORY}. Stale ids
 * (in the MRU but no longer in `SLASH_COMMANDS`) are skipped, exactly as the
 * palette does (`CommandsModeBody.tsx`). Only base `SLASH_COMMANDS` are
 * surfaced — expanded sub-options (`turn-*`, `priority-*`, …) are reachable
 * by typing, not via the recents band.
 */
function recentSlashCommands(recents: readonly RecentCommand[]): PickerItem[] {
  const byId = new Map(SLASH_COMMANDS.map((c) => [c.id, c]))
  return recents
    .map((r) => byId.get(r.id))
    .filter((c): c is PickerItem => c != null)
    .map((c) => Object.assign({}, c, { category: RECENT_SLASH_CATEGORY }))
}

interface TaskSlashCommandMetadata {
  order: number
  label: string
  aliases?: string[]
  icon: NonNullable<PickerItem['icon']>
}

/**
 * Exhaustive task-command metadata. `order` preserves the established menu order, which
 * intentionally differs from the Ctrl+Enter cycle's DONE/CANCELLED tail.
 */
const TASK_SLASH_COMMAND_METADATA = {
  TODO: {
    order: 0,
    label: 'TODO — Mark as to-do',
    aliases: ['task', 'checkbox', 'checklist', 'later'],
    icon: Square,
  },
  DOING: {
    order: 1,
    label: 'DOING — Mark as in progress',
    aliases: ['now'],
    icon: SquareDot,
  },
  DONE: {
    order: 3,
    label: 'DONE — Mark as complete',
    icon: SquareCheck,
  },
  CANCELLED: {
    order: 2,
    label: 'CANCELLED — Mark as cancelled',
    icon: SquareX,
  },
} satisfies Record<TodoState, TaskSlashCommandMetadata>

const TASK_SLASH_COMMANDS: PickerItem[] = Object.entries(TASK_SLASH_COMMAND_METADATA)
  .toSorted(([, a], [, b]) => a.order - b.order)
  .map(([state, { order: _, ...row }]) =>
    Object.assign({ id: state.toLowerCase(), category: 'slashCommand.categories.tasks' }, row),
  )

/** The names of `/date` that are a day too, which its picker opens on. */
const DATE_WORDS = ['today', 'tomorrow']

export const SLASH_COMMANDS: PickerItem[] = [
  ...TASK_SLASH_COMMANDS,
  {
    id: 'date',
    label: 'DATE — Link to a date page',
    aliases: [...DATE_WORDS, 'calendar'],
    category: 'slashCommand.categories.dates',
    icon: Calendar,
  },
  {
    id: 'due',
    label: 'DUE — Set due date on block',
    aliases: ['duedate', 'deadline', 'reminder'],
    category: 'slashCommand.categories.dates',
    icon: DATE_ICONS.due,
  },
  {
    id: 'schedule',
    label: 'SCHEDULED — Set scheduled date on block',
    category: 'slashCommand.categories.dates',
    icon: DATE_ICONS.scheduled,
  },
  {
    id: 'h1',
    label: 'Heading 1 — Large heading',
    aliases: ['h1', 'title'],
    category: 'slashCommand.categories.structure',
    icon: Heading1,
  },
  {
    id: 'h2',
    label: 'Heading 2 — Medium heading',
    aliases: ['h2'],
    category: 'slashCommand.categories.structure',
    icon: Heading2,
  },
  {
    id: 'h3',
    label: 'Heading 3 — Small heading',
    aliases: ['h3'],
    category: 'slashCommand.categories.structure',
    icon: Heading3,
  },
  {
    id: 'link',
    label: 'LINK — Insert page link',
    aliases: ['page', 'mention'],
    category: 'slashCommand.categories.references',
    icon: Link2,
  },
  {
    id: 'block-ref',
    label: 'BLOCK-REF — Insert block reference',
    category: 'slashCommand.categories.references',
    icon: Parentheses,
  },
  {
    id: 'tag',
    label: 'TAG — Insert tag reference',
    category: 'slashCommand.categories.references',
    icon: Tag,
  },
  // Mark slash commands. Each toggles its mark at the caret, so
  // the text typed next carries it. Wired in `useSlashCommandMarks`.
  {
    id: 'bold',
    label: 'BOLD — Bold text',
    category: 'slashCommand.categories.formatting',
    icon: Bold,
    keys: 'Ctrl + B',
  },
  {
    id: 'italic',
    label: 'ITALIC — Italic text',
    category: 'slashCommand.categories.formatting',
    icon: Italic,
    keys: 'Ctrl + I',
  },
  {
    id: 'code-mark',
    label: 'INLINE CODE — Code inside a line of text',
    category: 'slashCommand.categories.formatting',
    icon: Code,
    shortcutId: 'inlineCode',
  },
  {
    id: 'strike',
    label: 'STRIKE — Strikethrough text',
    category: 'slashCommand.categories.formatting',
    icon: Strikethrough,
    shortcutId: 'strikethrough',
  },
  {
    id: 'highlight',
    label: 'HIGHLIGHT — Highlight text',
    category: 'slashCommand.categories.formatting',
    icon: Highlighter,
    shortcutId: 'highlight',
  },
  {
    id: 'code',
    label: 'CODE — Insert code block',
    aliases: ['codeblock', 'mermaid', 'diagram'],
    category: 'slashCommand.categories.structure',
    icon: Code,
  },
  {
    id: 'effort',
    label: 'EFFORT — Set effort estimate (15m/30m/1h/2h/4h/1d)',
    category: 'slashCommand.categories.properties',
    icon: Timer,
  },
  {
    id: 'assignee',
    label: 'ASSIGNEE — Set assignee',
    category: 'slashCommand.categories.properties',
    icon: UserCircle,
  },
  {
    id: 'location',
    label: 'LOCATION — Set location',
    category: 'slashCommand.categories.properties',
    icon: MapPin,
  },
  {
    id: 'repeat',
    label: 'REPEAT — Set recurrence (daily/weekly/monthly/+Nd)',
    aliases: ['recurring'],
    category: 'slashCommand.categories.repeat.cadence',
    icon: Repeat,
  },
  {
    id: 'template',
    label: 'TEMPLATE — Insert block template',
    category: 'slashCommand.categories.templates',
    icon: LayoutTemplate,
  },
  {
    id: 'quote',
    label: 'QUOTE — Insert blockquote',
    category: 'slashCommand.categories.structure',
    icon: Quote,
  },
  {
    id: 'callout',
    label: 'CALLOUT — Insert callout block',
    category: 'slashCommand.categories.structure',
    icon: Info,
  },
  {
    id: 'table',
    label: 'TABLE — Insert table',
    category: 'slashCommand.categories.structure',
    icon: Grid3x3,
  },
  {
    id: 'bullet-list',
    label: 'BULLET LIST — Insert unordered list',
    aliases: ['ul'],
    category: 'slashCommand.categories.structure',
    icon: List,
  },
  {
    id: 'numbered-list',
    label: 'NUMBERED LIST — Insert ordered list',
    aliases: ['ol'],
    category: 'slashCommand.categories.structure',
    icon: ListOrdered,
  },
  {
    id: 'divider',
    label: 'DIVIDER — Insert horizontal rule',
    aliases: ['line', 'hr'],
    category: 'slashCommand.categories.structure',
    icon: Minus,
  },
  {
    id: 'footnote',
    label: 'FOOTNOTE — Insert a numbered note',
    aliases: ['note'],
    category: 'slashCommand.categories.structure',
    icon: Superscript,
  },
  {
    // "Turn into" parent entry. Typing `/turn` surfaces the
    // block-type conversion list (TURN_INTO_COMMANDS), which converts the
    // current block's cursor node (paragraph, H1–H3, quote, code, ordered
    // list, callout). Modeled as an inline-expanded family like the
    // heading/callout variants, not a nested submenu.
    id: 'turn',
    label: 'TURN INTO — Convert this block to another type',
    aliases: ['text', 'paragraph'],
    category: 'slashCommand.categories.structure',
    icon: Replace,
  },
  {
    // Duplicate the current block + its subtree, inserting the
    // copy right after the original at the same depth. Fires the SAME
    // `duplicateBlock` store action the context-menu "Duplicate" row and the
    // `Ctrl+Shift+J` keyboard binding use.
    id: 'duplicate',
    label: 'DUPLICATE — Copy this block and its subtree',
    category: 'slashCommand.categories.structure',
    icon: CopyPlus,
  },
  {
    id: 'move',
    label: 'MOVE — Move this block to another page',
    category: 'slashCommand.categories.structure',
    icon: FileOutput,
  },
  {
    id: 'query',
    label: 'QUERY — Insert embedded query block',
    category: 'slashCommand.categories.queries',
    icon: Search,
  },
  {
    // `{{embed ((ULID))}}`. Sits one line below `/query` and mirrors
    // it: pick a target, the block's content becomes the token, `StaticBlock`
    // sniffs it on the next static render.
    //
    // Deliberately NOT a modifier on the `((` BlockRefPicker. That picker is
    // a caret-position, INLINE affordance — it inserts an atom into the middle
    // of a sentence. An embed is a whole-block render: the container replaces
    // the block's rendered output entirely, the way `{{query …}}` does. A
    // modifier would make one keystroke sequence produce either an inline atom
    // or a block-level takeover depending on a key the user may not have
    // noticed holding, and "I typed a sentence and now my sentence is gone" is
    // the class of surprise this feature can least afford.
    id: 'embed',
    label: 'EMBED — Embed a block or page inline',
    category: 'slashCommand.categories.references',
    icon: Blocks,
  },
  {
    id: 'attach',
    label: 'ATTACH — Attach file to block',
    aliases: ['image', 'photo', 'picture', 'pdf', 'camera', 'video', 'upload'],
    category: 'slashCommand.categories.references',
    icon: Paperclip,
  },
  {
    id: 'voice',
    label: 'VOICE — Record a voice note',
    aliases: ['audio'],
    category: 'slashCommand.categories.references',
    icon: Mic,
  },
  {
    id: 'meeting',
    label: 'MEETING — Add a meeting page with its recording',
    category: 'slashCommand.categories.references',
    icon: Users,
  },
  {
    // The browse-grid emoji picker. The inline `:` typeahead
    // handles fast keyboard insertion of a known shortcode; `/emoji` opens
    // the searchable categorized dialog for when you don't know it. Both
    // share the same dataset + Recents store. Opening the dialog is handled
    // by `openEmojiPicker` (mirrors `/query` → `openQueryBuilder`).
    id: 'emoji',
    label: 'EMOJI — Insert emoji from picker',
    category: 'slashCommand.categories.references',
    icon: Smile,
  },
  {
    id: 'help',
    label: 'HELP — Shortcuts and syntax',
    category: 'slashCommand.categories.help',
    icon: CircleHelp,
  },
]

export const PRIORITY_COMMANDS: PickerItem[] = [
  {
    id: 'priority-high',
    label: 'PRIORITY 1 — Set high priority',
    aliases: ['p1', 'important', 'urgent'],
    category: 'slashCommand.categories.tasks',
    icon: Signal,
  },
  {
    id: 'priority-medium',
    label: 'PRIORITY 2 — Set medium priority',
    aliases: ['p2'],
    category: 'slashCommand.categories.tasks',
    icon: Signal,
  },
  {
    id: 'priority-low',
    label: 'PRIORITY 3 — Set low priority',
    aliases: ['p3'],
    category: 'slashCommand.categories.tasks',
    icon: Signal,
  },
]

/** Heading 1 to 3 are in `SLASH_COMMANDS`, which the menu shows before you type. */
export const HEADING_COMMANDS: PickerItem[] = [
  {
    id: 'h4',
    label: 'Heading 4',
    aliases: ['h4'],
    category: 'slashCommand.categories.structure',
    icon: Heading4,
  },
  {
    id: 'h5',
    label: 'Heading 5',
    aliases: ['h5'],
    category: 'slashCommand.categories.structure',
    icon: Heading5,
  },
  {
    id: 'h6',
    label: 'Heading 6',
    aliases: ['h6'],
    category: 'slashCommand.categories.structure',
    icon: Heading6,
  },
]

export const REPEAT_COMMANDS: PickerItem[] = [
  {
    id: 'repeat-daily',
    label: 'REPEAT DAILY — Every day',
    category: 'slashCommand.categories.repeat.cadence',
    icon: Repeat,
  },
  {
    id: 'repeat-weekly',
    label: 'REPEAT WEEKLY — Every week',
    category: 'slashCommand.categories.repeat.cadence',
    icon: Repeat,
  },
  {
    id: 'repeat-monthly',
    label: 'REPEAT MONTHLY — Every month',
    category: 'slashCommand.categories.repeat.cadence',
    icon: Repeat,
  },
  {
    id: 'repeat-yearly',
    label: 'REPEAT YEARLY — Every year',
    category: 'slashCommand.categories.repeat.cadence',
    icon: Repeat,
  },
  {
    id: 'repeat-.+daily',
    label: 'REPEAT DAILY (from completion) — Days from when done',
    category: 'slashCommand.categories.repeat.anchoring',
    icon: Repeat,
  },
  {
    id: 'repeat-.+weekly',
    label: 'REPEAT WEEKLY (from completion) — Weeks from when done',
    category: 'slashCommand.categories.repeat.anchoring',
    icon: Repeat,
  },
  {
    id: 'repeat-.+monthly',
    label: 'REPEAT MONTHLY (from completion) — Months from when done',
    category: 'slashCommand.categories.repeat.anchoring',
    icon: Repeat,
  },
  {
    id: 'repeat-++daily',
    label: 'REPEAT DAILY (catch-up) — Advance to next future date',
    category: 'slashCommand.categories.repeat.anchoring',
    icon: Repeat,
  },
  {
    id: 'repeat-++weekly',
    label: 'REPEAT WEEKLY (catch-up) — Advance to next future date',
    category: 'slashCommand.categories.repeat.anchoring',
    icon: Repeat,
  },
  {
    id: 'repeat-++monthly',
    label: 'REPEAT MONTHLY (catch-up) — Advance to next future date',
    category: 'slashCommand.categories.repeat.anchoring',
    icon: Repeat,
  },
  {
    id: 'repeat-remove',
    label: 'REPEAT REMOVE — Clear recurrence',
    category: 'slashCommand.categories.repeat.anchoring',
    icon: Repeat,
  },
]

export const EFFORT_COMMANDS: PickerItem[] = [
  {
    id: 'effort-15m',
    label: 'EFFORT 15m — 15 minutes',
    category: 'slashCommand.categories.properties',
    icon: Timer,
  },
  {
    id: 'effort-30m',
    label: 'EFFORT 30m — 30 minutes',
    category: 'slashCommand.categories.properties',
    icon: Timer,
  },
  {
    id: 'effort-1h',
    label: 'EFFORT 1h — 1 hour',
    category: 'slashCommand.categories.properties',
    icon: Timer,
  },
  {
    id: 'effort-2h',
    label: 'EFFORT 2h — 2 hours',
    category: 'slashCommand.categories.properties',
    icon: Timer,
  },
  {
    id: 'effort-4h',
    label: 'EFFORT 4h — 4 hours',
    category: 'slashCommand.categories.properties',
    icon: Timer,
  },
  {
    id: 'effort-1d',
    label: 'EFFORT 1d — 1 day',
    category: 'slashCommand.categories.properties',
    icon: Timer,
  },
  // No `effort-custom`: effort is a fixed-option SELECT (15m…1d), so
  // the backend rejects any value outside those options. A free-text "Custom…"
  // effort could never persist, so the misleading affordance was removed.
]

export const ASSIGNEE_COMMANDS: PickerItem[] = [
  {
    id: 'assignee-me',
    label: 'ASSIGNEE Me — Assign to me',
    category: 'slashCommand.categories.properties',
    icon: UserCircle,
  },
  {
    id: 'assignee-custom',
    label: 'ASSIGNEE Custom... — Enter custom assignee',
    category: 'slashCommand.categories.properties',
    icon: UserCircle,
  },
]

export const LOCATION_COMMANDS: PickerItem[] = [
  {
    id: 'location-office',
    label: 'LOCATION Office — Office',
    category: 'slashCommand.categories.properties',
    icon: MapPin,
  },
  {
    id: 'location-home',
    label: 'LOCATION Home — Home',
    category: 'slashCommand.categories.properties',
    icon: MapPin,
  },
  {
    id: 'location-remote',
    label: 'LOCATION Remote — Remote',
    category: 'slashCommand.categories.properties',
    icon: MapPin,
  },
  {
    id: 'location-custom',
    label: 'LOCATION Custom... — Enter custom location',
    category: 'slashCommand.categories.properties',
    icon: MapPin,
  },
]

export const REPEAT_END_COMMANDS: PickerItem[] = [
  {
    id: 'repeat-until',
    label: 'REPEAT UNTIL — Stop repeating after a date',
    category: 'slashCommand.categories.repeat.endCondition',
    icon: CalendarX,
  },
  {
    id: 'repeat-limit-5',
    label: 'REPEAT LIMIT 5 — Stop after 5 occurrences',
    category: 'slashCommand.categories.repeat.endCondition',
    icon: Hash,
  },
  {
    id: 'repeat-limit-10',
    label: 'REPEAT LIMIT 10 — Stop after 10 occurrences',
    category: 'slashCommand.categories.repeat.endCondition',
    icon: Hash,
  },
  {
    id: 'repeat-limit-20',
    label: 'REPEAT LIMIT 20 — Stop after 20 occurrences',
    category: 'slashCommand.categories.repeat.endCondition',
    icon: Hash,
  },
  {
    id: 'repeat-limit-remove',
    label: 'REPEAT LIMIT REMOVE — Clear end condition',
    category: 'slashCommand.categories.repeat.endCondition',
    icon: Hash,
  },
]

export const CALLOUT_COMMANDS: PickerItem[] = [
  {
    id: 'callout-info',
    label: 'CALLOUT INFO — Blue info callout',
    category: 'slashCommand.categories.structure',
    icon: Info,
  },
  {
    id: 'callout-warning',
    label: 'CALLOUT WARNING — Amber warning callout',
    category: 'slashCommand.categories.structure',
    icon: AlertTriangle,
  },
  {
    id: 'callout-tip',
    label: 'CALLOUT TIP — Green tip callout',
    category: 'slashCommand.categories.structure',
    icon: Lightbulb,
  },
  {
    id: 'callout-error',
    label: 'CALLOUT ERROR — Red error callout',
    category: 'slashCommand.categories.structure',
    icon: XCircle,
  },
  {
    id: 'callout-note',
    label: 'CALLOUT NOTE — Gray note callout',
    category: 'slashCommand.categories.structure',
    icon: StickyNote,
  },
]

/**
 * "Turn into" block-type conversion options.
 *
 * Single source of truth shared by the `/turn` slash family (surfaced via
 * `searchSlashCommands`) and the "Turn into ▸" group in the block
 * context-menu. Each `id` is `turn-<type>`; the structural slash handler
 * (`useSlashCommandStructural`) and the context-menu conversion callback
 * both dispatch off the same `id` via `turnIdToBlockType`, so the conversion
 * logic lives in one place and is never duplicated.
 *
 * `blockType` is the canonical type token used to compute the active-type
 * indication (highlighting the current block's type in the menu).
 */
export interface TurnIntoOption {
  /** Slash/menu item id: `turn-paragraph`, `turn-h1`, … */
  id: string
  /** Canonical block-type token for active-state matching. */
  blockType: string
  /** Short menu label (the context-menu localises via i18n; this is the fallback). */
  label: string
  /** Always set — non-optional so `TURN_INTO_COMMANDS` satisfies `PickerItem`. */
  icon: NonNullable<PickerItem['icon']>
}

export const TURN_INTO_OPTIONS: TurnIntoOption[] = [
  { id: 'turn-paragraph', blockType: 'paragraph', label: 'Text', icon: Pilcrow },
  { id: 'turn-h1', blockType: 'h1', label: 'Heading 1', icon: Heading1 },
  { id: 'turn-h2', blockType: 'h2', label: 'Heading 2', icon: Heading2 },
  { id: 'turn-h3', blockType: 'h3', label: 'Heading 3', icon: Heading3 },
  { id: 'turn-quote', blockType: 'quote', label: 'Quote', icon: Quote },
  { id: 'turn-code', blockType: 'code', label: 'Code block', icon: Code },
  {
    id: 'turn-numbered-list',
    blockType: 'numbered-list',
    label: 'Ordered list',
    icon: ListOrdered,
  },
  { id: 'turn-bullet-list', blockType: 'bullet-list', label: 'Bullet list', icon: List },
  { id: 'turn-callout', blockType: 'callout', label: 'Callout', icon: Info },
]

/**
 * i18n label key for a "Turn into" target. Block-type tokens are kebab-case
 * (e.g. `numbered-list`), but translation keys follow the camelCase
 * `namespace.name` convention — so we camelCase the dynamic segment. Shared by
 * the block context menu and its i18n test so the two never drift.
 */
export function turnIntoTypeKey(blockType: string): string {
  const segment = blockType.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
  return `contextMenu.turnIntoType.${segment}`
}

export const TURN_INTO_COMMANDS: PickerItem[] = TURN_INTO_OPTIONS.map((o) => ({
  id: o.id,
  label: `TURN INTO ${o.label}`,
  aliases: [`turn ${o.label.toLowerCase()}`, `turn ${o.blockType.replaceAll('-', ' ')}`],
  category: 'slashCommand.categories.structure',
  icon: o.icon,
}))

/** The commands a typed query surfaces beside `SLASH_COMMANDS`, in menu order. */
const SLASH_COMMAND_FAMILIES: readonly (readonly PickerItem[])[] = [
  PRIORITY_COMMANDS,
  HEADING_COMMANDS,
  REPEAT_COMMANDS,
  REPEAT_END_COMMANDS,
  CALLOUT_COMMANDS,
]

/** Found by their command's own name alone: `/home` at the end of a line is a path. */
const VALUE_COMMANDS: readonly PickerItem[] = [
  ...EFFORT_COMMANDS,
  ...ASSIGNEE_COMMANDS,
  ...LOCATION_COMMANDS,
]

/** Every command the menu can offer: the reference drawer lists these. */
export const ALL_SLASH_COMMANDS: readonly PickerItem[] = [
  ...SLASH_COMMANDS,
  ...SLASH_COMMAND_FAMILIES.flat(),
  ...VALUE_COMMANDS,
  ...TURN_INTO_COMMANDS,
]

/** Between a command's name and what it does, in its label. */
export const NAME_DASH = ' — '

/** What the menu shows a command as: its label up to the dash. */
export function commandName(command: PickerItem): string {
  return command.label.split(NAME_DASH)[0] ?? command.label
}

/** A name without its spaces, as it can be typed too: `/heading2`. */
const typedName = (command: PickerItem) => commandName(command).replaceAll(' ', '')

/** Whether `q`, in lower case, begins `command`'s name, typed either way. */
const beginsName = (command: PickerItem, q: string) =>
  [commandName(command), typedName(command)].some((name) => name.toLowerCase().startsWith(q))

/** The parents that do nothing but open the menu on their own rows (`openFamily`). */
const OPENS_FAMILY = new Set(['turn', 'effort', 'repeat'])

/** `recents` is the slash MRU (`getRecentCommands(RECENT_SLASH_PREFIX)`), shown on an empty query. */
export function searchSlashCommands(
  query: string,
  recents: readonly RecentCommand[],
): PickerItem[] {
  const q = query.toLowerCase()
  if (!q) {
    // Empty query: surface a "Recent" band (top-N most-recently-run
    // commands) above the full catalog so the highest-frequency surface is
    // progressively disclosed instead of dumping all commands flat. The full
    // list still follows below, so everything stays reachable; typing a query
    // bypasses the band entirely (the branch below).
    return [...recentSlashCommands(recents), ...SLASH_COMMANDS]
  }
  const searched = [
    ...SLASH_COMMANDS,
    ...SLASH_COMMAND_FAMILIES.flat(),
    ...VALUE_COMMANDS.filter((c) => beginsName(c, q)),
    // The option labels embed their target-type name ("TURN INTO Heading 1",
    // "TURN INTO Quote", …), so searching them for any other query would
    // duplicate the type commands in `/heading`, `/quote` or `/code`.
    ...(q.startsWith('turn') ? TURN_INTO_COMMANDS : []),
  ]
  // Rows that match alike keep the catalogue's order.
  const baseSort = () => 0
  // At one rank, the name comes before an alias, and an alias before what the command does. An
  // alias ranks no higher than a word of a name: `/rem` is REPEAT REMOVE, not DUE's `reminder`.
  const threshold = rankings.WORD_STARTS_WITH
  const hits = matchSorter(searched, q, {
    threshold,
    baseSort,
    keys: [
      (c) => [commandName(c), typedName(c)],
      { key: 'aliases', maxRanking: threshold },
      'label',
    ],
  })
  if (hits.length === 0) {
    // An abbreviation of a command's first word (`hl`, `tmpl`). The rest of the
    // label is left out: a long one holds the letters of almost any word in order.
    return matchSorter(searched, q, { baseSort, keys: [(c) => commandName(c).replace(/ .*/, '')] })
  }
  const days = DATE_WORDS.filter((day) => day.startsWith(q))
  const word = days.length === 1 ? days[0] : undefined
  return (
    hits
      // A parent's own name lists its rows, so the parent would only list them again.
      .filter(
        ({ id }) =>
          !OPENS_FAMILY.has(id) || !hits.some((c) => c.id.startsWith(`${id}-`) && beginsName(c, q)),
      )
      .map((c) => (c.id === 'date' && word !== undefined ? Object.assign({}, c, { word }) : c))
  )
}

/**
 * The `::` picker's items: the keys in use in `spaceId`, folded-matched against `query`,
 * then the ones only defined there, then `query` itself as a new one.
 */
export async function searchPropertyKeys(
  query: string,
  spaceId: string | null,
): Promise<PickerItem[]> {
  try {
    // Share the module-level cache from
    // `src/lib/property-keys-cache.ts` instead of firing a fresh
    // `list_property_keys` IPC on every keystroke. The cache also
    // dedupes concurrent fetches and invalidates on
    // `block:properties-changed`.
    const keys = await getPropertyKeys(spaceId)
    if (query === '') return keys.map((k) => ({ id: k, label: k }))
    // `propertyChoices` loads them: until then, no name is known to be new.
    const defs = queryClient.getQueryData<PropertyDefinition[]>(propertyDefsQueryKey(spaceId))
    const isOwn = (key: string) =>
      !isInternalPropertyKey(key) && !FOLDED_RESERVED_KEYS.has(foldPropertyKey(key))
    const unused = (defs ?? []).map(({ key }) => key).filter((k) => isOwn(k) && !keys.includes(k))
    const known = [...keys, ...unused]
    const rows: PickerItem[] = known
      .filter((k) => matchesSearchFolded(k, query))
      .map((k) => ({ id: k, label: k }))
    const isNew = !known.some((k) => foldPropertyKey(k) === foldPropertyKey(query))
    if (defs !== undefined && isNew && isInlinePropertyKey(query) && isOwn(query))
      rows.push({ id: '__create__', label: query, isCreate: true })
    return rows
  } catch {
    return []
  }
}
