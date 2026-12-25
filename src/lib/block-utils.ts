/**
 * Block utility functions — pure helpers with no React dependencies.
 *
 * Extracted from BlockTree.tsx to keep the orchestrator lean.
 */

import { MARKER_INDENT_SRC } from '@/editor/markdown-parse/vocab'
import { taskStateFromMarker, type TodoState } from '@/lib/task-states'

/**
 * Property keys the app writes for its own bookkeeping, never the user's: the
 * list behind [`isInternalPropertyKey`], the one rule for what stays out
 * of property chips, sort and filter pickers, add-property lists and
 * query-table columns. Mirrors the Rust `INTERNAL_PROPERTY_KEYS`,
 * `PDF_PLACE_KEYS` and `CANVAS_KEYS` in `op.rs`.
 *
 * Besides the recurrence and lifecycle keys: the space marker and accent
 * (`is_space`, `accent_color`), the template flags, the list style, the
 * image presentation keys, a page's `bookmark` (its place in the sidebar's bookmarks), `saved_view`, which makes a page
 * a saved view (`src/lib/saved-views.ts`), a page's `icon` (`src/lib/page-icons.ts`), a tag's `tag_properties` (the keys its
 * blocks are offered), its `tag_defaults`, its `tag_referenced_by` (the keys its pages
 * are chosen under) and its `tag_table` (how its page shows them, {@link TAG_TABLE_KEY}),
 * a PDF highlight's or comment's place (`pdf_attachment`, `pdf_page`, `pdf_boxes`; `src/lib/pdf-highlights.ts`),
 * and a canvas page's marker and its cards' place and look (`canvas`,
 * `canvas_rect`, `canvas_shape`, `canvas_color`).
 *
 * Distinct from `NON_DELETABLE_PROPERTIES` in `property-save-utils.ts`,
 * which mirrors `is_builtin_property_key` in `src-tauri/agaric-store/src/op.rs` for
 * deletion guards.
 */
export const INTERNAL_PROPERTY_KEYS: readonly string[] = [
  'repeat',
  'created_at',
  'completed_at',
  'repeat-seq',
  'repeat-origin',
  'is_space',
  'accent_color',
  'template',
  'journal-template',
  'listStyle',
  'image_width',
  'image_alignment',
  'image_caption',
  'attachments',
  'bookmark',
  'saved_view',
  'icon',
  'tag_properties',
  'tag_table',
  'tag_defaults',
  'tag_referenced_by',
  'pdf_attachment',
  'pdf_page',
  'pdf_boxes',
  'canvas',
  'canvas_rect',
  'canvas_shape',
  'canvas_color',
]

/** Holds how a tag's page shows its table (`use-tag-table.ts`). */
export const TAG_TABLE_KEY = 'tag_table'

/**
 * A canvas connector's key is this prefix and its target card's id,
 * internal too. Mirrors the Rust `CANVAS_EDGE_KEY_PREFIX` in `op.rs`.
 */
export const CANVAS_EDGE_KEY_PREFIX = 'canvas_edge_'

const INTERNAL_PROPERTY_KEY_SET: ReadonlySet<string> = new Set(INTERNAL_PROPERTY_KEYS)

/**
 * Whether the app writes this property key for its own bookkeeping: one of
 * [`INTERNAL_PROPERTY_KEYS`] or a canvas connector's key. Filter sites call
 * this rather than testing the list themselves.
 */
export function isInternalPropertyKey(key: string): boolean {
  return INTERNAL_PROPERTY_KEY_SET.has(key) || key.startsWith(CANVAS_EDGE_KEY_PREFIX)
}

/** The internal keys a task's rule and dates sit under, which its property rows edit or show. */
const LISTED_INTERNAL_KEYS: ReadonlySet<string> = new Set([
  'repeat',
  'repeat-seq',
  'repeat-origin',
  'created_at',
  'completed_at',
])

/**
 * Whether a list of the properties a block holds (the Block properties drawer,
 * a page's Properties) shows and counts this key.
 */
export function isListedPropertyKey(key: string): boolean {
  return LISTED_INTERNAL_KEYS.has(key) || !isInternalPropertyKey(key)
}

/**
 * Whether a property of this definition type has an order worth sorting by,
 * the one rule every sort control applies to the user's properties. `number`,
 * `date` and `datetime` order by value; `select` orders by its option text, A to Z in
 * byte order, since the backend has no option-order sort. `text` is left out
 * because the backend orders it by bytes, not by locale (`Zed` before
 * `apple`); `url`, `ref` and `boolean` have no useful order.
 */
export function isSortablePropertyType(valueType: string): boolean {
  return (
    valueType === 'number' ||
    valueType === 'date' ||
    valueType === 'datetime' ||
    valueType === 'select'
  )
}

/**
 * Detect a leading GFM task-list marker on a single block's content and fold it
 * into the separate `todo_state` column. Markers map to the app's fixed
 * cycle, matching the markdown serialize/parse layer:
 *   `- [ ] ` → TODO   `- [/] ` → DOING   `- [x] `/`- [X] ` → DONE
 *   `- [-] ` → CANCELLED   (either `-` or `*` marker)
 *
 * Returns the marker-stripped content and the detected todo state, or the
 * original content with `todoState: null` when there is no leading marker.
 */
// Mirrors `TASK_ITEM_RE` in markdown-parse — same marker alphabet and the same
// marker-indent tolerance, built from the same `MARKER_INDENT_SRC` fragment, so
// a line the parser renders as a task also folds into the `todo_state` column
// here instead of keeping a literal marker in `content`. It differs only in
// requiring a trailing space: the empty `- [ ]` form is handled by the markdown
// layer on full-doc parse, not here (a bare marker with no text never reaches
// `edit`). Like the parser, the tolerated indent belongs to the marker, so
// `content.slice(match[0].length)` strips it along with the marker.
const LEADING_TASK_MARKER_RE = new RegExp(`^${MARKER_INDENT_SRC}[-*] \\[([ xX/-])\\] `)
export function processCheckboxSyntax(content: string): {
  cleanContent: string
  todoState: TodoState | null
} {
  const match = LEADING_TASK_MARKER_RE.exec(content)
  if (match) {
    return {
      cleanContent: content.slice(match[0].length),
      todoState: taskStateFromMarker(match[1] as string),
    }
  }
  return { cleanContent: content, todoState: null }
}
