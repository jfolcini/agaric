/**
 * Roving TipTap editor — exactly ONE instance at all times.
 *
 * Mount on focus (parse → setContent). Unmount on blur (serialize →
 * compare → flush if dirty). Undo history is scoped per mount session
 * via addToHistory:false on content replacement transactions.
 */

import type { Content, Extensions, KeyboardShortcutCommand } from '@tiptap/core'
import Bold from '@tiptap/extension-bold'
import Code from '@tiptap/extension-code'
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight'
import Document from '@tiptap/extension-document'
import HardBreak from '@tiptap/extension-hard-break'
import Heading from '@tiptap/extension-heading'
import Highlight from '@tiptap/extension-highlight'
import HorizontalRule from '@tiptap/extension-horizontal-rule'
import Italic from '@tiptap/extension-italic'
import { BulletList, ListItem, OrderedList } from '@tiptap/extension-list'
import Strike from '@tiptap/extension-strike'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import Text from '@tiptap/extension-text'
import { Placeholder } from '@tiptap/extensions'
import { DOMSerializer, type Node as PMNode } from '@tiptap/pm/model'
import { Selection, type Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { type Editor, Extension, ReactNodeViewRenderer, useEditor } from '@tiptap/react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'

import { CARET_PROPS } from '@/editor/caret-props'
import {
  equationAt,
  posAtTextPoint,
  posOfSpan,
  type TextPoint,
  type TextSpan,
} from '@/editor/click-caret'
import { computeContentDelta, computeLeaveDelta, shouldSplitOnBlur } from '@/editor/content-delta'
import type { ContentDelta } from '@/editor/content-delta'
import {
  AtTagPicker,
  atTagPickerPluginKey,
  hashTagPickerPluginKey,
} from '@/editor/extensions/at-tag-picker'
import { BlockLink } from '@/editor/extensions/block-link'
import {
  BlockLinkPicker,
  type BlockLinkPickerOptions,
  blockLinkPickerPluginKey,
} from '@/editor/extensions/block-link-picker'
import { BlockRef } from '@/editor/extensions/block-ref'
import { BlockRefPicker, blockRefPickerPluginKey } from '@/editor/extensions/block-ref-picker'
import { CalloutBlockquote } from '@/editor/extensions/callout-blockquote'
import { CheckboxInputRule } from '@/editor/extensions/checkbox-input-rule'
import { codeHighlightPlugin } from '@/editor/extensions/code-highlight'
import { CopyForms } from '@/editor/extensions/copy-forms'
import { DividerInputRule } from '@/editor/extensions/divider-input-rule'
import { DropMark } from '@/editor/extensions/drop-mark'
import { EmojiPicker, emojiPickerPluginKey } from '@/editor/extensions/emoji-picker'
import {
  ExternalLink,
  linkAddressBeforeCut,
  linkTypedAddress,
} from '@/editor/extensions/external-link'
import { withFlankingShortcuts } from '@/editor/extensions/flanking-marks'
import { FootnoteRef } from '@/editor/extensions/footnote'
import { HtmlPaste } from '@/editor/extensions/html-paste'
import { Image } from '@/editor/extensions/image'
import { IssueStatusIcon } from '@/editor/extensions/issue-status-icon'
import { KeyEndsFocusReset } from '@/editor/extensions/key-ends-focus-reset'
import {
  ListMarkerDecoration,
  setListMarkerMeta,
  type ListMarkerState,
} from '@/editor/extensions/list-marker-decoration'
import { ListStyleInputRule } from '@/editor/extensions/list-style-input-rule'
import { ListStyleUndo } from '@/editor/extensions/list-style-undo'
import { MarkdownReveal } from '@/editor/extensions/markdown-reveal'
import { MathBlock, MathInline, MathKeys } from '@/editor/extensions/math'
import { MermaidCodeBlockView } from '@/editor/extensions/MermaidCodeBlockView'
import {
  PropertyPicker,
  propertyChoicePluginKey,
  propertyPickerPluginKey,
} from '@/editor/extensions/property-picker'
import { QueryHint } from '@/editor/extensions/query-hint'
import { QueryPicker, queryPickerPluginKey } from '@/editor/extensions/query-picker'
import { RefPaste } from '@/editor/extensions/ref-paste'
import { SlashCommand, slashCommandPluginKey } from '@/editor/extensions/slash-command'
import { TagRef } from '@/editor/extensions/tag-ref'
import { TaskParagraph } from '@/editor/extensions/task-paragraph'
import { TaskPaste } from '@/editor/extensions/task-paste'
import { Underline } from '@/editor/extensions/underline'
import { UndoRedoKeys } from '@/editor/extensions/undo-redo'
import { WordMarks } from '@/editor/extensions/word-marks'
import { WrapSelection } from '@/editor/extensions/wrap-selection'
import { focusSoon } from '@/editor/focus-soon'
import { type FootnoteNumbering, NO_FOOTNOTES } from '@/editor/footnotes'
import { type HeldSelection, heldIn } from '@/editor/held-selection'
import { notifyUnknownNodeTypeToast } from '@/editor/markdown-serialize-toast'
import { parse, serialize } from '@/editor/markdown-serializer'
import { pastedFiles } from '@/editor/pasted-input'
import { openMathSource, selectedMath } from '@/editor/selected-math'
import { cleanupOrphanedPopups } from '@/editor/suggestion-renderer'
import type { PickerItem } from '@/editor/SuggestionList'
import { tableCaret, TableMoveKeys, toCellBelow } from '@/editor/table-edit'
import { toggleCodeBlockSafely } from '@/editor/toggle-code-block-safely'
import type { DocNode } from '@/editor/types'
import { inlineImageIds } from '@/lib/attachment-ref'
import { unresolvedBlockLabel, unresolvedBlockRefLabel } from '@/lib/block-title'
import { isTabIndentEnabled } from '@/lib/editor-preferences'
import { asHighlightColor } from '@/lib/highlight-colors'
import { t } from '@/lib/i18n'
import { tipTapShortcutMap } from '@/lib/keyboard-config'
import type { ListStyle } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { curatedLowlight } from '@/lib/lowlight-curated'
import type { TodoState } from '@/lib/task-states'
import { dispatchBlockCommand } from '@/stores/block-command-bus'
import { picturesEntered, picturesLeft } from '@/stores/removed-pictures'

const suggestionPluginKeys = [
  atTagPickerPluginKey,
  hashTagPickerPluginKey,
  blockLinkPickerPluginKey,
  blockRefPickerPluginKey,
  emojiPickerPluginKey,
  propertyPickerPluginKey,
  propertyChoicePluginKey,
  queryPickerPluginKey,
  slashCommandPluginKey,
]

// The content-delta helpers live in the TipTap-free `content-delta.ts`, so the
// render-path modules (`EditableBlock`, `useEditorBlur`) do not pull this file's
// extension graph onto the cold-start path. Re-exported here only for
// `compute-content-delta-canonicalization.test.ts`.
export { computeContentDelta, shouldSplitOnBlur }
/** @public Re-exported with the helpers above. */
export type { ContentDelta }

// Share the curated lowlight instance with `RichContentRenderer` so bundlers
// only ship one copy of the grammars (see `src/lib/lowlight-curated.ts`).
const lowlight = curatedLowlight

// `editorProps` and the initial `content` are STATIC module-level constants.
// `@tiptap/react`'s `useEditor` (empty-deps path) diffs the supplied options
// against the live editor's by reference (`compareOptions`), so fresh inline
// literals would trigger `setOptions` + view churn on every BlockTree render.
//
// The aria-label resolves via `t()` at MODULE INIT time, which keeps
// `EDITOR_PROPS` a single stable object. A ProseMirror `EditorProps.attributes`
// function would re-resolve per apply, but TipTap's `createView` SPREADS
// `editorProps.attributes` as a plain object, so a function silently discards
// every attribute (pinned by `use-roving-editor.test.ts`). There is no
// language switch in production (`lng` stays 'en'), so the module-scope read is
// an accepted trade-off: a future language change takes effect when the editor
// is recreated, like the frozen shortcut bindings below.
const EDITOR_PROPS = {
  attributes: {
    role: 'textbox',
    'aria-multiline': 'true',
    'aria-label': t('editor.blockEditorLabel'),
    // The block's content runs and mirrors in the direction of its first strong letter.
    dir: 'auto',
    // Soft-keyboard configuration for the prose-first block editor. Enter
    // creates a new block, so hint the keyboard's action key as "enter";
    // notes are prose, so capitalize sentences and enable autocorrect /
    // spellcheck. `inputmode: text` keeps the standard text keyboard.
    enterkeyhint: 'enter',
    autocapitalize: 'sentences',
    autocorrect: 'on',
    spellcheck: 'true',
    inputmode: 'text',
  },
  ...CARET_PROPS,
  // `EditableBlock` attaches the files. A paste nobody takes sends the focus out of the text for
  // 50 ms, to catch what ProseMirror cannot read, and the keys pressed meanwhile are lost.
  handlePaste: (_view: EditorView, event: ClipboardEvent): boolean =>
    event.clipboardData !== null && pastedFiles(event.clipboardData).length > 0,
} as const

const INITIAL_CONTENT: Content = { type: 'doc', content: [{ type: 'paragraph' }] }

// ── Configurable formatting shortcuts ────────────────────────────────────
// NOTE: the bindings below are FROZEN at editor creation. TipTap builds its
// keymap exactly once from `addKeyboardShortcuts()`, so a Settings rebind only
// applies to editors created afterwards (in practice: after an app reload) —
// unlike the document-level listeners that route through
// `matchesShortcutBinding` on every keydown. Pinned by the "shortcut bindings
// are frozen at editor creation" test in
// `__tests__/use-roving-editor.test.ts`; live rebinding would need a
// `handleKeyDown` plugin prop instead of a static keymap.

/** Inline Code with configurable shortcut to toggle inline code. @internal Exported for testing. */
export const CodeWithShortcut = Code.extend({
  addKeyboardShortcuts() {
    return tipTapShortcutMap('inlineCode', () => this.editor.commands.toggleCode())
  },
})

/** Strike with configurable shortcut to toggle strikethrough. @internal Exported for testing. */
export const StrikeWithShortcut = Strike.extend({
  addKeyboardShortcuts() {
    return tipTapShortcutMap('strikethrough', () => this.editor.commands.toggleStrike())
  },
})

/** Highlight with configurable shortcut to toggle highlight. @internal Exported for testing. */
export const HighlightWithShortcut = Highlight.extend({
  // A highlight's colour: null is the theme's default. Drawn by
  // `mark[data-highlight-color]` in index.css from its token pair.
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (element: HTMLElement) =>
          asHighlightColor(element.getAttribute('data-highlight-color')),
        renderHTML: (attributes: { color?: unknown }) => {
          const color = asHighlightColor(attributes.color)
          return color ? { 'data-highlight-color': color } : {}
        },
      },
    }
  },
  addKeyboardShortcuts() {
    return tipTapShortcutMap('highlight', () => this.editor.commands.toggleHighlight())
  },
})

