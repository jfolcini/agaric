/**
 * Page mode's tasks: a block's task state, priority, dates,
 * properties and attachments are the block commands', not the document's.
 * The page store holds the first three, as it does for block mode,
 * and page mode reads the properties and attachments with the page
 * (`page-properties.ts`, `page-attachments.ts`). Each block's node view draws
 * block mode's own controls from them beside the editable text: the checkbox
 * (`BlockInlineControls`) before it, and under it the attachments' previews,
 * then the priority badge, the due and scheduled chips, the repeat rule, the
 * property chips and the attachment badge (`BlockMetadataRow`, in
 * `PageBlockMetadata`). A bullet or numbered block's
 * marker (`page-lists.ts`) leads its first line, plain DOM as block mode's
 * `ListMarkerDecoration` draws it, redrawn only when it changes. A query or
 * embed block draws block mode's `StaticBlock` after its text, the one or the
 * other shown as the caret is out of it or in it (`page-rendered.ts`). The checkbox
 * ticks the task, or sets the state picked in its menu, and the `cycleTaskState`
 * key (Ctrl+Enter) cycles the state; the badge cycles the
 * priority and the `priority1`–`priority3` keys (Ctrl+Shift+1–3) set it; a
 * date chip opens block mode's date picker, and `openDatePicker`
 * (Ctrl+Shift+D) opens it to link a date at the caret; a property chip opens
 * block mode's property editor, and the `+N` pill and `openPropertiesDrawer`
 * (Ctrl+Shift+P) its property drawer, `openBlockHistory` (Ctrl+Shift+Y) its
 * history sheet, and a ref chip opens its target as a link chip does; the
 * attachment badge opens block mode's attachment list. A file pasted into a
 * block, or dropped on one, is attached to it as block mode attaches it: all
 * through block mode's commands. A
 * change made elsewhere reaches the controls with the page's reload, never
 * through the document or its undo history. The controls follow the block's
 * id, so a split or a join that moves an id moves them with it.
 *
 * A block's controls mount the first time it comes within a screen of the
 * viewport or the caret enters it, and then stay (`ControlsGate`): mounting a
 * long page's all at once held the frame it opened in. Until then each
 * control's box is there, empty: the row's as tall as the row, so nothing moves
 * as it mounts, and the checkbox's naming the task state to assistive
 * technology.
 *
 * A task marker typed at the start of a block, `- [ ] ` or a bare `[ ] `
 * (`[/]`, `[x]`, `[-]`), becomes the block's state on its space, and Ctrl+Z
 * gives it back as text with the state before. One pasted becomes it with the
 * paste's save: block mode's own commit (`commitCheckboxState`) writes the
 * state, then the text without the marker. `TODO` stays a word, as in block
 * mode.
 */

import { type Editor, Extension, InputRule } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { type EditorState, Plugin, type Transaction } from '@tiptap/pm/state'
import type { Decoration, EditorView, NodeView } from '@tiptap/pm/view'
import { ReactRenderer } from '@tiptap/react'
import type React from 'react'

import {
  BlockInlineControls,
  type BlockInlineControlsProps,
} from '@/components/editor/BlockInlineControls'
import { StaticBlock, type StaticBlockProps } from '@/components/editor/StaticBlock'
import { checkboxLength, TYPED_CHECKBOX_RE } from '@/editor/extensions/checkbox-input-rule'
import { GivenByMarker, MarkerBefore } from '@/editor/extensions/typed-marker'
import { serialize } from '@/editor/markdown-serializer'
import { selectedBlockIds, shownOf } from '@/editor/page-mode/page-block-actions'
import { isCurrentBlock } from '@/editor/page-mode/page-block-focus'
import { foldIn, HIDDEN_CLASS, toggleFold } from '@/editor/page-mode/page-collapse'
import {
  blockDocJson,
  blockIndex,
  depthOf,
  firstTokenPos,
  PageBlock,
  REKEYED,
  REMOTE_PATCH,
  startOf,
} from '@/editor/page-mode/page-document'
import { PageGutter } from '@/editor/page-mode/page-gutter'
import {
  blockDeleteJoins,
  inOwnTextblock,
  isUnderEdge,
  onBackspaces,
  onDeletes,
  pickerOpen,
  splitPageBlock,
} from '@/editor/page-mode/page-keys'
import { fromBlockId, idsIn, type PageLists } from '@/editor/page-mode/page-lists'
import { RENDERED, renderedText } from '@/editor/page-mode/page-rendered'
import { noteCommitted, type PageSaveApi, type PageSaveState } from '@/editor/page-mode/page-save'
import {
  PageBlockMetadata,
  type PageBlockMetadataProps,
} from '@/editor/page-mode/PageBlockMetadata'
import { pastedFiles } from '@/editor/pasted-input'
import { tableCaret } from '@/editor/table-edit'
import { blockIdOf } from '@/editor/token-ids'
import { pickerHasChoice } from '@/editor/use-block-keyboard'
import { attachmentRowsEqual } from '@/hooks/useBatchAttachments'
import { arraysShallowEqual, type InlineProperty } from '@/hooks/useExtraBlockProperties'
import { inlineImageIds } from '@/lib/attachment-ref'
import type { AttachmentRow, OpRef } from '@/lib/bindings'
import { isInternalPropertyKey, processCheckboxSyntax } from '@/lib/block-utils'
import { carriesFiles } from '@/lib/file-drag'
import { t } from '@/lib/i18n'
import { matchesShortcutBinding, tipTapShortcutMap } from '@/lib/keyboard-config'
import { BULLET_GLYPH } from '@/lib/list-marker-glyph'
import type { ListStyle } from '@/lib/list-style'
import { pdfSourceOf } from '@/lib/pdf-highlights'
import { isPrintFilling, PRINT_FILL } from '@/lib/print-fill'
import type { PriorityStep } from '@/lib/priority-levels'
import { scrollParentY } from '@/lib/scroll-parent'
import {
  isClosedTaskState,
  isTodoState,
  TASK_STATE_LABEL_KEYS,
  taskStateFromMarker,
  type TodoState,
  TASK_STATE_TO_MARKER,
} from '@/lib/task-states'
import type { FlatBlock } from '@/lib/tree-utils'
import {
  bumpFlushSeq,
  commitCheckboxState,
  type PageBlockStoreLike,
} from '@/stores/inline-property-commit'

