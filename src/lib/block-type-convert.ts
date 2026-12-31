/**
 * Block-type conversion ("Turn into").
 *
 * Single source of truth for converting a block's markdown content from one
 * structural type to another. Shared by:
 *   - the `/turn` slash family (`useSlashCommandStructural`), which converts
 *     the focused block's content, and
 *   - the "Turn into ▸" group in the block context-menu, which converts the
 *     right-clicked / long-pressed block (which may not be the focused one).
 *
 * The conversion operates on the block's markdown content — the same
 * read-modify-write the existing structural slash handlers use via
 * `applyContentEdit` (e.g. `# ` for headings, `> ` for quotes). This is NOT a
 * destructive whole-block mass-convert: it strips the leading block marker of
 * the first line and applies the new one, leaving the inline text intact.
 * Code-block conversion uses fenced ``` syntax so it round-trips through the
 * markdown parser/serializer like any other block.
 *
 * `numbered-list` / `bullet-list` targets do NOT re-mark the text here:
 * list-ness is the `listStyle` block property
 * (`src/lib/list-style.ts`). Callers apply `listStyleForBlockType` +
 * `setListStyle` alongside the content edit this function produces.
 */

import { MARKER_INDENT_SRC } from '@/editor/markdown-parse/vocab'
import { codeFence } from '@/editor/markdown-serialize'
import { closesFence } from '@/editor/source-buffer-document'

/** Canonical block-type tokens used by the Turn-into menu. */
export type BlockTypeToken =
  | 'paragraph'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'quote'
  | 'code'
  | 'numbered-list'
  | 'bullet-list'
  | 'callout'

