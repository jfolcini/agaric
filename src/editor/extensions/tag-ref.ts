/**
 * TipTap extension: tag_ref inline node.
 *
 * Represents a tag reference (#[ULID]) as an atomic inline node.
 * Renders as a chip showing the resolved tag name. The raw ULID is
 * never visible during editing.
 *
 * Atomic inline node. Attr: id (ULID).
 *
 * Uses a NodeView (addNodeView) for color styling and click/keyboard
 * interaction. renderHTML is kept for copy-paste / serialization.
 */

import { mergeAttributes, Node } from '@tiptap/core'

import { withChipEdges } from '@/editor/chip-edges'
import { getTagColor, tagColorStyle } from '@/lib/tag-colors'
import { useResolveStore } from '@/stores/resolve'

export interface TagRefOptions {
  /** Resolve a tag ULID to its display name. Falls back to truncated ULID. */
  resolveName: (id: string) => string
  /**
   * Called when the user clicks (or activates via Enter / Space on) a tag
   * chip inside the editor. When omitted the chip stays a plain decoration
   * with no pointer / keyboard affordance.
   */
  onClick?: ((id: string) => void) | undefined
  /** No-op; kept for test backward compat. */
  resolveStatus?: ((id: string) => 'active' | 'deleted') | undefined
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    tagRef: {
      insertTagRef: (id: string) => ReturnType
    }
  }
}

export const TagRef = Node.create<TagRefOptions>({
  name: 'tag_ref',
  group: 'inline',
  inline: true,
  atom: true,

  addOptions() {
    return {
      resolveName: (id: string) => `#${id.slice(0, 8)}...`,
      onClick: undefined,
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
    return [{ tag: 'span[data-type="tag-ref"]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    const name = this.options.resolveName(node.attrs['id'] as string)
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-type': 'tag-ref',
        class: 'tag-ref-chip',
        'data-testid': 'tag-ref-chip',
        contenteditable: 'false',
      }),
      name,
    ]
  },

  addNodeView() {
    const { options } = this
    return ({ node }) => {
      const dom = document.createElement('span')
      // Its own direction, so its name does not decide the block's.
      dom.dir = 'auto'
      let currentId = node.attrs['id'] as string
      let currentName = ''

      function render(tagId: string) {
        currentId = tagId
        currentName = options.resolveName(tagId)
        const style = tagColorStyle(
          useResolveStore.getState().tagColors[tagId] ?? getTagColor(tagId),
        )

        dom.replaceChildren(...withChipEdges(currentName))
        dom.className = 'tag-ref-chip'
        dom.setAttribute('data-type', 'tag-ref')
        dom.setAttribute('data-id', currentId)
        dom.setAttribute('data-testid', 'tag-ref-chip')
        dom.setAttribute('contenteditable', 'false')

        dom.style.setProperty('--tag-color', style?.['--tag-color'] ?? '')
        dom.style.color = style?.color ?? ''
        dom.style.backgroundColor = style?.backgroundColor ?? ''
      }

      render(currentId)

      // The block can be open while its tag gets another name.
      const unwatchName = useResolveStore.subscribe(() => {
        if (options.resolveName(currentId) !== currentName) render(currentId)
      })

      // Register click / keydown listeners ONCE in the outer closure so every
      // NodeView `update()` (which calls `render()`) does not leak a fresh
      // handler. The listeners read `currentId` (mutated by render) and
      // `options.onClick` (the current configured handler), so they
      // always see the latest id and callback.
      const clickHandler = (event: MouseEvent) => {
        const onClick = options.onClick
        if (!onClick) return
        // Match block-link / block-ref: preventDefault as well as
        // stopPropagation so the click navigates without ProseMirror also
        // placing the caret inside the chip.
        event.preventDefault()
        event.stopPropagation()
        onClick(currentId)
      }
      const keydownHandler = (event: KeyboardEvent) => {
        const onClick = options.onClick
        if (!onClick) return
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        event.stopPropagation()
        onClick(currentId)
      }
      dom.addEventListener('click', clickHandler)
      dom.addEventListener('keydown', keydownHandler)

      // Only expose keyboard affordances when an onClick is wired — without
      // it the chip stays a plain decoration.
      if (options.onClick) {
        dom.setAttribute('role', 'link')
        dom.setAttribute('tabindex', '0')
      }

      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type.name !== 'tag_ref') return false
          render(updatedNode.attrs['id'] as string)
          return true
        },
        destroy() {
          dom.removeEventListener('click', clickHandler)
          dom.removeEventListener('keydown', keydownHandler)
          unwatchName()
        },
      }
    }
  },

  addCommands() {
    return {
      insertTagRef:
        (id: string) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { id } }),
    }
  },

  addKeyboardShortcuts() {
    return {
      // Backspace immediately after a tag_ref chip deletes the whole chip
      // atom in one keystroke (the default ProseMirror behaviour would only
      // select it). We do NOT re-expand it to `@name` text: the @ suggestion
      // plugin only reopens when the user types the trigger char, not when it
      // is inserted programmatically, so re-inserting plain text would leave
      // an inert `@name` string behind. Deleting cleanly is the honest
      // behaviour; the user can retype `@` to open the picker again.
      Backspace: () => {
        const { selection } = this.editor.state
        if (!selection.empty) return false
        const { $from } = selection
        const nodeBefore = $from.nodeBefore
        if (!nodeBefore || nodeBefore.type.name !== 'tag_ref') return false

        const from = $from.pos - nodeBefore.nodeSize
        const to = $from.pos

        this.editor.chain().focus().deleteRange({ from, to }).run()

        return true
      },
    }
  },
})