/**
 * Heading with its own default keyboard shortcuts stripped. @internal Exported for testing.
 *
 * `@tiptap/extension-heading` ships hardcoded `Mod-Alt-1`…`Mod-Alt-6`
 * bindings, the same chord as the catalog's `heading1`-`heading6` defaults.
 * ProseMirror's keymap plugin only calls `preventDefault()`, not
 * `stopPropagation()`, so the keydown still bubbles to `document`, where
 * `useBlockTreeKeyboardShortcuts`'s own `heading{level}` handler (via
 * `matchesShortcutBinding`, so it honors a live Settings rebind) ALSO matches
 * and converts the block through a separate markdown-text path
 * (`applyContentEdit`): one keystroke would fire BOTH. Stripping TipTap's
 * shortcuts here, rather than wrapping them with `tipTapShortcutMap` (frozen at
 * editor creation, see the NOTE above), keeps headings on the single,
 * live-rebindable path.
 */
export const HeadingWithoutDefaultShortcuts = Heading.extend({
  addKeyboardShortcuts() {
    return {}
  },
})

/**
 * `name → value` for every attribute on `el`. Used to snapshot what a spec
 * render produced, so a later sync can tell the node view's OWN attributes
 * apart from whatever else has since written to the live element.
 */
function attributeMap(el: Element): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of el.getAttributeNames()) out[name] = el.getAttribute(name) ?? ''
  return out
}

/** Split a `class` attribute value into its tokens (`''`/`undefined` → none). */
function classTokens(value: string | undefined): string[] {
  return value ? value.split(/\s+/).filter(Boolean) : []
}

/**
 * Move `el`'s `class` from the token set `prev` to the token set `next`,
 * touching nothing else. `class` on a node view's outer element is shared with
 * prosemirror-view (`ProseMirror-selectednode`, node-decoration classes), which
 * adds and removes single tokens; a whole-attribute write would drop them.
 */
function patchClassTokens(el: Element, prev: string | undefined, next: string | undefined): void {
  if (prev === next) return
  const prevTokens = classTokens(prev)
  const nextTokens = classTokens(next)
  for (const token of prevTokens) if (!nextTokens.includes(token)) el.classList.remove(token)
  for (const token of nextTokens) if (!prevTokens.includes(token)) el.classList.add(token)
  // `classList.remove` leaves `class=""` behind where the spec render would
  // have emitted no attribute at all; drop it so the live DOM still matches
  // what `getHTML()` serializes (`class: null` parity).
  //
  // Known hole: this fires unconditionally, so a spec that legitimately renders
  // `class: ''` would lose the attribute while `renderSpec` still emits
  // `class=""`. Only reachable on a non-empty→empty transition, and no in-tree
  // writer produces `''`.
  if (el.getAttribute('class') === '') el.removeAttribute('class')
}

// Reused across every `styleProperties` call instead of allocating a fresh
// `<div>` each time: it is never attached to the document (so it never
// affects layout/paint or is observable from outside this module), and each
// call immediately overwrites `cssText` in full before reading it back — no
// state survives between calls for a second caller to see.
const styleProbe = document.createElement('div')

/** The CSS property names set by a `style` attribute value. */
function styleProperties(value: string | undefined): string[] {
  if (!value) return []
  styleProbe.style.cssText = value
  return Array.from(styleProbe.style)
}

/**
 * The `style` counterpart of {@link patchClassTokens}: prosemirror-view appends
 * decoration styles onto the same element's `cssText`, so the sync is per
 * PROPERTY — drop the properties the previous spec render set and no longer
 * does, then write the current ones.
 */
function patchStyleProperties(
  el: HTMLElement,
  prev: string | undefined,
  next: string | undefined,
): void {
  if (prev === next) return
  const nextProps = styleProperties(next)
  for (const prop of styleProperties(prev)) {
    if (!nextProps.includes(prop)) el.style.removeProperty(prop)
  }
  if (next) el.style.cssText += `;${next}`
  // Same unconditional cleanup, with the same known hole, as `patchClassTokens`.
  if (el.getAttribute('style') === '') el.removeAttribute('style')
}

/** Put `indent` ahead of each line of code the selection is in, or take up to as much off if `back`. */
function indentLines(tr: Transaction, indent: string, back: boolean): boolean {
  const { $from, $to } = tr.selection
  const code = $from.parent.textContent
  const first = code.slice(0, $from.parentOffset).lastIndexOf('\n') + 1
  // A line the selection ends right before is not in it.
  const breaks = [...code.slice(first, $to.parentOffset - 1).matchAll(/\n/g)]
  const starts = [first, ...breaks.map(({ index }) => first + index + 1)]
  for (const start of starts.toReversed()) {
    const at = $from.start() + start
    const [spaces = ''] = code.slice(start, start + indent.length).match(/^ */) ?? []
    if (back) tr.delete(at, at + spaces.length)
    else tr.insertText(indent, at)
  }
  return true
}