/** A block's task state and the list style it shows: one of them at most. */
export interface TaskOrList {
  task: TodoState | null
  style: ListStyle
}

export const taskOrListOf = (
  id: string,
  row: FlatBlock | undefined,
  lists: PageLists,
): TaskOrList => ({
  task: (row?.todo_state ?? null) as TodoState | null,
  style: lists.shownStyleOf(id),
})

/** What page mode does to a block through block mode's commands. */
export interface PageTaskActions {
  /** Cycle block `id`'s task state, as block mode's key does. */
  cycle: (id: string) => void | Promise<void>
  /** Set block `id`'s task state once it is saved, as its checkbox and Enter in a task do. */
  setTask: (id: string, state: TodoState | null) => void | Promise<void>
  /** Give block `id` the task state or the list style of `kind`, once it is saved. */
  setKind: (id: string, kind: TaskOrList) => Promise<void> | void
  /** Step block `id`'s priority, as block mode's badge and menu do. */
  cyclePriority: (id: string, next?: PriorityStep) => void | Promise<void>
  /** Set block `id`'s priority, as block mode's priority keys do. */
  setPriority: (id: string, level: '1' | '2' | '3') => void
  /** Set one task state, or none, on every block of `ids`, as block mode's batch toolbar does. */
  setTodo: (ids: string[], state: string | null) => void
  /** Set one priority on every block of `ids`, as block mode's batch toolbar does. */
  setPriorities: (ids: string[], level: '1' | '2' | '3') => void
  /** Copy the blocks `ids`, with the blocks under them and all they hold, after the last. */
  duplicate: (ids: string[]) => void
  /** Open block mode's date picker on block `id`'s due or scheduled date. */
  openDatePicker: (id: string, mode: 'due' | 'schedule', anchor?: HTMLElement) => void
  /** Open it on the dates of every block of `ids`. */
  openDatesPicker: (ids: string[], mode: 'due' | 'schedule') => void
  /** Open block mode's date picker to link a date's page at the caret. */
  openDateLinkPicker: () => void
  /** Open block mode's property drawer on block `id`. */
  openPropertyDrawer: (id: string, key?: string) => void
  /** Open block mode's history sheet on block `id`. */
  openHistory: (id: string) => void
  /** A property editor, the drawer or the history sheet closed: read the page's properties again. */
  propertiesEdited: () => void
  /** An attachment was deleted, renamed or added: read the page's attachments again. */
  attachmentsChanged: () => void
  /** Attach `files` to block `id`, as block mode's paste and drop do. */
  attach: (id: string, files: File[]) => void
  /** Put the caret in block `id`'s text, as a click on block mode's static block edits it. */
  edit: (id: string) => void
  /** Write the expression block mode's query builder saved for block `id`; resolves whether it did. */
  saveQuery: (id: string, expression: string) => Promise<boolean>
}

/** Where page mode reads block tasks, and what it does to them. */
export interface PageTaskSource extends PageTaskActions {
  /** Block `id`'s row, as the page store holds it. */
  blockOf: (id: string) => FlatBlock | undefined
  /** Block `id`'s properties, as block mode's row draws them. */
  propertiesOf: (id: string) => InlineProperty[]
  /** Block `id`'s attachments. */
  attachmentsOf: (id: string) => AttachmentRow[]
  /** The pictures its text has drawn, `now` among them (`PageAttachments`). */
  picturesDrawn: (id: string, now: readonly string[]) => string[]
  /** How many blocks reference block `id`. */
  refCountOf: (id: string) => number
  /** The attached tags its text does not show. */
  tagsOf: (id: string) => readonly string[]
  /** The day whose date chips only the caret's block shows (`RestingDayContext`), or `null`. */
  restingDayOf: () => string | null
  /** Show block `id`'s references, as its reference count does in block mode: zoomed there. */
  openReferences: (id: string) => void
  /** Call `listener` on every change of the page store, the properties, the attachments or the resting day. */
  subscribe: (listener: () => void) => () => void
  /**
   * Where a ref property's chip, a query result or an embed's open-source goes:
   * block mode's chip navigation.
   */
  navigate: (id: string) => void
  /** Block mode's title for a block, as a query's results name it. */
  resolveBlockTitle: (id: string) => string
}

/**
 * When the blocks' controls mount: one `IntersectionObserver` per editor, whose
 * root is the scroller the page is in, mounts a block's the first time it
 * comes within a screen of the viewport. The caret's block mounts at once,
 * and so does a block drawn anew (a new depth) whose id has mounted before. A
 * print, and a runtime without the observer, mount everything.
 *
 * The observer works out each block it watches on every frame the page lays
 * out, a key typed included, so it watches only the waiting blocks within two
 * screens of the viewport (`pick`), picked again as the page scrolls or
 * changes size; a block drawn anew is watched at once, until the next pick.
 */
