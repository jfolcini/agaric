/**
 * TipTap extension: external URL links.
 *
 * Wraps @tiptap/extension-link with app-specific defaults:
 * - autolink: detect bare URLs as the user types. TipTap's links one only when a space comes
 *   straight after it; `typedAddressPlugin` links any other once the caret has left it, and keeps the
 *   address of a link that reads as its own address when that is edited.
 * - linkOnPaste: pasting a URL over selected text creates a link
 * - markdownLinks: typing `[text](url)` creates a link
 * - openOnClick: false — a plain click places the caret (to edit the link);
 *   Ctrl/Cmd+Click opens the URL via the `handleClick` plugin prop.
 * - Mod-k keyboard shortcut: opens the link popover (`openLinkPopover`).
 * - Paste-to-link: pasting a bare URL with empty selection inserts a linked
 *   text node instead of plain text.
 * - On Android, a word composed at the end of a label stays in the link (`keepTextInLink`).
 * - A link to an attachment, `[label](attachment:<id>)`, keeps its href, which
 *   TipTap's scheme allow-list would blank, and Ctrl/Cmd+Click downloads it.
 *
 * Rendered as `<a>` tags with external link styling.
 * Serialized as `[text](url)` in our Markdown subset.
 */

import { type Editor, getMarkRange, isAndroid } from '@tiptap/core'
import Link from '@tiptap/extension-link'
import { isHistoryTransaction } from '@tiptap/pm/history'
import type { Mark, Node } from '@tiptap/pm/model'
import {
  type EditorState,
  type NodeSelection,
  Plugin,
  PluginKey,
  type Transaction,
} from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { inUnclosedCode, outsideUnclosedCode } from '@/editor/extensions/code-context'
import { anchorSlug, scrollToAnchor } from '@/editor/heading-anchor'
import { scanBareUrl } from '@/editor/markdown-common'
import { unwrap } from '@/lib/app-error'
import { parseAttachmentRef } from '@/lib/attachment-ref'
import { openAttachmentLink } from '@/lib/attachment-utils'
import { commands } from '@/lib/bindings'
import { tipTapShortcutMap } from '@/lib/keyboard-config'
import { logger } from '@/lib/logger'
import { openUrl } from '@/lib/open-url'
import { isAllowedUrl } from '@/lib/url-validation'

/**
 * Validate that `text` is an absolute HTTP(S) URL.
 *
 * Exported for testability — also used by the custom paste handler.
 */
export function isValidHttpUrl(text: string): boolean {
  try {
    const u = new URL(text.trim())
    return /^https?:$/.test(u.protocol)
  } catch {
    return false
  }
}

/**
 * Whether pasted `text` is an HTTP(S) URL and no more: `new URL` drops line
 * breaks and encodes spaces, so it takes several for one.
 */
export function isOneAddress(text: string): boolean {
  return !/\s/.test(text.trim()) && isValidHttpUrl(text)
}

const pastePluginKey = new PluginKey('externalLinkPaste')

/** The address of a run of text without spaces; not the one of a `[text](url` being typed. */
const ADDRESS_RE = /(?:^|(?<!\])\()(https?:\/\/\S+)/i

interface Run {
  from: number
  to: number
  text: string
}

/** The run of text without spaces that ends at `pos` or goes on past it, no further than `limit`. */
function runAt(state: EditorState, pos: number, limit: number): Run | null {
  const $pos = state.doc.resolve(pos)
  const { parent } = $pos
  if (!parent.isTextblock || parent.type.spec.code) return null
  // A leaf counts one character, as it takes one position.
  const text = parent.textBetween(0, parent.content.size, undefined, '\uFFFC')
  const head = /\S+$/.exec(text.slice(0, $pos.parentOffset))
  if (!head) return null
  const tail = /^\S*/.exec(text.slice($pos.parentOffset, limit - $pos.start()))?.[0] ?? ''
  return { from: $pos.start() + head.index, to: pos + tail.length, text: head[0] + tail }
}

const typedKey = new PluginKey<Typed | null>('externalLinkTyped')

/** What the user typed last: up to where, and the link whose words were its address when typed in, up to its end. */
interface Typed {
  at: number
  renames: { link: Mark; end: number } | null
}