/** CodeBlockLowlight with configurable shortcut to toggle code blocks. @internal Exported for testing. */
export const CodeBlockWithShortcut = CodeBlockLowlight.extend({
  // `.extend()` copies the parent's `addProseMirrorPlugins` into this config and also
  // binds `this.parent` to the parent's result, so without an override the inherited
  // function runs on top of its own output and installs the highlighter twice. The stock
  // lowlight plugin (key `lowlight$`) gives way to `codeHighlightPlugin`, which
  // re-highlights only the code blocks a transaction changed.
  addProseMirrorPlugins() {
    const stock = (this.parent?.() ?? []).filter(
      (plugin) => !(plugin as unknown as { key: string }).key.startsWith('lowlight$'),
    )
    return [
      ...stock,
      codeHighlightPlugin({
        name: this.name,
        lowlight: this.options.lowlight,
        defaultLanguage: this.options.defaultLanguage,
      }),
    ]
  },
  addKeyboardShortcuts() {
    const parent = this.parent?.() ?? {}
    // TipTap's indent takes a selection for whole lines, and *Tab indents blocks* off leaves Tab to
    // move focus here too.
    const indents =
      (key: 'Tab' | 'Shift-Tab'): KeyboardShortcutCommand =>
      (props) => {
        const { $from, $to, empty } = this.editor.state.selection
        if (!isTabIndentEnabled() || !$from.sameParent($to)) return false
        if (empty || $from.parent.type !== this.type) return parent[key]?.(props) ?? false
        return this.editor.commands.command(({ tr }) =>
          indentLines(tr, ' '.repeat(this.options.tabSize ?? 2), key === 'Shift-Tab'),
        )
      }
    return {
      ...parent,
      // The new line starts under the text of the one above. The spaces of a line with nothing
      // else on it go, so two blank lines still leave the code where it is indented.
      Enter: (props) => {
        const { $from, $to, from, to, empty } = this.editor.state.selection
        if ($from.parent.type !== this.type || !$from.sameParent($to)) return false
        const before = $from.parent.textContent.slice(0, $from.parentOffset)
        const line = before.slice(before.lastIndexOf('\n') + 1)
        const indent = /^[ \t]*/.exec(line)?.[0] ?? ''
        const blank = indent === line ? indent.length : 0
        const atEnd = $from.parentOffset === $from.parent.content.size
        if (empty && atEnd && before.slice(0, before.length - blank).endsWith('\n\n')) {
          if (blank > 0) this.editor.commands.deleteRange({ from: from - blank, to })
          return parent['Enter']?.(props) ?? false
        }
        return this.editor.commands.command(({ tr }) => {
          tr.insertText(`\n${indent}`, from - blank, to).scrollIntoView()
          return true
        })
      },
      Tab: indents('Tab'),
      'Shift-Tab': indents('Shift-Tab'),
      ...tipTapShortcutMap('codeBlock', () => {
        toggleCodeBlockSafely(this.editor as Editor)
        return true
      }),
    }
  },
  // A code block with language `mermaid` renders via a React node view: the
  // rendered diagram (reusing MermaidDiagram) with a raw-source toggle. The
  // block is still a plain `codeBlock(language=mermaid)`, so it round-trips to a
  // ```mermaid fence via the existing markdown serializer.
  //
  // ONLY mermaid gets the React node view: routing every language through it
  // froze the editor on mobile (a React node view's re-render mutates its own
  // subtree, prosemirror-view records and flushes the mutations, and the flush
  // re-renders the node view without end). The mechanism is spelled out in
  // `__tests__/node-view-mobile-freeze.test.ts`.
  //
  // Non-mermaid therefore uses a plain DOM node view, built from the node SPEC
  // rather than hand-copied from `renderHTML` (see `renderFromSpec`).
  // Lowlight's highlighting is applied as decorations inside `contentDOM` and is
  // unaffected.
  addNodeView() {
    const nodeType = this.type
    const isMermaid = (node: PMNode): boolean => node.attrs['language'] === 'mermaid'

    // `spec.toDOM` IS the compiled `renderHTML`, so it carries the extension's
    // configured `HTMLAttributes` AND every `addGlobalAttributes` rule that
    // targets `codeBlock`. Deriving the node view's DOM from it keeps the
    // on-screen DOM from drifting away from serialized HTML (copy/paste,
    // export). A missing `toDOM` means the extension lost its `renderHTML`:
    // fail loudly at editor creation.
    const toDOM = nodeType.spec.toDOM
    if (!toDOM) throw new Error('codeBlock node spec has no toDOM — renderHTML is missing')

    /**
     * Render `node` through the spec. Returns the fresh `<pre>` and the `<code>`
     * content hole inside it.
     */
    const renderFromSpec = (node: PMNode): { dom: HTMLElement; contentDOM: HTMLElement } => {
      const rendered = DOMSerializer.renderSpec(
        document,
        toDOM(node),
        null,
        // `blockArraysIn`: prosemirror-model's `.d.ts` declares `renderSpec`
        // with three parameters but implements a FOURTH, which its own
        // `serializeNodeInner` passes (`node.attrs`) to arm the guard against an
        // attribute value being reused as a DOM spec. Without it this node view
        // would render with the guard disarmed while copy/paste and export
        // render armed. When upstream fixes the declaration, the
        // `@ts-expect-error` becomes unused and fails the build: delete it then.
        // @ts-expect-error — upstream .d.ts omits the implemented 4th parameter
        node.attrs,
      )
      const { contentDOM } = rendered
      if (!contentDOM) throw new Error('codeBlock renderHTML produced no content hole')
      return { dom: rendered.dom as HTMLElement, contentDOM }
    }

    // The mirror image of the plain view's `update` below: tiptap's default
    // `NodeView.update` only refuses when the node TYPE changes, and switching
    // `language` off `mermaid` is an attribute-only change on the SAME type.
    // Without this guard the React view would survive mermaid→javascript as a
    // React node view around a `<pre><code>`, the DOMObserver flush loop this
    // node view exists to avoid. Returning false makes prosemirror rebuild the
    // plain DOM view.
    const renderReact = ReactNodeViewRenderer(MermaidCodeBlockView, {
      update: ({ oldNode, newNode, updateProps }) => {
        if (!isMermaid(newNode)) return false
        // Supplying `update` REPLACES tiptap's own body, which re-renders the
        // React component only when the node identity changed. Calling
        // `updateProps()` unconditionally would re-render on every transaction,
        // rewriting the contentDOM that the DOMObserver flushes straight back —
        // the same never-terminating cycle, confined to mermaid blocks.
        if (oldNode !== newNode) updateProps()
        return true
      },
    })

    return (props) => {
      if (isMermaid(props.node)) return renderReact(props)

      const { dom, contentDOM } = renderFromSpec(props.node)

      // `update()` re-derives attributes from the same spec instead of
      // re-rendering into the live tree: a node view may not swap its `dom` or
      // `contentDOM` after mount without discarding the ProseMirror-managed
      // children and the selection inside them. So the throwaway render is the
      // source of truth for attributes only.
      const syncContentAttributes = (fresh: HTMLElement): void => {
        for (const name of contentDOM.getAttributeNames()) {
          if (!fresh.hasAttribute(name)) contentDOM.removeAttribute(name)
        }
        for (const name of fresh.getAttributeNames()) {
          const value = fresh.getAttribute(name)
          if (value !== null && contentDOM.getAttribute(name) !== value) {
            contentDOM.setAttribute(name, value)
          }
        }
      }

      // The outer `<pre>` needs the same treatment as the content hole, but it
      // CANNOT be swept the way `contentDOM` is: after mount the `<pre>` is
      // shared with prosemirror-view, which writes its own attributes there
      // (node decorations, `ProseMirror-selectednode`). What this node view owns
      // is exactly the set of names the SPEC produced, so the sweep is driven by
      // `specAttrs`, the previous spec render's attributes, which rolls forward
      // on every sync.
      //
      // `class` and `style` are SHARED namespaces: prosemirror-view merges into
      // them token-wise and never re-applies them once decorations stop
      // changing, so a blanket `setAttribute('class', …)` would drop
      // `ProseMirror-selectednode` and every decoration class for good. Both are
      // diffed at the token / property level, spec-render against spec-render:
      // what this node view put there last time is removed, what the spec
      // produces now is added, and anything another writer contributed is left
      // alone.
      //
      // Known hole: a token/property BOTH writers contributed is removed when
      // the spec drops it, as neither side refcounts (prosemirror-view's
      // `patchAttributes` has the same hole); no writer here shares a name.
      let specAttrs = attributeMap(dom)
      const syncOuterAttributes = (fresh: HTMLElement): void => {
        const next = attributeMap(fresh)
        for (const [name, value] of Object.entries(next)) {
          if (name === 'class' || name === 'style') continue
          if (dom.getAttribute(name) !== value) dom.setAttribute(name, value)
        }
        for (const name of Object.keys(specAttrs)) {
          if (name === 'class' || name === 'style') continue
          // `Object.hasOwn`, not `name in next`: `in` walks the prototype chain,
          // so a `<pre constructor="…">` the spec has STOPPED producing would
          // read as still-produced (`'constructor' in {}` is true) and never be
          // removed.
          if (!Object.hasOwn(next, name)) dom.removeAttribute(name)
        }
        patchClassTokens(dom, specAttrs['class'], next['class'])
        patchStyleProperties(dom, specAttrs['style'], next['style'])
        specAttrs = next
      }

      return {
        dom,
        contentDOM,
        update: (node) => {
          // A switch to/from mermaid needs the other node view: refuse the
          // update so prosemirror rebuilds this one.
          if (node.type !== props.node.type || isMermaid(node)) return false
          // One render serves both syncs: `contentDOM` is the content hole
          // INSIDE `dom`, and both helpers only read from the fresh tree.
          const fresh = renderFromSpec(node)
          syncContentAttributes(fresh.contentDOM)
          syncOuterAttributes(fresh.dom)
          return true
        },
      }
    }
  },
})

/** Dispatch a priority custom event on document. Exported for testing. */
export function dispatchPriorityEvent(level: 1 | 2 | 3): void {
  // Route through the typed helper so the event name is the single-source-of-
  // truth constant, not a hand-built literal (the producer/consumer can no
  // longer silently desync on a rename). `SET_PRIORITY_${level}` is a typed key
  // of BLOCK_EVENTS, so a typo here is a compile error.
  dispatchBlockCommand(`SET_PRIORITY_${level}`)
}