class ControlsGate {
  private readonly waiting = new Map<Node | null, () => void>()
  /** The waiting blocks the observer watches. */
  private readonly watched = new Set<Element>()
  private readonly shown = new Set<string>()
  private observer: IntersectionObserver | null = null
  private root: HTMLElement | null = null
  private frame = 0
  private readonly editor: Editor

  constructor(editor: Editor) {
    this.editor = editor
  }

  /** Call `reveal` once `dom`, block `id`'s, nears the viewport. */
  watch(dom: Element, id: string, reveal: () => void): void {
    if (typeof IntersectionObserver === 'undefined' || isPrintFilling() || this.shown.has(id)) {
      reveal()
      return
    }
    this.waiting.set(dom, () => {
      this.shown.add(id)
      reveal()
    })
    if (this.observer === null && !this.start()) return
    this.observe(dom)
    this.schedule()
  }

  reveal(dom: Node | null): void {
    const reveal = this.waiting.get(dom)
    if (reveal === undefined) return
    // Only an element waits.
    this.unwatch(dom as Element)
    reveal()
  }

  unwatch(dom: Element): void {
    this.waiting.delete(dom)
    this.watched.delete(dom)
    this.observer?.unobserve(dom)
  }

  /** The observer, once the editor is in the page: its scroller is the root. */
  private start(): boolean {
    // `EditorContent` builds the node views again once it is, and each new one watches itself.
    const host = this.editor.options.element
    if (!(host instanceof HTMLElement) || !host.isConnected) return false
    const root = scrollParentY(host)
    this.root = root
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (entry.isIntersecting) this.reveal(entry.target)
      },
      { root, rootMargin: '100% 0px' },
    )
    const scroller = root ?? window
    scroller.addEventListener('scroll', this.schedule)
    window.addEventListener(PRINT_FILL, this.revealAll)
    // The blocks move, or the viewport changes, without a scroll.
    const resized = new ResizeObserver(this.schedule)
    resized.observe(this.editor.view.dom)
    resized.observe(root ?? document.documentElement)
    this.editor.on('destroy', () => {
      scroller.removeEventListener('scroll', this.schedule)
      window.removeEventListener(PRINT_FILL, this.revealAll)
      resized.disconnect()
      cancelAnimationFrame(this.frame)
      this.frame = 0
    })
    return true
  }

  private observe(dom: Element): void {
    if (this.watched.has(dom)) return
    this.watched.add(dom)
    // Called only once `start` has made the observer.
    ;(this.observer as IntersectionObserver).observe(dom)
  }

  private readonly revealAll = (): void => {
    for (const dom of this.waiting.keys()) this.reveal(dom)
  }

  private readonly schedule = (): void => {
    if (this.frame !== 0) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      this.pick()
    })
  }

  /** Watch the waiting blocks within two screens of the viewport, and no others. */
  private pick(): void {
    const box = this.root?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight }
    const screen = box.bottom - box.top
    const top = box.top - 2 * screen
    const bottom = box.bottom + 2 * screen
    const blocks = this.editor.view.dom.children
    const near = new Set<Element>()
    for (let i = firstReaching(blocks, top); i < blocks.length; i += 1) {
      const block = blocks[i] as Element
      if (block.classList.contains(HIDDEN_CLASS)) continue
      if (block.getBoundingClientRect().top > bottom) break
      if (this.waiting.has(block)) near.add(block)
    }
    for (const dom of this.watched) {
      if (near.has(dom)) continue
      this.watched.delete(dom)
      ;(this.observer as IntersectionObserver).unobserve(dom)
    }
    for (const dom of near) this.observe(dom)
  }
}

/**
 * The index of the first of `blocks` shown whose bottom is at or below `y`, or
 * their count: shown blocks are laid out in order, and a hidden one has no box.
 */
function firstReaching(blocks: HTMLCollection, y: number): number {
  let lo = 0
  let hi = blocks.length
  let found = blocks.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    let at = mid
    while (at < hi && (blocks[at] as Element).classList.contains(HIDDEN_CLASS)) at += 1
    if (at < hi && (blocks[at] as Element).getBoundingClientRect().bottom < y) {
      lo = at + 1
    } else {
      // `at` reaches `hi` only past hidden blocks, which the caller skips.
      found = at
      hi = mid
    }
  }
  return found
}

const gates = new WeakMap<Editor, ControlsGate>()

function gateOf(editor: Editor): ControlsGate {
  let gate = gates.get(editor)
  if (gate === undefined) {
    gate = new ControlsGate(editor)
    gates.set(editor, gate)
  }
  return gate
}

let nextTextId = 0

/**
 * Block mode's component, outside the block's editable text: its box at
 * once, the component in it from `mount` on.
 */
class Control<P extends BlockInlineControlsProps | PageBlockMetadataProps | StaticBlockProps> {
  readonly element = document.createElement('div')
  private renderer: ReactRenderer<unknown, P> | null = null
  private props: P
  private readonly component: React.ComponentType<P>
  private readonly editor: Editor

  constructor(component: React.ComponentType<P>, props: P, editor: Editor, className: string) {
    this.component = component
    this.props = props
    this.editor = editor
    this.element.contentEditable = 'false'
    this.element.className = className
    // Left to right, and its words left out of the block's direction.
    this.element.dir = 'ltr'
  }

