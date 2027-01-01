/**
 * TipTap extension: block_ref inline node.
 *
 * Represents a block reference ((ULID)) as an atomic inline node.
 * Renders as a chip showing the first line of the referenced block's
 * content. The raw ULID is never visible during editing.
 *
 * Atomic inline node. Attr: id (ULID).
 *
 * Uses a NodeView (addNodeView) so we can attach a click handler for
 * navigation. renderHTML is kept for copy-paste / serialization.
 *
 * `resolveContent` is wired (in `use-roving-editor.ts`) straight to
 * the same resolve-store title `renderBlockRef`
 * (`@/components/RichContentRenderer/marks/blockRef.tsx`) reads, which is
 * already first-line/cap-normalised at the seed (`normalizeBlockRefTitle`,
 * `@/lib/block-title`). `render` below assigns it verbatim on purpose — no
 * split/cap here, so this NodeView can't drift from what the other renderer
 * shows for the same id.
 */

import { mergeAttributes, Node } from '@tiptap/core'

import { withChipEdges } from '@/editor/chip-edges'
import { unresolvedBlockRefLabel } from '@/lib/block-title'
import { useResolveStore } from '@/stores/resolve'

export interface BlockRefOptions {
  /** Resolve a block ULID to the first line of its content. Falls back to truncated ULID. */
  resolveContent: (id: string) => string
  /** Called when the user clicks a block ref chip. Navigates to the target block. */
  onNavigate?: ((id: string) => void) | undefined
  /** A `'deleted'` reference looks and reads as one, as the static block's chip does. */
  resolveStatus?: ((id: string) => 'active' | 'deleted') | undefined
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    blockRef: {
      insertBlockRef: (id: string) => ReturnType
    }
  }
}

export const BlockRef = Node.create<BlockRefOptions>({
  name: 'block_ref',
  group: 'inline',
  inline: true,
  atom: true,

  addOptions() {
    return {
      // Was a local `(( id... ))` literal duplicating
      // `unresolvedBlockRefLabel`; hoisted so this default (used only when a
      // caller configures the extension without a `resolveContent`) can't
      // drift from the shape `renderBlockRef`'s unresolved substitution
      // produces.
      resolveContent: (id: string) => unresolvedBlockRefLabel(id),
      onNavigate: undefined,
    }
  },

  addAttributes() {
    return {
      id: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-id'),
        renderHTML: (attrs) => ({ 'data-id': attrs['id'] as string }),
      },
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-type="block-ref"]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    const content = this.options.resolveContent(node.attrs['id'] as string)
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-type': 'block-ref',
        class: 'block-ref-chip',
        'data-testid': 'block-ref-chip',
        contenteditable: 'false',
      }),
      // The title goes in an addressable child, not straight into the chip:
      // `.block-ref-chip` is `inline-flex`, so a bare text child becomes an
      // anonymous flex item that no selector can reach and `text-overflow`
      // cannot ellipsise. `.block-ref-chip-label` (`src/index.css`) carries
      // the truncation. Mirrors `renderBlockRef`
      // (`@/components/RichContentRenderer/marks/blockRef.tsx`).
      ['span', { class: 'block-ref-chip-label' }, content],
    ]
  },

  addNodeView() {
    const { options } = this
    return ({ node }) => {
      const dom = document.createElement('span')
      // See `renderHTML` above: `.block-ref-chip` is `inline-flex`, so the
      // title has to sit in a real child for `text-overflow: ellipsis` to
      // apply to it. Created once and re-filled by `render` so `update()`
      // cannot accumulate children.
      const label = document.createElement('span')
      label.className = 'block-ref-chip-label'
      dom.append(label)
      const gone = document.createElement('span')
      gone.className = 'sr-only'
      gone.textContent = ' (deleted)'
      // Its own direction, so its text does not decide the block's.
      dom.dir = 'auto'
      let currentId = node.attrs['id'] as string
      let currentLook = ''
      const look = () =>
        `${options.resolveStatus?.(currentId) ?? 'active'} ${options.resolveContent(currentId)}`

      function render(blockId: string) {
        currentId = blockId
        currentLook = look()
        const deleted = options.resolveStatus?.(blockId) === 'deleted'

        label.replaceChildren(...withChipEdges(options.resolveContent(blockId)))
        dom.className = 'block-ref-chip cursor-pointer'
        dom.classList.toggle('block-ref-deleted', deleted)
        if (deleted) dom.append(gone)
        else gone.remove()
        dom.setAttribute('data-type', 'block-ref')
        dom.setAttribute('data-id', blockId)
        dom.setAttribute('data-testid', 'block-ref-chip')
        dom.setAttribute('contenteditable', 'false')
      }

      render(currentId)

      // The block can be open while the one it refers to is edited or deleted.
      const unwatch = useResolveStore.subscribe(() => {
        if (look() !== currentLook) render(currentId)
      })

      const clickHandler = (e: MouseEvent) => {
        e.preventDefault()
        e.stopPropagation()
        options.onNavigate?.(currentId)
      }
      dom.addEventListener('click', clickHandler)

      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type.name !== 'block_ref') return false
          render(updatedNode.attrs['id'] as string)
          return true
        },
        destroy() {
          dom.removeEventListener('click', clickHandler)
          unwatch()
        },
      }
    }
  },

  addCommands() {
    return {
      insertBlockRef:
        (id: string) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { id } }),
    }
  },

  addKeyboardShortcuts() {
    return {
      // Backspace immediately after a block_ref chip deletes the
      // whole chip atom in one keystroke. We do NOT re-expand it to `((content`
      // text: the `((` suggestion plugin only reopens when the user types the
      // trigger char, not when it is inserted programmatically, so re-inserting
      // plain text would leave an inert `((content` string (with a dangling open
      // bracket) behind. Deleting cleanly is the honest behaviour; the user can
      // retype `((` to open the picker again. (Matches tag_ref / block_link.)
      Backspace: () => {
        const { selection } = this.editor.state
        if (!selection.empty) return false
        const { $from } = selection
        const nodeBefore = $from.nodeBefore
        if (!nodeBefore || nodeBefore.type.name !== 'block_ref') return false

        const from = $from.pos - nodeBefore.nodeSize
        const to = $from.pos

        this.editor.chain().focus().deleteRange({ from, to }).run()

        return true
      },
    }
  },
})