const HEADING_RE = /^(#{1,6})\s+/
// The callout marker, spelled the way the PARSER spells it (`CALLOUT_RE` in
// `markdown-parse/vocab.ts`): `[!TYPE]` NOT followed by `(`, then its optional
// `-` / `+` fold marker (group 1), stripped with it. The refused `(` is the whole
// difference between a marker and a link whose visible
// text starts with `!` — `> [!a](https://example.com)a` is a blockquote holding
// a link, so the Turn-into menu must call it a quote and `stripBlockMarker`
// must leave it alone; stripping `> [!a]` off it would delete the link.
// Both patterns below are built from this one fragment so the module cannot
// drift from itself: whatever is not a callout here IS a plain quote.
const CALLOUT_MARKER_SRC = String.raw`\[![\w-]+\](?!\()([+-]?)`
// Plain blockquote: `> ` not followed by a callout marker.
// content-regex-allow: interpolates a compile-time literal, never user prose
const QUOTE_RE = new RegExp(`^>\\s+(?!${CALLOUT_MARKER_SRC})`)
// content-regex-allow: interpolates a compile-time literal, never user prose
const CALLOUT_RE = new RegExp(`^>\\s+${CALLOUT_MARKER_SRC}\\s*`)
// The two LIST markers carry the parser's marker-indent tolerance
// (`MARKER_INDENT_SRC`, built from `MAX_MARKER_INDENT` — CommonMark's three
// spaces). Without it these disagreed with what the editor actually renders:
// `  - x` parses to a bulletList but reported `'paragraph'` in Turn-into, and
// `stripBlockMarker` left the marker in place. The tolerated indent is part of
// the marker (the parser's item text excludes it too), so it is stripped with
// it. Heading / quote / callout stay anchored at column 0 — so are their parser
// productions, so an indented one is paragraph text on both sides.
// The two patterns below interpolate only `MARKER_INDENT_SRC`, a compile-time
// constant holding the quantifier text ` {0,3}` — no user string ever reaches
// them. Both are `^`-anchored with neither the `g` nor the `m` flag, so each can
// only strip a prefix of a single line; there is no position at which one could
// splice into the middle of a word, unlike an interpolated user string (a
// page title could match inside `Notebook`). Pinned by tests, not just
// asserted here.
// content-regex-allow: interpolates a compile-time quantifier, never user prose
const ORDERED_RE = new RegExp(`^${MARKER_INDENT_SRC}\\d+\\.\\s+`)
// content-regex-allow: interpolates a compile-time quantifier, never user prose
const BULLET_RE = new RegExp(`^${MARKER_INDENT_SRC}[-*+]\\s+`)
/** A code fence's opening run, backticks or tildes, as the parser reads one. */
const FENCE_RE = /^(`{3,}|~{3,})/

/**
 * Strip the leading structural marker from a single line of markdown,
 * returning the bare inline text. Idempotent for already-plain text.
 *
 * Tries each marker pattern against the ORIGINAL line, in the same priority
 * order as {@link detectBlockType}, and strips at most ONE — the first that
 * matches. A block carries exactly one marker (CommonMark's block
 * productions are mutually exclusive at line start), so once that marker is
 * identified, everything after it is the block's own text and must be left
 * alone, even if it happens to start with another marker-like sequence
 * (`# 1. groceries` is a HEADING titled "1. groceries", not a heading around
 * an ordered-list item).
 *
 * Chaining `.replace()` calls instead — each running on the PREVIOUS call's
 * output rather than on `line` — was the bug: after stripping a real `# `,
 * `> `, or `1. ` marker, a later pattern in the chain could match again
 * against the block's own leftover text and strip a SECOND, coincidental
 * "marker" that was never structural, silently losing those characters
 * (`docs/architecture/list-ergonomics.md` § Markdown round-trip).
 */
export function stripBlockMarker(line: string): string {
  if (CALLOUT_RE.test(line)) return line.replace(CALLOUT_RE, '')
  if (HEADING_RE.test(line)) return line.replace(HEADING_RE, '')
  if (QUOTE_RE.test(line)) return line.replace(QUOTE_RE, '')
  if (ORDERED_RE.test(line)) return line.replace(ORDERED_RE, '')
  if (BULLET_RE.test(line)) return line.replace(BULLET_RE, '')
  return line
}

/**
 * Detect the current block type from the first non-empty line of `content`.
 * Used to highlight the active type in the Turn-into menu. Falls back to
 * `'paragraph'` for plain text or unrecognised content.
 */
export function detectBlockType(content: string): BlockTypeToken {
  const line = content.split('\n').find((l) => l.trim() !== '') ?? ''
  if (FENCE_RE.test(line.trimStart())) return 'code'
  if (CALLOUT_RE.test(line)) return 'callout'
  const heading = line.match(HEADING_RE)
  if (heading) {
    const level = (heading[1] as string).length
    return `h${level}` as BlockTypeToken
  }
  if (QUOTE_RE.test(line)) return 'quote'
  if (ORDERED_RE.test(line)) return 'numbered-list'
  if (BULLET_RE.test(line)) return 'bullet-list'
  return 'paragraph'
}

/**
 * Read the inline text lines out of `content`, stripping whatever block
 * marker the first line currently carries (or unwrapping a fenced code
 * block). Quote/callout markers repeat on every line, so continuation lines
 * shed their `> ` prefix too; all other content keeps its trailing lines
 * verbatim so multi-line blocks (code fences, tables, math) never lose text.
 */
function extractLines(content: string): string[] {
  const lines = content.split('\n')
  const first = lines[0] ?? ''
  const fence = FENCE_RE.exec(first.trimStart())?.[1]
  if (fence !== undefined) {
    const inner = lines.slice(1)
    if (closesFence(inner.at(-1) ?? '', { ch: fence.charAt(0), len: fence.length })) inner.pop()
    return inner
  }
  const rest = lines.slice(1)
  if (QUOTE_RE.test(first) || CALLOUT_RE.test(first)) {
    return [stripBlockMarker(first), ...rest.map((l) => l.replace(/^>\s?/, ''))]
  }
  return [stripBlockMarker(first), ...rest]
}

/** `text` with a leading `1. `, `- `, `* ` or `+ ` escaped, so it stays text. */
function escapeListMarker(text: string): string {
  return text.replace(/^(\d+)\. /, '$1\\. ').replace(/^([-*+]) /, '\\$1 ')
}

/** Code and math, whose backslashes are their own, or a sign or line break Markdown has to escape in other text. */
const ESCAPED_RE =
  /(`+)[\s\S]*?\1|\$\$[\s\S]*?\$\$|\$(?![\s\d])(?:\\.|[^$\\\n])+\$|\\([!-/:-@[-`{-~\n])/g

/** `source` as code shows it: Markdown, without the backslashes text needs and code does not. */
export function sourceAsCode(source: string): string {
  return source.replace(ESCAPED_RE, (all, _, sign) => sign ?? all)
}

/**
 * `content` converted to `type` as stored markdown: [`convertBlockText`], with
 * a list marker the text of a heading or quote starts with escaped, as it
 * would otherwise read back as a list item once its marker is gone, and text
 * made code without its escapes.
 */
export function convertBlockContent(
  content: string,
  type: BlockTypeToken,
  calloutType = 'info',
): string {
  const converted = convertBlockText(content, type, calloutType)
  if (type === 'code' && converted !== content) {
    const code = sourceAsCode(converted.slice(4, -4))
    const fence = codeFence(code)
    return `${fence}\n${code}\n${fence}`
  }
  return type === 'paragraph' || type === 'numbered-list' || type === 'bullet-list'
    ? escapeListMarker(converted)
    : converted
}

/**
 * Convert `content` to the target block `type`, returning the new text, for a
 * caller that writes the escapes itself (the source buffer).
 * Re-marks the first line and preserves every trailing line: quote/callout
 * targets re-mark each line (so the whole block stays inside the quote);
 * other targets keep the tail verbatim (markdown lazy continuation keeps it
 * attached to list items). `calloutType` is the variant a `callout` target takes.
 */
export function convertBlockText(
  content: string,
  type: BlockTypeToken,
  calloutType = 'info',
): string {
  if (type === 'code') {
    // Wrap the (marker-stripped) content in a fenced code block. If it is
    // already fenced, leave it as-is.
    if (FENCE_RE.test(content.trimStart())) return content
    return `\`\`\`\n${extractLines(content).join('\n')}\n\`\`\``
  }

  const [text = '', ...rest] = extractLines(content)
  const tail = rest.length > 0 ? `\n${rest.join('\n')}` : ''
  switch (type) {
    // `numbered-list` / `bullet-list` emit no `1. ` / `- ` markdown prefix
    // here. List-ness is the `listStyle` block
    // property (`src/lib/list-style.ts`), set separately by the caller
    // (`listStyleForBlockType` + `setListStyle`) — emitting BOTH a markdown
    // marker AND the property would double-render the marker (the exact
    // "two markers, two renderers" stacking). The
    // content transform for these two targets is therefore identical to
    // `'paragraph'`: strip whatever marker was there, keep the text bare.
    case 'paragraph':
    case 'numbered-list':
    case 'bullet-list': {
      return `${text}${tail}`
    }
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      const level = Number.parseInt(type.slice(1), 10)
      return `${'#'.repeat(level)} ${text}${tail}`
    }
    case 'quote': {
      return [text, ...rest].map((l) => `> ${l}`).join('\n')
    }
    case 'callout': {
      // A change of callout type keeps the callout's fold.
      const fold = CALLOUT_RE.exec(content)?.[1] ?? ''
      const marker = `> [!${calloutType.toUpperCase()}]${fold}`
      return [`${marker} ${text}`, ...rest.map((l) => `> ${l}`)].join('\n')
    }
    default: {
      return content
    }
  }
}

/** Map a `turn-<type>` picker/menu id to its block-type token (or null). */
export function turnIdToBlockType(id: string): BlockTypeToken | null {
  if (!id.startsWith('turn-')) return null
  const token = id.slice('turn-'.length)
  switch (token) {
    case 'paragraph':
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6':
    case 'quote':
    case 'code':
    case 'numbered-list':
    case 'bullet-list':
    case 'callout': {
      return token
    }
    default: {
      return null
    }
  }
}