  /** What the empty box says to assistive technology, until the component says it. */
  label(text: string): void {
    if (this.renderer !== null) return
    this.element.setAttribute('role', 'img')
    this.element.setAttribute('aria-label', text)
  }

  /** Once: the block's gate reveals it once. */
  mount(): void {
    this.renderer = new ReactRenderer(this.component, { editor: this.editor, props: this.props })
    this.element.removeAttribute('role')
    this.element.removeAttribute('aria-label')
    this.element.append(this.renderer.element)
  }

  update(props: P): void {
    this.props = props
    this.renderer?.updateProps(props)
  }

  destroy(): void {
    this.renderer?.destroy()
    this.element.remove()
  }
}

interface Metadata {
  closed: boolean
  priority: string | null
  dueDate: string | null
  scheduledDate: string | null
  properties: InlineProperty[]
  attachments: AttachmentRow[]
  inlineImages: string[]
  refCount: number
  tagIds: readonly string[]
}

const sameMetadata = (a: Metadata | null, b: Metadata): boolean =>
  a !== null &&
  a.closed === b.closed &&
  a.priority === b.priority &&
  a.dueDate === b.dueDate &&
  a.scheduledDate === b.scheduledDate &&
  arraysShallowEqual(a.properties, b.properties) &&
  attachmentRowsEqual(a.attachments, b.attachments) &&
  a.inlineImages.join() === b.inlineImages.join() &&
  a.refCount === b.refCount &&
  a.tagIds.join() === b.tagIds.join()

/** Block mode's outline lines (`SortableBlock`) for a block at `depth`, outermost first. */
function guidesAt(depth: number): HTMLElement[] {
  return Array.from({ length: depth }, (_, level) => {
    const guide = document.createElement('span')
    guide.className = 'indent-guide'
    guide.contentEditable = 'false'
    guide.setAttribute('aria-hidden', 'true')
    guide.setAttribute('data-testid', 'indent-guide')
    guide.setAttribute('data-cell', String(depth - level))
    guide.style.left = `calc(var(--indent-width) * ${level - depth} + var(--block-mark-center) - 0.5px)`
    return guide
  })
}

/**
 * A block as a node view: its text; before it, outside the editable text,
 * block mode's chevron while blocks are under it (`page-gutter.ts`), and its
 * checkbox while the block holds a task state; after it a query's results or
 * an embed while its text is one (`page-rendered.ts`); and under it the
 * attachments, priority badge, date chips, repeat rule and property chips
 * while it holds any.
 */
class PageBlockView implements NodeView {
  readonly dom = document.createElement('div')
  readonly contentDOM = document.createElement('div')
  private readonly gutter = new PageGutter(this.dom, () => this.fold())
  private checkbox: Control<BlockInlineControlsProps> | null = null
  private rendered: Control<StaticBlockProps> | null = null
  private metadata: Control<PageBlockMetadataProps> | null = null
  private marker: HTMLElement | null = null
  private shownState: string | null = null
  private shownMetadata: Metadata | null = null
  private revealed = false
  private current: boolean
  private node: PMNode
  private readonly editor: Editor
  private readonly tasks: PageTaskSource
  private readonly gate: ControlsGate
  private readonly unsubscribe: () => void
  private readonly unsubscribeMarker: () => void
  private readonly lists: PageLists
  /** `''` for TipTap's empty document's block, which no source holds anything for. */
  private readonly id: string

  constructor(
    node: PMNode,
    attributes: Record<string, unknown>,
    decorations: readonly Decoration[],
    editor: Editor,
    tasks: PageTaskSource,
    lists: PageLists,
  ) {
    this.node = node
    this.id = blockIdOf(node) ?? ''
    this.editor = editor
    this.tasks = tasks
    this.gate = gateOf(editor)
    this.current = isCurrentBlock(decorations)
    this.dom.setAttribute('data-page-block', '')
    for (const [key, value] of Object.entries(attributes)) this.dom.setAttribute(key, String(value))
    // The chevron shows on hovering the block, as block mode's row (`COLLAPSE_TOGGLE_HIDDEN_AT_REST`).
    this.dom.classList.add('group')
    // The block's text and its list marker run and mirror in the direction of
    // the text's first strong letter; the controls carry their own.
    this.dom.dir = 'auto'
    this.contentDOM.className = 'page-block-content'
    // Not the block's id: two panes can hold one page.
    this.contentDOM.id = `page-block-text-${nextTextId++}`
    this.dom.append(...guidesAt(depthOf(node)), this.contentDOM)
    this.gutter.show(foldIn(decorations))
    this.show()
    this.showRendered(renderedText(node))
    this.unsubscribe = tasks.subscribe(() => this.show())
    this.lists = lists
    this.unsubscribeMarker = this.followMarker(this.id)
    this.gate.watch(this.dom, this.id, () => this.reveal())
  }

  /**
   * Draw block `id`'s marker, and again each time its list changes it. The list
   * reads the document, so a block whose text stops opening with a paragraph
   * loses its marker the same way.
   */
  private followMarker(id: string): () => void {
    const draw = (): void => this.showMarker(this.lists.markerOf(id))
    draw()
    return this.lists.subscribe(id, draw)
  }