/** Custom extension dispatching priority shortcut events. @internal Exported for testing. */
export const PriorityShortcuts = Extension.create({
  name: 'priorityShortcuts',
  addKeyboardShortcuts() {
    return {
      ...tipTapShortcutMap('priority1', () => {
        dispatchPriorityEvent(1)
        return true
      }),
      ...tipTapShortcutMap('priority2', () => {
        dispatchPriorityEvent(2)
        return true
      }),
      ...tipTapShortcutMap('priority3', () => {
        dispatchPriorityEvent(3)
        return true
      }),
    }
  },
})

/**
 * Table cells hold paragraphs only: a Markdown
 * table row stores each cell as one line of inline text (`serializeTable`), so
 * a quote, list, heading or code block typed, pasted or toggled into a cell
 * stays its text instead of failing to save.
 */
const ParagraphTableHeader = TableHeader.extend({ content: 'paragraph+' })
const ParagraphTableCell = TableCell.extend({ content: 'paragraph+' })

/**
 * A line break, but in a table cell, whose text is one line in Markdown: there it, and Enter,
 * go to the cell below (`toCellBelow`).
 */
const HardBreakOutsideCells = HardBreak.extend({
  addCommands() {
    const parent = this.parent?.()
    return {
      setHardBreak: () => (props) =>
        toCellBelow(props.state, props.tr) || (parent?.setHardBreak?.()(props) ?? false),
    }
  },
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      Enter: () => this.editor.isActive('table') && this.editor.commands.setHardBreak(),
    }
  },
})

/** What the extensions both editors share call out to. */
export interface ContentExtensionOptions {
  resolveTagName: (id: string) => string
  resolveBlockTitle: (id: string) => string
  /** A `'deleted'` page link is broken: a press opens its explanation, with Remove inside. */
  resolveBlockStatus: (id: string) => 'active' | 'deleted'
  /** A `'deleted'` tag is broken; the Markdown reveal then draws no `#` beside it. */
  resolveTagStatus: (id: string) => 'active' | 'deleted'
  onNavigate: (id: string) => void
  onTagClick: (id: string) => void
  searchTags: (query: string) => PickerItem[] | Promise<PickerItem[]>
  onCreateTag: (name: string) => Promise<string>
  searchPages: (query: string) => PickerItem[] | Promise<PickerItem[]>
  onCreatePage: (label: string) => Promise<string>
  searchBlockRefs: (query: string) => PickerItem[] | Promise<PickerItem[]>
  /** The block a typed `[[Page#anchor]]` names (#6033); none drops the anchor. */
  findAnchor?: BlockLinkPickerOptions['findAnchor']
  /** The headings `[[Page#` lists; none lists the pages alone. */
  searchHeadings?: BlockLinkPickerOptions['searchHeadings']
  /** `- ` and `1. ` start a list, on which block mode's list-style and checkbox rules build. */
  listInputRules: boolean
  /** The footnote numbering of the page; by default read from page mode's document (#6033). */
  footnotes?: ((doc: PMNode) => FootnoteNumbering) | undefined
}

/**
 * The content nodes, marks, chips and pickers block mode's roving editor and
 * page mode's document share, in the groups each places its own
 * extensions between: `text` (paragraphs, marks), `lists` (quotes, lists),
 * `blocks` (rules, tables, code, headings, history), `inline` (links, math,
 * images) and `chips` (tags, page links and block refs, with their pickers).
 * The order is behaviour, since a later extension's plugins act first: block
 * mode places `MarkdownReveal` between `text` and `lists`, where it was, and
 * page mode (`page-mode-extensions.ts`) after its list keys.
 */
export function contentExtensions(o: ContentExtensionOptions) {
  // Their stock keys make a list inside the block; `turnIntoChord` makes the block a list item.
  const listTypes = [
    OrderedList.extend({ addKeyboardShortcuts: () => ({}) }),
    BulletList.extend({ addKeyboardShortcuts: () => ({}) }),
  ].map((list) => (o.listInputRules ? list : list.extend({ addInputRules: () => [] })))
  const text: Extensions = [
    // Paragraph carrying the GFM task `todoState` attr so parsed checkbox
    // state survives `nodeFromJSON` (the stock Paragraph drops it).
    TaskParagraph,
    Text,
    withFlankingShortcuts(Bold, ['**', '__']),
    withFlankingShortcuts(Italic, ['*', '_']),
    // Code can be bold, struck or a link's words: the stock `_` drops the others on an edit.
    CodeWithShortcut.extend({ excludes: 'code' }),
    withFlankingShortcuts(StrikeWithShortcut, ['~~']),
    withFlankingShortcuts(HighlightWithShortcut, ['==']),
    Underline,
    WrapSelection,
    WordMarks,
  ]
  const lists: Extensions = [
    CalloutBlockquote,
    // Bullet/unordered lists share `ListItem` with ordered ones.
    ...listTypes,
    ListItem,
  ]
  const blocks: Extensions = [
    HorizontalRule,
    Table.configure({ resizable: false }),
    TableRow,
    ParagraphTableHeader,
    ParagraphTableCell,
    TableMoveKeys,
    // Code reads left to right in a right-to-left block too.
    CodeBlockWithShortcut.configure({
      lowlight,
      HTMLAttributes: { dir: 'ltr' },
      // It looks for a next line inside the block alone and adds one; both editors go to the next block.
      exitOnArrowDown: false,
      enableTabIndentation: true,
      tabSize: 2,
    }),
    HeadingWithoutDefaultShortcuts.configure({ levels: [1, 2, 3, 4, 5, 6] }),
    HardBreakOutsideCells,
    UndoRedoKeys,
    KeyEndsFocusReset,
  ]
  const inline: Extensions = [
    ExternalLink,
    IssueStatusIcon,
    // KaTeX math: inline `$…$` and block `$$…$$` atoms (lazy KaTeX).
    MathInline,
    MathBlock,
    MathKeys,
    // Markdown `![alt](url)` image (inline atom, broken-image fallback).
    Image,
    // A `[^label]` footnote reference, numbered by the page.
    FootnoteRef.configure({
      ...(o.footnotes === undefined ? {} : { footnotes: o.footnotes }),
      onNavigate: o.onNavigate,
    }),
  ]
  const chips: Extensions = [
    TagRef.configure({
      resolveName: o.resolveTagName,
      resolveStatus: o.resolveTagStatus,
      onClick: o.onTagClick,
    }),
    BlockLink.configure({
      resolveTitle: o.resolveBlockTitle,
      resolveStatus: o.resolveBlockStatus,
      onNavigate: o.onNavigate,
    }),
    BlockRef.configure({
      // `resolveBlockTitle` is the SAME resolver `BlockLink` gets, so a miss
      // comes back `unresolvedBlockLabel`-shaped (`[[id…]]`) even for a
      // `((ULID))` block ref. Mirrors `renderBlockRef`'s by-value substitution
      // (`@/components/RichContentRenderer/marks/blockRef.tsx`) so the editing
      // surface and the read-only renderer show the same `(( id… ))` shape for
      // the same broken ref.
      resolveContent: (id: string) => {
        const resolved = o.resolveBlockTitle(id)
        return resolved === unresolvedBlockLabel(id) ? unresolvedBlockRefLabel(id) : resolved
      },
      resolveStatus: o.resolveBlockStatus,
      onNavigate: o.onNavigate,
    }),
    AtTagPicker.configure({ items: o.searchTags, onCreate: o.onCreateTag }),
    BlockLinkPicker.configure({
      items: o.searchPages,
      onCreate: o.onCreatePage,
      findAnchor: o.findAnchor,
      searchHeadings: o.searchHeadings,
    }),
    BlockRefPicker.configure({ items: o.searchBlockRefs }),
    RefPaste,
  ]
  return { text, lists, blocks, inline, chips }
}

type Search = (query: string) => PickerItem[] | Promise<PickerItem[]>

/**
 * The `{{embed ` picker's targets, for both editors: one list covers
 * both kinds, since a page IS a block in this data model, so
 * `{{embed ((ULID))}}` addresses either. Pages lead because "embed this page"
 * is the coarser, more common intent; block hits follow.
 */
export async function embedTargets(
  query: string,
  searchPages: Search,
  searchBlockRefs: Search,
): Promise<PickerItem[]> {
  const [pages, blocks] = await Promise.all([searchPages(query), searchBlockRefs(query)])
  const seen = new Set<string>()
  const merged: PickerItem[] = []
  for (const item of [...pages, ...blocks]) {
    // `isCreate` rows offer to CREATE a page — meaningless for an
    // embed, whose whole point is pointing at something that exists.
    if (item.isCreate || seen.has(item.id)) continue
    seen.add(item.id)
    merged.push(item)
  }
  return merged
}