/** The address of `run`, but for the punctuation after it, which ends it as when it is read. */
function addressIn(run: Run): Run | null {
  const found = ADDRESS_RE.exec(run.text)
  if (!found) return null
  const start = found[0].length - (found[1] as string).length + found.index
  let end = scanBareUrl(run.text, start)
  if (end === -1) return null
  // An underscore is a sign of an address (`/__init__`); as it is read, one can close italics.
  while (run.text[end] === '_') end += 1
  return { from: run.from + start, to: run.from + end, text: run.text.slice(start, end) }
}

/** `run` without the other links and the code it touches, which are no part of the address that ends at `end`. */
function clearOfOthers(run: Run, end: number, doc: Node): Run {
  let { from, to } = run
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.marks.some(({ type }) => type.name === 'link' || type.name === 'code')) return
    if (pos >= end) to = Math.min(to, pos)
    else from = pos + node.nodeSize
  })
  return { from, to, text: run.text.slice(from - run.from, to - run.from) }
}

/** Link the address the user typed, up to `limit`; one that is a link already names what it now says. */
function linkTyped(
  state: EditorState,
  typed: Typed | null,
  limit = state.doc.content.size,
): Transaction | null {
  if (!typed) return null
  const { link, code } = state.schema.marks
  const pos = Math.min(typed.at, limit)
  const run = runAt(state, pos, limit)
  if (!link || !run) return null
  const tr = state.tr.setMeta(typedKey, null)
  // From the letter before it: at the end of the link, the position itself is that of one after it.
  const old =
    typed.renames && getMarkRange(state.doc.resolve(pos - 1), link, typed.renames.link.attrs)
  // What changed was beside the address, unless it is cut in its middle.
  const same = old && state.doc.textBetween(old.from, old.to) === typed.renames?.link.attrs['href']
  if (same && old.to <= limit) return null
  // To the link's own end: Enter can have put a part of it in the next block.
  if (old && typed.renames) {
    tr.removeMark(old.from, Math.max(old.to, typed.renames.end), typed.renames.link)
  }
  const address = addressIn(old ? clearOfOthers(run, old.to, tr.doc) : run)
  if (!address) return old ? tr : null
  const { from, to, text } = address
  const marked = [link, code].some((type) => type && tr.doc.rangeHasMark(from, to, type))
  if (marked || inUnclosedCode(state, from)) return old ? tr : null
  return tr.addMark(from, to, link.create({ href: text }))
}

/** The link before the caret if it reads as its own address, so an edit there is one of the address. */
function ownAddress({ doc, schema, selection: { $from } }: EditorState): Typed['renames'] {
  const { link } = schema.marks
  const mark = $from.nodeBefore?.marks.find(({ type }) => type === link)
  const range = link && mark && getMarkRange(doc.resolve($from.pos - 1), link, mark.attrs)
  const own = range && mark.attrs['href'] === doc.textBetween(range.from, range.to)
  return own ? { link: mark, end: range.to } : null
}

/** Link the address the user just typed, for an editor about to lose the caret. */
export function linkTypedAddress(state: EditorState): Transaction | null {
  return linkTyped(state, typedKey.getState(state) ?? null)
}

/** The same as the caret's block is cut in two there: an address cut in its middle ends at the cut. */
export function linkAddressBeforeCut(state: EditorState): Transaction | null {
  const at = state.selection.from
  const cut = ownAddress(state)
  const typed = cut && at < cut.end ? { at, renames: cut } : typedKey.getState(state)
  return linkTyped(state, typed ?? null, at)
}

/** The same once the caret has left it: until then the user can still be typing it. */
function linkLeftAddress(state: EditorState): Transaction | null {
  const typed = typedKey.getState(state)
  if (!typed) return null
  const run = runAt(state, typed.at, state.doc.content.size)
  const { head } = state.selection
  return run && head >= run.from && head <= run.to ? null : linkTyped(state, typed)
}