  /** Block mode's list marker, before the text on its first line; none for a plain block. */
  private showMarker(text: string): void {
    if (text === '') {
      this.marker?.remove()
      this.marker = null
      this.spaceAsItem()
      return
    }
    if (this.marker === null) {
      this.marker = document.createElement('span')
      this.marker.className = 'list-marker'
      this.marker.contentEditable = 'false'
      this.marker.setAttribute('aria-hidden', 'true')
      this.marker.setAttribute('data-testid', 'list-marker')
      this.dom.insertBefore(this.marker, this.contentDOM)
    }
    this.marker.textContent = text
    this.marker.setAttribute('data-list-style', text === BULLET_GLYPH ? 'bullet' : 'ordered')
    this.spaceAsItem()
  }

  /** Space a list item or a task closer to the next than a paragraph (`editor.css`). */
  private spaceAsItem(): void {
    this.dom.toggleAttribute('data-list-item', this.marker !== null || this.shownState !== null)
  }

  /** Mount the controls, and from now on every control the block gains. */
  private reveal(): void {
    this.revealed = true
    this.checkbox?.mount()
    this.rendered?.mount()
    this.metadata?.mount()
  }

  /** Draw what the store holds for the block, where it is not what is drawn. */
  private show(): void {
    const { id } = this
    const block = this.tasks.blockOf(id)
    const attachments = this.tasks.attachmentsOf(id)
    const restingDay = this.current ? null : this.tasks.restingDayOf()
    const shownDate = (date: string | null | undefined): string | null =>
      date == null || date === restingDay ? null : date
    this.showState(id, block?.todo_state ?? null)
    this.showMetadata(id, {
      closed: isClosedTaskState(block?.todo_state),
      priority: block?.priority ?? null,
      dueDate: shownDate(block?.due_date),
      scheduledDate: shownDate(block?.scheduled_date),
      properties: this.tasks.propertiesOf(id),
      attachments,
      inlineImages:
        attachments.length > 0
          ? this.tasks.picturesDrawn(id, inlineImageIds(blockDocJson(this.node)))
          : [],
      refCount: this.tasks.refCountOf(id),
      tagIds: this.tasks.tagsOf(id),
    })
  }

  private showState(id: string, state: string | null): void {
    if (state === this.shownState) return
    this.shownState = state
    this.spaceAsItem()
    if (state === null) {
      this.checkbox?.destroy()
      this.checkbox = null
      this.dom.removeAttribute('data-todo-state')
      return
    }
    this.dom.setAttribute('data-todo-state', state)
    const props: BlockInlineControlsProps = {
      textId: this.contentDOM.id,
      blockId: id,
      todoState: state,
      onSetTodo: this.tasks.setTask,
    }
    let checkbox = this.checkbox
    if (checkbox === null) {
      checkbox = new Control(BlockInlineControls, props, this.editor, 'page-block-controls')
      this.checkbox = checkbox
      this.dom.insertBefore(checkbox.element, this.marker ?? this.contentDOM)
      if (this.revealed) checkbox.mount()
    } else {
      checkbox.update(props)
    }
    checkbox.label(isTodoState(state) ? t(TASK_STATE_LABEL_KEYS[state]) : state)
  }

  /** Block mode's static block for `text`, a query or an embed, after the editable text; none for null. */
  private showRendered(text: string | null): void {
    const { id } = this
    if (text === null) {
      this.rendered?.destroy()
      this.rendered = null
      this.dom.removeAttribute(RENDERED)
      return
    }
    const props: StaticBlockProps = {
      blockId: id,
      content: text,
      onFocus: this.tasks.edit,
      onNavigate: this.tasks.navigate,
      resolveBlockTitle: this.tasks.resolveBlockTitle,
      onSaveQuery: this.tasks.saveQuery,
    }
    let rendered = this.rendered
    if (rendered === null) {
      rendered = new Control(StaticBlock, props, this.editor, 'page-block-rendered')
      this.rendered = rendered
      this.contentDOM.after(rendered.element)
      if (this.revealed) rendered.mount()
    } else {
      rendered.update(props)
    }
    this.dom.setAttribute(RENDERED, '')
  }

  private showMetadata(id: string, metadata: Metadata): void {
    if (sameMetadata(this.shownMetadata, metadata)) return
    this.shownMetadata = metadata
    const {
      closed,
      priority,
      dueDate,
      scheduledDate,
      properties,
      attachments,
      inlineImages,
      refCount,
      tagIds,
    } = metadata
    // As `SortableBlock` filters them: the repeat rule and a highlight's place have their own
    // chips, the rest are the app's.
    const filteredProperties = properties.filter(({ key }) => !isInternalPropertyKey(key))
    const repeats = properties.some(({ key }) => key === 'repeat')
    const drawn =
      priority !== null ||
      dueDate !== null ||
      scheduledDate !== null ||
      repeats ||
      pdfSourceOf(properties) !== null ||
      filteredProperties.length > 0 ||
      attachments.length > 0 ||
      refCount > 0 ||
      tagIds.length > 0
    if (!drawn) {
      this.metadata?.destroy()
      this.metadata = null
      return
    }
    const props: PageBlockMetadataProps = {
      blockId: id,
      closed,
      priority,
      dueDate,
      scheduledDate,
      properties,
      filteredProperties,
      attachments,
      inlineImages,
      refCount,
      tagIds,
      onOpenReferences: this.tasks.openReferences,
      onTogglePriority: this.tasks.cyclePriority,
      onOpenDatePicker: this.tasks.openDatePicker,
      onShowProperties: this.tasks.openPropertyDrawer,
      onNavigate: this.tasks.navigate,
      onEdited: this.tasks.propertiesEdited,
      onAttachmentsChanged: this.tasks.attachmentsChanged,
    }
    let row = this.metadata
    if (row === null) {
      row = new Control(PageBlockMetadata, props, this.editor, 'page-block-metadata')
      this.metadata = row
      this.dom.append(row.element)
      if (this.revealed) row.mount()
    } else {
      row.update(props)
    }
  }