export interface RovingEditorOptions {
  /** Resolve tag ULID → display name */
  resolveTagName?: (id: string) => string
  /** Resolve block/page ULID → display title */
  resolveBlockTitle?: (id: string) => string
  /** Placeholder text for empty blocks */
  placeholder?: string
  /** Return tags matching query (for # picker). */
  searchTags?: (query: string) => PickerItem[] | Promise<PickerItem[]>
  /** Return pages matching query (for [[ picker). */
  searchPages?: (query: string) => PickerItem[] | Promise<PickerItem[]>
  /** Create a new page with the given title. Returns the new block's ULID. */
  onCreatePage?: (label: string) => Promise<string>
  /** Create a new tag with the given name. Returns the new tag's ULID. */
  onCreateTag?: (name: string) => Promise<string>
  /** Called when user clicks a [[block link]] chip to navigate. */
  onNavigate?: (id: string) => void
  /** Called when user clicks an #[ULID] tag chip to navigate. */
  onTagClick?: (id: string) => void
  /** Return slash commands matching query (for / picker). Without it `/` opens none (a canvas card). */
  searchSlashCommands?: (query: string) => PickerItem[] | Promise<PickerItem[]>
  /** Execute a selected slash command. */
  onSlashCommand?: (item: PickerItem) => void
  /** Called when a checkbox (`[ ]`, `[/]`, `[x]`, `[-]`, after `- ` or bare) is typed at the block's start. */
  onCheckbox?: ((state: TodoState | null) => void) | null
  /** What makes the block below the focused one, as Enter does, once `---` made that a divider; null where none can. */
  nextBlock?: (() => (() => void) | null) | undefined
  /** Called when the block-level `1. ` / `- ` list-marker syntax is detected during typing (#4552). */
  onListStyle?: ((style: ListStyle) => void) | null
  /**
   * Default `true`. `false` keeps a typed `- `, `1. ` or leading `[ ] ` as text: a surface with no
   * list style or task state to give the block (a canvas card). Read when the editor is made.
   */
  listInputRules?: boolean
  /** Return property keys matching query (for :: picker). Without it `::` opens none. */
  searchPropertyKeys?: (query: string) => PickerItem[] | Promise<PickerItem[]>
  /** The fixed values of a property, offered after its `key:: `. */
  propertyChoices?: (key: string) => string[]
  /** Called when a property is selected from the :: picker. */
  onPropertySelect?: (item: PickerItem) => void
  /** Return blocks matching query (for (( picker). */
  searchBlockRefs?: (query: string) => PickerItem[] | Promise<PickerItem[]>
  /** The block a typed `[[Page#anchor]]` names (#6033); none drops the anchor. */
  findAnchor?: BlockLinkPickerOptions['findAnchor']
  /** The headings `[[Page#` lists; none lists the pages alone. */
  searchHeadings?: BlockLinkPickerOptions['searchHeadings']
  /** Whether a linked block is active or deleted; a deleted `[[link]]` is broken. */
  resolveBlockStatus?: ((id: string) => 'active' | 'deleted') | undefined
  /** Whether a tag is active or deleted; a deleted tag is broken. */
  resolveTagStatus?: ((id: string) => 'active' | 'deleted') | undefined
  /** The footnote numbering of the page the block is on (#6033). */
  footnotes?: (() => FootnoteNumbering) | undefined
}

/** Options for {@link RovingEditorHandle.mount}. */
export interface MountOptions {
  /**
   * Where to place the caret after the mount focuses the editor.
   * `'end'` → end of the document (e.g. Backspace-delete landing in the
   * previous block); `'start'` → start; a `TextPoint` → where a click on the
   * static block landed; a `TextSpan` → that text selected; a `HeldSelection` → the
   * selection held from the document this one replaces. Omitted → TipTap's default focus behaviour
   * (restore previous selection / document start).
   */
  cursorPlacement?: 'start' | 'end' | TextPoint | TextSpan | HeldSelection | undefined
}

export interface RovingEditorHandle {
  /** The TipTap editor instance (null before first mount). */
  editor: Editor | null
  /**
   * Mount the editor into a block. Parses markdown → PM doc → setContent.
   * Undo history is reset — Ctrl+Z never crosses the mount boundary.
   * `opts.cursorPlacement` positions the caret after focus.
   */
  mount: (blockId: string, markdown: string, opts?: MountOptions) => void
  /**
   * Set the focused block's list marker (bullet / computed ordinal, or
   * `none`). No-op when the editor is unmounted. Called by the focused
   * `EditableBlock` on mount and whenever its listStyle/ordinal changes, so the
   * in-editor marker matches the read-only `StaticBlock` marker. The marker is
   * a decoration outside the document, so it never affects serialized content.
   */
  updateListMarker: (style: ListMarkerState['style'], ordinal: number | undefined) => void
  /**
   * Unmount the editor. Serializes PM doc → markdown. Returns the new
   * markdown string if content changed, or null if unchanged.
   */
  unmount: () => string | null
  /** The block ID currently being edited, or null. */
  activeBlockId: string | null
  /**
   * Read the current editor content as markdown WITHOUT unmounting.
   * Returns null if the editor is not mounted.
   */
  getMarkdown: () => string | null
  /**
   * Split the document at the caret, any selected text deleted first. Returns
   * the markdown before and after the caret, and whether the caret is at the
   * block's very start; null when the editor is unmounted or a node (an image,
   * an equation) is selected. In a table they are the two parts of its text, not a table each.
   * Does NOT split the document itself.
   */
  splitAtCaret: () => { before: string; after: string; atStart: boolean } | null
  /**
   * The text the leave-time flush classifies the edit against: the
   * stored text, or the one `readAsTyped` gave.
   */
  originalMarkdown: string
  /**
   * The block's text as stored: what `mount()` was given or `markCommitted`
   * recorded. `unmount()` reports a change against it, and against
   * `originalMarkdown`.
   */
  storedMarkdown: string
  /** Counts `mount()`: another count than before a save says the text saved was replaced since. */
  mountCount: number
  /**
   * Register a callback invoked on every TipTap `update` event while the editor
   * is mounted, as a pure change SIGNAL (no arguments). Pass `null` to
   * unregister. The callback receives NO serialized markdown: it only
   * signals that the document changed so consumers can (re)arm their debounce
   * timers and serialize the live editor on demand at fire time (via
   * `getMarkdown()`), instead of paying a per-keystroke serialize + React
   * commit.
   */
  setOnUpdate: (cb: (() => void) | null) => void
  /**
   * Rebase the "original markdown" baseline to `markdown` WITHOUT
   * unmounting. After a mid-typing debounced commit persists the current
   * content as an `edit_block` op, the caller marks it committed so a
   * subsequent blur `unmount()` (and the next debounce tick) compute their
   * delta against the freshly-committed text instead of the mount-time text —
   * otherwise blur would re-commit the whole block, doubling the op and the
   * undo entry. No-op when the editor is unmounted (`activeBlockId === null`).
   */
  markCommitted: (markdown: string) => void
  /**
   * Read the mounted block's text as typed when it is left, as page mode reads
   * a new block: `originalMarkdown` becomes `untyped`, a text holding nothing
   * typed, while `storedMarkdown` keeps the stored text, so `unmount()` reports
   * the text even untouched, and a cleared block as cleared. No-op when the
   * editor is unmounted.
   */
  readAsTyped: (untyped: string) => void
}

/** Stands for the caret in a table's text while `splitAtCaret` reads it. */
const CARET_MARK = '\uE0FF'

/**
 * Replace the editor document without adding to undo history.
 * This ensures Ctrl+Z never crosses mount/unmount boundaries.
 * @internal Exported for testing.
 */
export function replaceDocSilently(editor: Editor, json: Record<string, unknown>): void {
  const pmDoc = editor.schema.nodeFromJSON(json)
  const { tr } = editor.state
  tr.replaceWith(0, editor.state.doc.content.size, pmDoc.content)
  tr.setMeta('addToHistory', false)
  editor.view.dispatch(tr)
}

/** `searchBlockRefs` fallback: the picker asks, nothing matches. */
const noBlockRefs = (): Promise<PickerItem[]> => Promise.resolve([])