function typedAddressPlugin(composing: () => boolean): Plugin<Typed | null> {
  return new Plugin<Typed | null>({
    key: typedKey,
    state: {
      init: () => null,
      apply: (tr, last, old, state) => {
        if (tr.getMeta(typedKey) !== undefined) return null
        const edited = tr.steps.some((step) => 'slice' in step)
        // Not an undo, which can have taken the link off, nor a document put in from elsewhere.
        const typedHere = !isHistoryTransaction(tr) && tr.getMeta('addToHistory') !== false
        if (tr.docChanged && !typedHere) return null
        const moved = (typed: Typed): Typed => ({
          at: tr.mapping.map(typed.at, -1),
          renames: typed.renames && { ...typed.renames, end: tr.mapping.map(typed.renames.end) },
        })
        const kept = last && moved(last)
        // An address still to link comes before what is typed after it.
        if (linkTyped(state, kept)) return kept
        if (!edited) return null
        // In a link, where it was edited: the caret can be past the words that came with the edit.
        const renames = ownAddress(old)
        return renames
          ? moved({ at: old.selection.from, renames })
          : { at: state.selection.from, renames }
      },
    },
    appendTransaction: (_trs, _old, state) => (composing() ? null : linkLeftAddress(state)),
    props: {
      handleDOMEvents: {
        compositionend: (view) => {
          setTimeout(() => {
            const tr = view.isDestroyed || view.composing ? null : linkLeftAddress(view.state)
            if (tr) view.dispatch(tr)
          })
          return false
        },
        blur: (view) => {
          const tr = linkTypedAddress(view.state)
          if (tr) view.dispatch(tr)
          return false
        },
      },
    },
  })
}

/**
 * TipTap's autolink, the one plugin of its `Link` that appends a transaction, but not in code still
 * being typed, which would then have a link in it. In the middle of a composition it makes no link,
 * which would take in the rest, but still takes a link off the space typed after it.
 */
function guardedAutolink(plugin: Plugin, composing: () => boolean): Plugin {
  const { appendTransaction } = plugin.spec
  if (!appendTransaction) return plugin
  return new Plugin({
    ...plugin.spec,
    appendTransaction: (trs, old, state) => {
      if (inUnclosedCode(state, state.selection.from)) return null
      const tr = appendTransaction.call(plugin, trs, old, state)
      const links = tr?.steps.some((step) => step.toJSON().stepType === 'addMark')
      return composing() && links ? null : tr
    },
  })
}

/**
 * Chromium puts what is typed at the end of a link behind it, in a text of its own, and then takes
 * that text alone for the word being composed: an Android keyboard, which sends the whole word with
 * each letter, wrote the label again (#8333). An `<a>` with no address is no link to Chromium.
 * Further in, where Chromium types into the link, taking it off changes nothing.
 */
function keepTextInLink(view: EditorView, event: InputEvent): void {
  if (event.inputType !== 'insertCompositionText') return
  const link = getSelection()?.focusNode?.parentElement?.closest('a[href]')
  const href = link?.getAttribute('href')
  if (!link || !href) return
  // For a word in several texts, half of it bold, Chromium makes the `<a>` anew, as it is now.
  const [word] = event.getTargetRanges()
  if (word?.startContainer !== word?.endContainer) return
  // The caret is behind the link's `](url)`, where typing leaves the link.
  if (view.state.storedMarks?.every(({ type }) => type.name !== 'link')) return
  // ProseMirror's own, untyped. It would read the change as an edit of the link.
  const { domObserver } = view as unknown as {
    domObserver: { start: () => void; stop: () => void }
  }
  const unseen = (change: () => void) => {
    domObserver.stop()
    change()
    domObserver.start()
  }
  unseen(() => link.removeAttribute('href'))
  setTimeout(() => {
    if (!view.isDestroyed) unseen(() => link.setAttribute('href', href))
  })
}

/** Opens the link popover at the selection: `SelectionBubbleMenu`, which hosts it, listens on the editor's element. */
export function openLinkPopover(editor: Editor): void {
  const { selection } = editor.state
  // A tag or a block reference has no address or label to edit, and a label would take its place.
  if (
    'node' in selection &&
    ['tag_ref', 'block_ref'].includes((selection as NodeSelection).node.type.name)
  )
    return
  const { from, to } = selection
  editor.view.dom.dispatchEvent(
    new CustomEvent('open-link-popover', { bubbles: true, detail: { from, to } }),
  )
}