  /**
   * A new id or depth draws the block anew: its attributes, and the controls of
   * that id. A query's results or an embed follow the text only while the caret
   * is out of the block: while it is in, the text shows instead.
   */
  update(node: PMNode, decorations: readonly Decoration[]): boolean {
    // Of one type, as the page's every block is (`PageDocument`).
    if (
      blockIdOf(node) !== blockIdOf(this.node) ||
      node.attrs['depth'] !== this.node.attrs['depth']
    ) {
      return false
    }
    this.node = node
    this.current = isCurrentBlock(decorations)
    this.show()
    this.gutter.show(foldIn(decorations))
    if (!this.current) this.showRendered(renderedText(node))
    return true
  }

  private fold(): void {
    toggleFold(this.id)(this.editor.state, this.editor.view.dispatch)
  }

  /** Only the text is the document's: the controls are redrawn by React, and added or removed here. */
  ignoreMutation(mutation: MutationRecord | { type: 'selection'; target: Node }): boolean {
    return mutation.type !== 'selection' && !this.contentDOM.contains(mutation.target)
  }

  /**
   * The controls' own clicks and keys are their buttons', not the editor's. A file let go on one is
   * the block's, but for a line open in an embed, which takes its own.
   */
  stopEvent(event: Event): boolean {
    const target = event.target as Element
    // Null for a typed letter's `beforeinput`.
    const { dataTransfer } = event as Partial<DragEvent>
    if (
      dataTransfer != null &&
      carriesFiles(dataTransfer) &&
      target.closest('.block-editor') === null
    )
      return false
    return [this.gutter, this.checkbox, this.rendered, this.metadata].some(
      (control) => control?.element?.contains(target) === true,
    )
  }

  destroy(): void {
    this.unsubscribe()
    this.unsubscribeMarker()
    this.gate.unwatch(this.dom)
    this.checkbox?.destroy()
    this.rendered?.destroy()
    this.metadata?.destroy()
  }
}

/** The block the caret is in. */
export function caretBlockId(state: EditorState): string | null {
  const { $head } = state.selection
  return $head.depth < 1 ? null : blockIdOf($head.node(1))
}

/** The block under `event`'s pointer: ProseMirror calls the drop handler only once it has a position. */
function blockAtPointer(view: EditorView, event: MouseEvent): string | null {
  const block = (event.target as Element).closest<HTMLElement>('[data-page-block-id]')
  if (block !== null) return block.dataset['pageBlockId'] as string
  const at = view.posAtCoords({ left: event.clientX, top: event.clientY }) as { pos: number }
  const $at = view.state.doc.resolve(at.pos)
  return blockIdOf($at.depth >= 1 ? $at.node(1) : (($at.nodeAfter ?? $at.nodeBefore) as PMNode))
}

/**
 * The block a paste goes to: the caret's, or the first a selection of whole
 * blocks (Ctrl+A) holds, which starts before it.
 */
function pasteBlockId(state: EditorState): string | null {
  return caretBlockId(state) ?? blockIdOf(state.selection.$from.nodeAfter as PMNode)
}

/** What the task button and key set on a selection of several blocks: none where each is a task, else TODO. */
export function selectionTodo(
  ids: readonly string[],
  stateOf: (id: string) => string | null | undefined,
): 'TODO' | null {
  return ids.every((id) => stateOf(id) != null) ? null : 'TODO'
}

/**
 * Make block `id` a task once a save has made the block. Where that save is refused the block gets
 * the marker as text, which becomes the task as any typed one does.
 */
function makeTask(
  editor: Editor,
  tasks: PageTaskSource,
  pending: Map<string, TodoState>,
  id: string,
  todoState: TodoState,
  written: Promise<void> | void,
): void {
  pending.set(id, todoState)
  let now = id
  const follow = ({ transaction }: { transaction: Transaction }): void => {
    now = (transaction.getMeta(REKEYED) as Map<string, string> | undefined)?.get(now) ?? now
  }
  editor.on('transaction', follow)
  void Promise.resolve(written).finally(() => {
    editor.off('transaction', follow)
    // Taken off meanwhile, or another put there, it stays so.
    if (pending.get(id) !== todoState) return
    pending.delete(id)
    if (editor.isDestroyed || tasks.blockOf(id) !== undefined) return
    const { doc, tr } = editor.state
    const index = blockIndex(doc, now)
    if (index === null || doc.child(index).child(0).type.name !== 'paragraph') return
    const marker = `[${TASK_STATE_TO_MARKER[todoState]}] `
    editor.view.dispatch(tr.insertText(marker, startOf(doc, index) + 2))
  })
}

/**
 * Block mode's task keys, on the block the caret is in, the task and priority ones on every
 * block of a selection of several: Enter in a task makes
 * the block it makes a task, unchecked, `cycleTaskState` (Ctrl+Enter) cycles
 * its task, `priority1`–`priority3` (Ctrl+Shift+1–3) set its priority, bound
 * as block mode's `PriorityShortcuts` binds them,
 * `openDatePicker` (Ctrl+Shift+D) opens the date picker to link a date at the
 * caret, and `openPropertiesDrawer` (Ctrl+Shift+P) opens its property drawer.
 * Files pasted go to the caret's block, and files dropped to the block they
 * land on.
 */