export function useRovingEditor(options: RovingEditorOptions = {}): RovingEditorHandle {
  const {
    resolveTagName = (id: string) => `#${id.slice(0, 8)}...`,
    // The same helper every real resolver's miss-fallback calls, so this
    // default and the app's resolvers can't drift on the shape.
    resolveBlockTitle = (id: string) => unresolvedBlockLabel(id),
    resolveBlockStatus = () => 'active',
    resolveTagStatus = () => 'active',
    // Callers own the placeholder text and pass the i18n-keyed translation
    // (e.g. BlockTree → t('block.emptyPlaceholder')). The default is empty
    // rather than a hardcoded English string so a caller that forgets it shows
    // no hint instead of bypassing i18n.
    placeholder = '',
    searchTags = () => [],
    searchPages = () => [],
    onCreatePage,
    onCreateTag,
    onNavigate,
    onTagClick,
    searchSlashCommands = () => [],
    onSlashCommand,
    onCheckbox,
    onListStyle,
    nextBlock,
    listInputRules = true,
    searchPropertyKeys = () => [],
    propertyChoices = () => [],
    onPropertySelect,
  } = options

  const activeBlockIdRef = useRef<string | null>(null)
  const originalMarkdownRef = useRef<string>('')
  const storedMarkdownRef = useRef<string>('')
  const mountCountRef = useRef(0)
  // A pure change SIGNAL fired on every TipTap `update` while mounted. It
  // carries NO serialized markdown, to avoid a per-keystroke serialize.
  // Consumers (draft-autosave, content-commit) merely (re)arm their debounce
  // timers here and serialize the live editor ON DEMAND at fire/flush time.
  const onUpdateRef = useRef<(() => void) | null>(null)

  // Refs to hold latest callbacks — extensions capture these at creation
  // time but the refs always point to the current versions, preventing
  // stale closures inside NodeViews.
  const resolveTagNameRef = useRef(resolveTagName)
  // The placeholder is computed live per focused block (template hint vs
  // slash-command hint) but the editor is created once. Keep it in a ref and
  // read it via Placeholder's function form so the decoration reflects the
  // CURRENT placeholder on every commit.
  const placeholderRef = useRef(placeholder)
  const resolveBlockTitleRef = useRef(resolveBlockTitle)
  const resolveBlockStatusRef = useRef(resolveBlockStatus)
  const resolveTagStatusRef = useRef(resolveTagStatus)
  const onNavigateRef = useRef(onNavigate)
  const onTagClickRef = useRef(onTagClick)
  const onCreatePageRef = useRef(onCreatePage)
  const onCreateTagRef = useRef(onCreateTag)
  const onSlashCommandRef = useRef(onSlashCommand)
  const onPropertySelectRef = useRef(onPropertySelect)
  const onCheckboxRef = useRef(onCheckbox)
  const onListStyleRef = useRef(onListStyle)
  const nextBlockRef = useRef(nextBlock)
  const searchBlockRefsRef = useRef(options.searchBlockRefs ?? noBlockRefs)
  const findAnchorRef = useRef(options.findAnchor)
  const searchHeadingsRef = useRef(options.searchHeadings)
  const searchTagsRef = useRef(searchTags)
  const searchPagesRef = useRef(searchPages)
  const searchSlashCommandsRef = useRef(searchSlashCommands)
  const searchPropertyKeysRef = useRef(searchPropertyKeys)
  const propertyChoicesRef = useRef(propertyChoices)
  const footnotesRef = useRef(options.footnotes)
  // Written in a dependency-array-less layout effect (not during render): the
  // mirrors refresh on EVERY commit, before paint and before any passive effect
  // or user event, so the extension closures below always read current values.
  useLayoutEffect(() => {
    resolveTagNameRef.current = resolveTagName
    placeholderRef.current = placeholder
    resolveBlockTitleRef.current = resolveBlockTitle
    resolveBlockStatusRef.current = resolveBlockStatus
    resolveTagStatusRef.current = resolveTagStatus
    onNavigateRef.current = onNavigate
    onTagClickRef.current = onTagClick
    onCreatePageRef.current = onCreatePage
    onCreateTagRef.current = onCreateTag
    onSlashCommandRef.current = onSlashCommand
    onPropertySelectRef.current = onPropertySelect
    onCheckboxRef.current = onCheckbox
    onListStyleRef.current = onListStyle
    nextBlockRef.current = nextBlock
    searchBlockRefsRef.current = options.searchBlockRefs ?? noBlockRefs
    findAnchorRef.current = options.findAnchor
    searchHeadingsRef.current = options.searchHeadings
    searchTagsRef.current = searchTags
    searchPagesRef.current = searchPages
    searchSlashCommandsRef.current = searchSlashCommands
    searchPropertyKeysRef.current = searchPropertyKeys
    propertyChoicesRef.current = propertyChoices
    footnotesRef.current = options.footnotes
  })

  // Build the extensions array EXACTLY ONCE and keep its identity stable across
  // renders. `useEditor` (called below with the default empty deps array) diffs
  // the supplied options against the live editor's via `compareOptions`, which
  // compares the extensions array element-by-element by reference, so fresh
  // `.configure()` instances each render would churn `setOptions` +
  // `view.updateState` on EVERY BlockTree render. This file is plain `.ts`, so
  // the React Compiler does NOT auto-memoize it. Every configured option reads
  // from a ref (`*.current`), so the instances have no reactive inputs.
  // The deps, what the surface has to offer, are the ones a caller never changes.
  const hasCommands = options.searchSlashCommands !== undefined
  const hasPropertyKeys = options.searchPropertyKeys !== undefined
  const extensions = useMemo(() => {
    // oxlint-disable-next-line react/refs -- every ref here is read inside a closure TipTap invokes at edit/paste/render time, never during this render; handing a ref to a consumer that defers the read is the intended use — the resolvers, click handlers, pickers' searches and their creates; see #4406
    const content = contentExtensions({
      resolveTagName: (id: string) => resolveTagNameRef.current(id),
      resolveBlockTitle: (id: string) => resolveBlockTitleRef.current(id),
      resolveBlockStatus: (id: string) => resolveBlockStatusRef.current(id),
      resolveTagStatus: (id: string) => resolveTagStatusRef.current(id),
      onNavigate: (id: string) => onNavigateRef.current?.(id),
      onTagClick: (id: string) => onTagClickRef.current?.(id),
      searchTags: (query: string) => searchTagsRef.current(query),
      onCreateTag: (name: string) => {
        const fn = onCreateTagRef.current
        if (!fn) return Promise.reject(new Error('onCreateTag not provided'))
        return fn(name)
      },
      searchPages: (query: string) => searchPagesRef.current(query),
      onCreatePage: (label: string) => {
        const fn = onCreatePageRef.current
        if (!fn) return Promise.reject(new Error('onCreatePage not provided'))
        return fn(label)
      },
      searchBlockRefs: (query: string) => searchBlockRefsRef.current(query),
      findAnchor: (pageId: string | undefined, anchor: string) =>
        findAnchorRef.current?.(pageId, anchor) ?? Promise.resolve(undefined),
      searchHeadings: (pageId: string | undefined, text: string) =>
        searchHeadingsRef.current?.(pageId, text) ?? Promise.resolve([]),
      listInputRules,
      footnotes: () => footnotesRef.current?.() ?? NO_FOOTNOTES,
    })
    return [
      Document,
      ...content.text,
      // The caret's inline marks show their Markdown markers, behind the
      // `revealMarkdownSyntax` preference.
      MarkdownReveal,
      ...content.lists,
      // Paints the focused block's list marker (bullet / computed ordinal) as a
      // widget decoration, fed via `updateListMarker`.
      ListMarkerDecoration,
      // Ctrl+Z here of a change that took the block's list style off gives it back.
      ListStyleUndo,
      ...content.blocks,
      // oxlint-disable-next-line react/refs -- the ref is read inside a TipTap `.configure` closure that TipTap invokes at edit/paste/render time, never during this render; see #4406
      DividerInputRule.configure({ nextBlock: () => nextBlockRef.current?.() ?? null }),
      // Convert pasted clipboard HTML to Agaric markdown. MUST precede
      // ExternalLink and TaskPaste in the handlePaste chain: it only claims the
      // paste when there is usable `text/html`, otherwise returns false so those
      // handlers (and the plain-text fallback) run unchanged.
      HtmlPaste,
      CopyForms,
      ...content.inline,
      PriorityShortcuts,
      // oxlint-disable-next-line react/refs -- the ref is read inside a TipTap `.configure` closure that TipTap invokes at edit/paste/render time, never during this render; handing a ref to a consumer that defers the read is the intended use — `placeholderRef` supplies the empty-state placeholder text; see #4406
      Placeholder.configure({ placeholder: () => placeholderRef.current }),
      DropMark,
      ...content.chips,
      ...(hasCommands
        ? [
            // oxlint-disable-next-line react/refs -- the ref is read inside a TipTap `.configure` closure that TipTap invokes at edit/paste/render time, never during this render; handing a ref to a consumer that defers the read is the intended use — `searchSlashCommandsRef` powers the `/`-menu's query and `onSlashCommandRef` fires on selection; see #4406
            SlashCommand.configure({
              items: (query: string) => searchSlashCommandsRef.current(query),
              onCommand: (item: PickerItem) => onSlashCommandRef.current?.(item),
            }),
          ]
        : []),
      ...(hasPropertyKeys
        ? [
            // oxlint-disable-next-line react/refs -- the ref is read inside a TipTap `.configure` closure that TipTap invokes at edit/paste/render time, never during this render; handing a ref to a consumer that defers the read is the intended use — `searchPropertyKeysRef` and `propertyChoicesRef` power the property picker's two lists and `onPropertySelectRef` fires on selection; see #4406
            PropertyPicker.configure({
              items: (query: string) => searchPropertyKeysRef.current(query),
              choices: (key: string) => propertyChoicesRef.current(key),
              onSelect: (item: PickerItem) => onPropertySelectRef.current?.(item),
            }),
          ]
        : []),
      // Inline `:` emoji picker. Self-contained (static emoji data +
      // internal insert), so no options to wire.
      EmojiPicker,
      // Passive inline `{{query …}}` syntax hint. Ghost-text only
      // (no `.suggestion-popup`), Tab-to-accept; never intercepts Enter, so
      // block-save always works. Self-contained (vocabulary from query-utils).
      QueryHint,
      // `{{` embed-query picker — discoverable entry to the visual query
      // builder. Reuses the slash-command dispatch (`query` id →
      // openQueryBuilder); hands off to QueryHint once the user types.
      // oxlint-disable-next-line react/refs -- the ref is read inside a TipTap `.configure` closure that TipTap invokes at edit/paste/render time, never during this render; handing a ref to a consumer that defers the read is the intended use — `onSlashCommandRef` here hands the `{{query` picker off to the same slash-command dispatch as above, and `searchPagesRef`/`searchBlockRefsRef` power the `{{embed ` target list; see #4406
      QueryPicker.configure({
        onCommand: (item: PickerItem) => onSlashCommandRef.current?.(item),
        embedItems: (query: string) =>
          embedTargets(query, searchPagesRef.current, searchBlockRefsRef.current),
      }),
      ...(listInputRules
        ? [
            // oxlint-disable-next-line react/refs -- the ref is read inside a TipTap `.configure` closure that TipTap invokes at edit/paste/render time, never during this render; handing a ref to a consumer that defers the read is the intended use — `onCheckboxRef` fires when a typed markdown checkbox pattern (`[ ]`, `[/]`, `[x]`, `[-]`) completes; see #4406
            CheckboxInputRule.configure({
              onCheckbox: (state: TodoState | null) => onCheckboxRef.current?.(state),
            }),
            // Block-level `1. ` / `- ` list-marker syntax. Its
            // bullet rule excludes a leading `[` precisely so it never competes
            // with CheckboxInputRule's `- [ ] ` unwrap rules above (see this
            // extension's own doc comment for why BulletList/OrderedList's stock
            // input rules stay enabled rather than being replaced outright).
            // oxlint-disable-next-line react/refs -- same deferred-read pattern as `onCheckboxRef` immediately above; see #4406
            ListStyleInputRule.configure({
              onListStyle: (style: ListStyle) => onListStyleRef.current?.(style),
            }),
          ]
        : []),
      // Route a pasted single-line GFM task (`- [ ] x`) through the
      // markdown parser so it becomes a task paragraph (carrying `todoState`)
      // instead of literal `- [ ] x` text. Narrowly scoped to task lines on an
      // empty selection; every other paste falls through to default handling.
      TaskPaste,
    ]
  }, [listInputRules, hasCommands, hasPropertyKeys])

  // `immediatelyRender: false` is load-bearing, not a perf tweak. With TipTap's
  // default, `EditorInstanceManager` constructs the `Editor` during render and
  // arms a 1 ms `scheduleDestroy()` timer, disarmed only by a passive effect.
  // On a slow cold boot (this editor pulls a large extension graph and
  // `RovingEditorHost` sits behind `React.lazy` + `Suspense`) the timer can
  // fire first and destroy the editor that `useLazyRovingEditor` already
  // adopted; `FormattingToolbar`'s `useEditorState` selector then throws on the
  // destroyed instance's null `commandManager`. Deferring construction to the
  // passive effect removes the race. Both `useRovingEditor` and
  // `useLazyRovingEditor` already treat a null editor as "not live yet".
  const editor = useEditor({
    extensions,
    editable: true,
    editorProps: EDITOR_PROPS,
    content: INITIAL_CONTENT,
    immediatelyRender: false,
  })

  // When the host component unmounts (e.g. an exception during render that
  // swaps the tree, fast tab switch), TipTap's `useEditor` destroys the editor
  // without going through the suggestion plugin's `onExit`, which can leave
  // orphan popup DOM. Sweep any survivors so the next mount never reuses stale
  // popups.
  useEffect(
    () => () => {
      cleanupOrphanedPopups()
    },
    [],
  )

  // Fires on every TipTap `update` while mounted, as a PURE SIGNAL: it does NOT
  // serialize the document and does NOT touch React state; it only notifies the
  // registered listener that "something changed" so it can (re)arm its debounce
  // timers. The `getJSON()` + `serialize(...)` happens ON DEMAND when a debounce
  // timer or a flush fires, reading the live editor then. With no React commit
  // here, the handler cannot re-enter ProseMirror's dispatch via the
  // `DOMObserver` ("setState inside dispatch → render → DOM write → dispatch").
  const handleEditorUpdate = useCallback(() => {
    onUpdateRef.current?.()
  }, [])

  const mount = useCallback(
    (blockId: string, markdown: string, opts?: MountOptions) => {
      if (!editor) return

      // Detach the update listener before swapping in the new block's document:
      // it is re-attached at the END of mount. If a prior mount left it attached
      // (the consumer can reach mount without a preceding unmount when
      // `activeBlockId` is null), mount's own `replaceDocSilently` / focus
      // dispatches below would signal a change for the just-swapped-in document,
      // and `editor.on` would stack a SECOND listener copy. `off` is idempotent,
      // so this is a no-op on the normal unmount→mount path.
      editor.off('update', handleEditorUpdate)

      // Exit all suggestion plugins BEFORE replacing the document so
      // setMeta({ exit: true }) fires while decorations still exist and the
      // plugin can cleanly call onExit(); afterwards the decorations are gone
      // and the plugin could be left in a corrupted active state.
      {
        const { tr: suggTr } = editor.state
        for (const key of suggestionPluginKeys) {
          suggTr.setMeta(key, { exit: true })
        }
        suggTr.setMeta('addToHistory', false)
        // Dispatch can throw when the view is torn down between
        // block-switch frames. On the catch path we abort BEFORE the
        // replaceDocSilently below, since that would run against possibly
        // corrupt plugin state. isDestroyed distinguishes the expected race
        // (debug) from an unexpected throw on a live view (warn).
        try {
          editor.view.dispatch(suggTr)
        } catch (err) {
          if (editor.view.isDestroyed) {
            logger.debug('editor', 'suggestion-exit dispatch on destroyed view; aborting', {
              error: err instanceof Error ? err.message : String(err),
            })
          } else {
            logger.warn(
              'editor',
              'suggestion-exit dispatch threw; aborting replaceDocSilently',
              undefined,
              err,
            )
          }
          return
        }
      }

      // Remove any orphaned popup DOM elements that survived a broken onExit()
      // lifecycle (e.g. an outside-click handler that did not exit the plugin).
      cleanupOrphanedPopups()

      // Parse + replace the document BEFORE committing the identity refs.
      // `replaceDocSilently` → `editor.schema.nodeFromJSON` throws on
      // schema-invalid JSON; if it did after the refs were advanced, the editor
      // would hold the OLD block's document under the NEW block's id, and the
      // next blur/flush would silently overwrite the new block with it.
      let pictures: string[]
      try {
        const doc = parse(markdown)
        pictures = inlineImageIds(doc)
        replaceDocSilently(editor, doc as unknown as Record<string, unknown>)
      } catch (err) {
        logger.warn(
          'editor',
          'mount: parse/replaceDocSilently threw; aborting without advancing identity refs',
          { blockId },
          err,
        )
        return
      }

      // Commit the identity refs ONLY after every abort gate (the suggestion-exit
      // dispatch and the doc replace above) has passed: use-block-flush trusts
      // `handle.activeBlockId`, so an aborted mount must leave the prior block's
      // identity intact.
      const sameBlock = activeBlockIdRef.current === blockId
      activeBlockIdRef.current = blockId
      originalMarkdownRef.current = markdown
      storedMarkdownRef.current = markdown
      picturesEntered(blockId, pictures)
      mountCountRef.current += 1
      // Clear undo history so previous block's edits don't leak into this one.
      // We reset the History plugin's internal state directly via setMeta,
      // which avoids state.reconfigure() — reconfigure creates a new plugins
      // array reference that causes ProseMirror's updatePluginViews to destroy
      // and recreate ALL plugin views (including Suggestion views), breaking
      // suggestion popups (slash commands, tag picker, etc.) and adding
      // unnecessary overhead on every block switch.
      // Plugin.key is @internal in ProseMirror's types but always present at runtime
      const histPlugin = editor.state.plugins.find((p) =>
        (p as unknown as { key: string }).key.startsWith('history$'),
      )
      if (histPlugin?.spec.state?.init) {
        const freshHistory = histPlugin.spec.state.init({}, editor.state)
        const { tr } = editor.state
        tr.setMeta(histPlugin, { historyState: freshHistory })
        tr.setMeta('addToHistory', false)
        editor.view.dispatch(tr)
      }
      // Honour the caller's cursor-placement hint.
      const placement = opts?.cursorPlacement ?? null
      let equation: number | null = null
      if (typeof placement !== 'object' || placement === null) focusSoon(editor, placement)
      else if ('from' in placement || 'anchor' in placement) {
        const { doc } = editor.state
        const span = 'from' in placement ? posOfSpan(doc, placement) : heldIn(doc, placement)
        focusSoon(editor, span === null ? 'end' : span.from)
        if (span !== null) editor.commands.setTextSelection(span)
      } else {
        equation = equationAt(editor.state.doc, placement)
        if (equation === null) focusSoon(editor, posAtTextPoint(editor.state.doc, placement))
        else {
          editor.commands.setNodeSelection(equation)
          focusSoon(editor)
        }
      }
      // Once the view is in its row and focused, as its LaTeX field takes that focus.
      if (equation !== null) {
        const at = equation
        requestAnimationFrame(() => {
          if (
            !editor.isDestroyed &&
            editor.view.hasFocus() &&
            editor.state.selection.from === at &&
            selectedMath(editor.state)
          ) {
            openMathSource(editor.view, at)
          }
        })
      }
      // Reset the list marker to `none` so the freshly-mounted block does not
      // inherit the previous block's marker; the focused `EditableBlock`
      // re-sets it via `updateListMarker` after this mount completes. For the
      // block's own new text it would not: its style is the one already set.
      if (!sameBlock) {
        const markerTr = setListMarkerMeta(editor.state.tr, { style: 'none', ordinal: undefined })
        markerTr.setMeta('addToHistory', false)
        editor.view.dispatch(markerTr)
      }
      editor.on('update', handleEditorUpdate)
    },
    [editor, handleEditorUpdate],
  )

  // Push the focused block's list marker into the decoration plugin.
  const updateListMarker = useCallback(
    (style: ListMarkerState['style'], ordinal: number | undefined) => {
      if (!editor) return
      const tr = setListMarkerMeta(editor.state.tr, { style, ordinal })
      tr.setMeta('addToHistory', false)
      editor.view.dispatch(tr)
    },
    [editor],
  )

  const unmount = useCallback((): string | null => {
    if (!editor) return null
    const unmountBlockId = activeBlockIdRef.current

    // Detach the update-signal listener before wiping state so it cannot fire
    // against the about-to-be-replaced document.
    editor.off('update', handleEditorUpdate)

    // Exit all suggestion plugins before wiping the document, or
    // blur → unmount → replaceDocSilently destroys decorations while the plugin
    // may still be active.
    {
      const suggTr = linkTypedAddress(editor.state) ?? editor.state.tr
      for (const key of suggestionPluginKeys) {
        suggTr.setMeta(key, { exit: true })
      }
      suggTr.setMeta('addToHistory', false)
      // Guard the dispatch like mount()'s identical exit dispatch: it can throw
      // when the view is torn down between block-switch frames, and unguarded
      // that would skip the serialize-with-plain-text-fallback below, the
      // data-loss protection. Unlike mount we do NOT abort on throw: we swallow
      // it and fall through so the content is still captured.
      try {
        editor.view.dispatch(suggTr)
      } catch (err) {
        if (editor.view.isDestroyed) {
          logger.debug('editor', 'unmount suggestion-exit dispatch on destroyed view; continuing', {
            error: err instanceof Error ? err.message : String(err),
          })
        } else {
          logger.warn(
            'editor',
            'unmount suggestion-exit dispatch threw; continuing to serialize',
            undefined,
            err,
          )
        }
      }
    }
    cleanupOrphanedPopups()

    let delta: ContentDelta | null = null
    let pictures: string[] = []
    try {
      const json = editor.getJSON() as DocNode
      pictures = inlineImageIds(json)
      delta = computeLeaveDelta(storedMarkdownRef.current, originalMarkdownRef.current, json)
    } catch (err) {
      // Serialization failed — try plain text fallback to avoid data loss.
      // The editor state is about to be wiped in the finally block, so we
      // must capture SOMETHING here.
      logger.error('editor', 'serialize failed during unmount — attempting plain text fallback', {
        error: err instanceof Error ? err.message : String(err),
      })
      try {
        const plainText = editor.getText()
        if (plainText && plainText !== storedMarkdownRef.current) {
          delta = {
            newMarkdown: plainText,
            changed: true,
            originalMarkdown: storedMarkdownRef.current,
          }
        }
      } catch {
        // Even plain text extraction failed — content is lost
        logger.error('editor', 'plain text fallback also failed — content lost')
      }
    } finally {
      // Always reset editor state
      replaceDocSilently(editor, { type: 'doc', content: [{ type: 'paragraph' }] })
      activeBlockIdRef.current = null
      originalMarkdownRef.current = ''
      storedMarkdownRef.current = ''
    }
    if (unmountBlockId !== null) picturesLeft(unmountBlockId, pictures)

    logger.debug('editor', 'unmounted', {
      blockId: unmountBlockId,
      changed: delta?.changed ?? false,
    })
    return delta?.changed ? delta.newMarkdown : null
  }, [editor, handleEditorUpdate])

  const getMarkdown = useCallback((): string | null => {
    if (!editor) return null
    const json = editor.getJSON() as DocNode
    return serialize(json, notifyUnknownNodeTypeToast)
  }, [editor])

  // Split the document at the collapsed caret. Returns the markdown of
  // everything BEFORE the caret and everything AFTER it, so Enter can leave the
  // before-text in the current block and seed the new block with the after-text
  // (ProseMirror's splitBlock semantics; marks spanning the caret are carried
  // into each half by `doc.cut`). Selected text goes first, as in page mode; a
  // selected node has no split point.
  // At the very end the tail is '': `doc.cut` would keep an empty
  // heading or quote there, serialised as `# ` / `> `, and the sibling Enter
  // creates past a heading's end is a paragraph.
  const splitAtCaret = useCallback((): ReturnType<RovingEditorHandle['splitAtCaret']> => {
    if (!editor || 'node' in editor.state.selection) return null
    if (!editor.state.selection.empty) editor.commands.deleteSelection()
    const { from } = editor.state.selection
    const { doc } = linkAddressBeforeCut(editor.state) ?? editor.state
    const atStart = from === Selection.atStart(doc).from
    if (tableCaret(editor.state) !== null) {
      const marked = editor.state.tr.insertText(CARET_MARK).doc.toJSON() as DocNode
      const [before = '', after = ''] = serialize(marked, notifyUnknownNodeTypeToast).split(
        CARET_MARK,
      )
      return { before, after, atStart }
    }
    // At the start of a paragraph below another block, all of that paragraph is after: the cut
    // would keep an empty one, stored as a trailing line break.
    const $from = doc.resolve(from)
    const opensLaterBlock = $from.depth === 1 && $from.parentOffset === 0 && $from.index(0) > 0
    const end = opensLaterBlock ? $from.before() : from
    const before = serialize(doc.cut(0, end).toJSON() as DocNode, notifyUnknownNodeTypeToast)
    if (from === Selection.atEnd(doc).from) return { before, after: '', atStart }
    const after = serialize(doc.cut(from).toJSON() as DocNode, notifyUnknownNodeTypeToast)
    return { before, after, atStart }
  }, [editor])

  const setOnUpdate = useCallback((cb: (() => void) | null) => {
    onUpdateRef.current = cb
  }, [])

  // Rebase the delta baseline after a mid-typing debounced commit.
  // Guarded on a live mount so a late callback (block already switched away)
  // can't stamp the wrong block's baseline; the unmount path resets it to ''.
  const markCommitted = useCallback((markdown: string) => {
    if (activeBlockIdRef.current !== null) {
      originalMarkdownRef.current = markdown
      storedMarkdownRef.current = markdown
    }
  }, [])

  const readAsTyped = useCallback((untyped: string) => {
    if (activeBlockIdRef.current !== null) originalMarkdownRef.current = untyped
  }, [])

  // Memoize the returned handle so its identity is stable across renders that
  // don't change its callbacks; otherwise every parent re-render would hand
  // `SortableBlockWrapper` a fresh handle and defeat its `React.memo`. The
  // `activeBlockId` / `originalMarkdown` / `storedMarkdown` getters read from
  // refs, so they stay live regardless of memo freshness.
  return useMemo<RovingEditorHandle>(
    () => ({
      editor,
      mount,
      updateListMarker,
      unmount,
      get activeBlockId() {
        return activeBlockIdRef.current
      },
      getMarkdown,
      splitAtCaret,
      get originalMarkdown() {
        return originalMarkdownRef.current
      },
      get storedMarkdown() {
        return storedMarkdownRef.current
      },
      get mountCount() {
        return mountCountRef.current
      },
      setOnUpdate,
      markCommitted,
      readAsTyped,
    }),
    [
      editor,
      mount,
      updateListMarker,
      unmount,
      getMarkdown,
      splitAtCaret,
      setOnUpdate,
      markCommitted,
      readAsTyped,
    ],
  )
}