export const ExternalLink = Link.extend({
  addKeyboardShortcuts() {
    return tipTapShortcutMap('linkPopover', () => {
      openLinkPopover(this.editor)
      return true
    })
  },

  addInputRules() {
    return (this.parent?.() ?? []).map(outsideUnclosedCode)
  },

  addProseMirrorPlugins() {
    let composing = () => false
    const parentPlugins = (this.parent?.() ?? []).map((plugin) =>
      guardedAutolink(plugin, () => composing()),
    )
    const linkType = this.editor.schema.marks['link']
    if (!linkType) return parentPlugins

    parentPlugins.push(
      new Plugin({
        view: (view) => {
          composing = () => view.composing
          return {}
        },
      }),
      typedAddressPlugin(() => composing()),
      new Plugin({
        key: pastePluginKey,
        props: {
          handleDOMEvents: isAndroid() ? { beforeinput: keepTextInLink } : {},
          // Open an external link while editing. `openOnClick:false`
          // means a plain click places the caret (so the user can edit the
          // link text); a Ctrl/Cmd+Click opens it — the behaviour the docstring
          // claimed but never actually wired (the base Link extension registers
          // NO click handler when openOnClick is false).
          handleClick: (_view, _pos, event) => {
            if (!event.ctrlKey && !event.metaKey) return false
            const anchor = (event.target as HTMLElement | null)?.closest(
              'a.external-link',
            ) as HTMLAnchorElement | null
            const href = anchor?.getAttribute('href')
            if (!anchor || !href) return false
            const attachmentId = parseAttachmentRef(href)
            if (attachmentId !== null) {
              event.preventDefault()
              void openAttachmentLink(attachmentId)
              return true
            }
            const slug = anchorSlug(href)
            if (slug !== null) {
              event.preventDefault()
              scrollToAnchor(slug, anchor)
              return true
            }
            // Re-check the scheme denylist before handing the href to the
            // OS shell. Input-time validation (`isAllowedUri` / the link editor) is
            // bypassed by markdown import / peer sync, so a stored
            // `javascript:`/`file:`/`data:` link mark could otherwise reach
            // `openUrl` on Ctrl/Cmd+Click. Mirror the static render sink
            // (RichContentRenderer/marks/text.tsx): a blocked scheme is not
            // opened — return false so the click just places the caret.
            if (!isAllowedUrl(href)) {
              logger.warn('ExternalLink', 'blocked disallowed URL scheme on click', { href })
              return false
            }
            event.preventDefault()
            void openUrl(href).catch((err: unknown) => {
              logger.warn('ExternalLink', 'openUrl failed', { href }, err)
            })
            return true
          },
          handlePaste: (view, event) => {
            // Only act when there is no selection (cursor only).
            if (!view.state.selection.empty) return false

            const clipboardText = event.clipboardData?.getData('text/plain')
            if (!clipboardText) return false

            const url = clipboardText.trim()
            if (!isOneAddress(url)) return false

            // Insert the URL as a text node with the link mark applied.
            const mark = linkType.create({ href: url })
            const node = view.state.schema.text(url, [mark])
            const tr = view.state.tr.replaceSelectionWith(node, false)
            tr.removeStoredMark(linkType)
            view.dispatch(tr)

            // Fire-and-forget: prefetch metadata for the pasted URL
            commands
              .fetchLinkMetadata(url)
              .then(unwrap)
              .catch((err: unknown) => {
                logger.warn('ExternalLink', 'link metadata prefetch failed', { url }, err)
              })

            return true
          },
        },
      }),
    )

    return parentPlugins
  },
}).configure({
  openOnClick: false,
  autolink: true,
  linkOnPaste: true,
  // A typed or pasted `[text](url)` becomes a link, as the stored form reads.
  markdownLinks: true,
  isAllowedUri: (url, ctx) => parseAttachmentRef(url) !== null || ctx.defaultValidate(url),
  HTMLAttributes: {
    class: 'external-link',
    'data-testid': 'external-link',
    rel: 'noopener noreferrer',
  },
})