// Configured only through `pageTasks`, so its options are always set.
const PageTaskKeys = Extension.create<
  { tasks: PageTaskSource; lists: PageLists },
  { pending: Map<string, TodoState>; before: MarkerBefore; given: GivenByMarker<TaskOrList> }
>({
  name: 'pageTaskKeys',
  // Ahead of the list keys' Enter (a `- [ ] ` being typed is a bullet with a task's text), page mode's
  // own (`PageKeys`) and the hard break's Mod-Enter.
  priority: 1002,
  addStorage: () => ({
    // The tasks made here whose state waits for the save that makes the block.
    pending: new Map(),
    before: new MarkerBefore((state) => checkboxLength(state) > 0),
    given: new GivenByMarker(),
  }),
  addInputRules() {
    const { editor, storage } = this
    const { tasks, lists } = this.options
    return [
      new InputRule({
        find: TYPED_CHECKBOX_RE,
        // Backspace takes the checkbox off, as it does a list block's marker.
        undoable: false,
        handler: ({ state, match }) => {
          const { $from } = state.selection
          if (
            !inOwnTextblock($from) ||
            $from.index(1) !== 0 ||
            $from.parent.type.name !== 'paragraph'
          )
            return null
          if (storage.before.isIn(state, editor.state)) return null
          const id = blockIdOf($from.node(1)) as string
          // `find` takes no other marker than a state's.
          const todoState = taskStateFromMarker(match[1] || ' ') as TodoState
          state.tr.delete($from.start(), $from.start() + checkboxLength(state))
          storage.given.give(id, taskOrListOf(id, tasks.blockOf(id), lists), {
            task: todoState,
            style: 'none',
          })
          makeTask(editor, tasks, storage.pending, id, todoState, tasks.setTask(id, todoState))
          return undefined
        },
      }),
    ]
  },
  onTransaction({ editor, transaction }) {
    if (!transaction.docChanged || transaction.getMeta(REMOTE_PATCH) === true) return
    const { pending } = this.storage
    const { tasks } = this.options
    const given = this.storage.given.changed(transaction, editor.state, (doc, id) => {
      const index = blockIndex(doc, id)
      return index !== null && leadingTask(doc.child(index)) !== null
    })
    for (const [id, kind] of given) {
      pending.delete(id)
      const written = tasks.setKind(id, kind)
      if (kind.task !== null) makeTask(editor, tasks, pending, id, kind.task, written)
    }
  },
  addKeyboardShortcuts() {
    const { tasks } = this.options
    const { pending } = this.storage
    const isTask = (id: string): boolean =>
      pending.has(id) || (tasks.blockOf(id)?.todo_state ?? null) !== null
    /** Take block `id`'s checkbox off, leaving its date and priority; whether it had one. */
    const leaveTask = (id: string | null): boolean => {
      if (id === null || !isTask(id)) return false
      pending.delete(id)
      void tasks.setTask(id, null)
      return true
    }
    const setPriority =
      (level: '1' | '2' | '3') =>
      ({ editor }: { editor: Editor }): boolean => {
        const id = caretBlockId(editor.state)
        if (id === null) return false
        const ids = shownOf(editor.state, selectedBlockIds(editor.state))
        if (ids.length > 1) tasks.setPriorities(ids, level)
        else tasks.setPriority(id, level)
        return true
      }
    return {
      ...tipTapShortcutMap('priority1', setPriority('1')),
      ...tipTapShortcutMap('priority2', setPriority('2')),
      ...tipTapShortcutMap('priority3', setPriority('3')),
      // As a list block's (`page-lists.ts`): Enter in a task makes the block it
      // makes a task, unchecked, and Enter on an empty task leaves the list.
      Enter: ({ editor }) => {
        const { state, view } = editor
        const id = fromBlockId(state)
        if (pickerHasChoice(editor) || id === null) return false
        const block = state.selection.$from.node(1)
        // A marker the block holds as text counts, as one pasted: it is to become the task.
        if (!isTask(id) && leadingTask(block) === null) return false
        if (serialize(blockDocJson(block)).trim() === '') return leaveTask(id)
        const before = idsIn(state)
        if (!splitPageBlock(state, view.dispatch, view)) return false
        // Ids follow the text, so the block without one before is the one Enter made.
        for (const made of idsIn(editor.state)) {
          if (before.has(made)) continue
          makeTask(editor, tasks, pending, made, 'TODO', tasks.setTask(made, 'TODO'))
        }
        return true
      },
      // At a task's start the first Backspace takes the checkbox alone off, as a
      // list block's takes its marker, and so does the first Delete that would
      // join the task to the line above it. Where they go to a divider or the like
      // instead of joining, the task stays one.
      ...onBackspaces(({ editor: { state } }: { editor: Editor }) => {
        const { $from, empty } = state.selection
        if (pickerOpen(state) || !empty) return false
        if ($from.pos !== firstTokenPos($from.node(1), $from.before(1))) return false
        if (isUnderEdge(state) || tableCaret(state) !== null) return false
        return leaveTask(blockIdOf($from.node(1)))
      }),
      ...onDeletes(
        ({ editor: { state } }: { editor: Editor }) =>
          !pickerOpen(state) && leaveTask(blockDeleteJoins(state)),
      ),
    }
  },
  addProseMirrorPlugins() {
    const { tasks } = this.options
    const gate = gateOf(this.editor)
    return [
      this.storage.before.plugin(),
      new Plugin({
        // The caret's block shows its controls at once, which its keys change.
        view: () => ({
          update: (view) => {
            const { $head } = view.state.selection
            if ($head.depth >= 1) gate.reveal(view.nodeDOM($head.before(1)))
          },
        }),
        props: {
          handleKeyDown(view, event) {
            const id = caretBlockId(view.state)
            // After Ctrl+A no key acts on a block, and the hard break's would replace the page.
            if (id === null) return matchesShortcutBinding(event, 'cycleTaskState')
            if (matchesShortcutBinding(event, 'cycleTaskState')) {
              const ids = shownOf(view.state, selectedBlockIds(view.state))
              if (ids.length > 1) {
                tasks.setTodo(
                  ids,
                  selectionTodo(ids, (one) => tasks.blockOf(one)?.todo_state),
                )
              } else void tasks.cycle(id)
              return true
            }
            if (matchesShortcutBinding(event, 'openDatePicker')) {
              tasks.openDateLinkPicker()
              return true
            }
            if (matchesShortcutBinding(event, 'setDueDate')) {
              const ids = shownOf(view.state, selectedBlockIds(view.state))
              if (ids.length > 1) tasks.openDatesPicker(ids, 'due')
              else tasks.openDatePicker(id, 'due')
              return true
            }
            if (matchesShortcutBinding(event, 'openPropertiesDrawer')) {
              tasks.openPropertyDrawer(id)
              return true
            }
            if (matchesShortcutBinding(event, 'openBlockHistory')) {
              tasks.openHistory(id)
              return true
            }
            return false
          },
          // As block mode's: files win over plain text beside them.
          handlePaste(view, event) {
            const files = event.clipboardData === null ? [] : pastedFiles(event.clipboardData)
            const id = files.length === 0 ? null : pasteBlockId(view.state)
            if (id === null) return false
            tasks.attach(id, files)
            return true
          },
          handleDrop(view, event) {
            const files = Array.from(event.dataTransfer?.files ?? [])
            const id = files.length === 0 ? null : blockAtPointer(view, event)
            if (id === null) return false
            tasks.attach(id, files)
            return true
          },
        },
      }),
    ]
  },
})

/**
 * Page mode's block, drawn with its task, priority, dates, properties and
 * `lists`' marker, and the keys that set them.
 */
export function pageTasks(tasks: PageTaskSource, lists: PageLists) {
  return [
    PageBlock.extend({
      addNodeView:
        () =>
        ({ node, HTMLAttributes, decorations, editor }) =>
          new PageBlockView(node, HTMLAttributes, decorations, editor, tasks, lists),
    }),
    PageTaskKeys.configure({ tasks, lists }),
  ]
}

/**
 * The task marker block `node` starts with as text, and how many characters of
 * its first paragraph it takes: `processCheckboxSyntax`'s marker, or the bare
 * `[ ] ` and the `[] ` block mode's input rule takes too (`checkbox-input-rule.ts`).
 */
export function leadingTask(node: PMNode): { todoState: TodoState; length: number } | null {
  // A page block holds one block or more (`PageBlock`).
  const first = node.firstChild as PMNode
  if (first.type.name !== 'paragraph') return null
  // An inline node counts one character, as it takes one position.
  const text = first.textBetween(0, first.content.size, undefined, '￼')
  const written = text.replace(/^(- )?\[\] /, '$1[ ] ')
  const typed = processCheckboxSyntax(written)
  const found = typed.todoState === null ? processCheckboxSyntax(`- ${written}`) : typed
  if (found.todoState === null) return null
  return { todoState: found.todoState, length: text.length - found.cleanContent.length }
}

/** `node` without the first `length` characters of its first paragraph. */
function withoutMarker(node: PMNode, length: number): PMNode {
  const first = node.firstChild as PMNode
  return node.copy(node.content.replaceChild(0, first.copy(first.content.cut(length))))
}

/**
 * Make the task marker block `id` holds as text, as last saved, its task
 * state, through block mode's commit: the state, then the text without the
 * marker. Only a marker the edit typed counts: `loaded`, the block before it
 * was edited (none for a new block), holding one already keeps it text, as
 * block mode's `classifyUnmountFlush` does. Resolves the edit's refs, and the
 * block's text as it now stands.
 */
export async function commitPageTask(
  id: string,
  loaded: PMNode | null,
  save: PageSaveState,
  api: PageSaveApi,
  pageStore: PageBlockStoreLike,
): Promise<{ refs: OpRef[]; markdown: string | undefined }> {
  const saved = save.saved.get(id)
  if (saved === undefined) return { refs: [], markdown: undefined }
  const { node } = saved
  const untouched = { refs: [], markdown: saved.markdown }
  if (node === null || (loaded !== null && leadingTask(loaded) !== null)) return untouched
  const task = leadingTask(node)
  if (task === null) return untouched
  const refs: OpRef[] = []
  let markdown = saved.markdown
  await commitCheckboxState({
    blockId: id,
    content: saved.markdown,
    cleanContent: serialize(blockDocJson(withoutMarker(node, task.length))),
    todoState: task.todoState,
    mySeq: bumpFlushSeq(id),
    // What it resolves goes only into the result this function drops.
    edit: async (_, text) => {
      // A refused state write keeps the text as it is saved: nothing to write.
      if (text === markdown) return
      refs.push(...(await api.edit(id, text, markdown)))
      noteCommitted(save, id, [text])
      markdown = text
    },
    pageStore,
    rootParentId: save.pageId,
  })
  return { refs, markdown }
}
