/**
 * Page mode's node view without `PageModeEditor`: a real editor over
 * page mode's extensions, mounted in `EditorContent` so its controls render,
 * fed by `FakeTasks`, an in-memory page store that redraws as the store does.
 * Also the mock backend's page seeding and `PageModeEditor`'s mount, for the
 * few behaviours that live in the editor's own wiring.
 */

import { act, render, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { EditorContent } from '@tiptap/react'
import { createRef } from 'react'
import { vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { idMinter, openPage, PAGE, type Row } from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { PageAttachments } from '@/editor/page-mode/page-attachments'
import { PageLists } from '@/editor/page-mode/page-lists'
import type { PageModeOpening } from '@/editor/page-mode/page-mode-switch'
import type { PageTaskSource } from '@/editor/page-mode/page-tasks'
import { PageModeEditor, type PageModeEditorHandle } from '@/editor/page-mode/PageModeEditor'
import type { InlineProperty } from '@/hooks/useExtraBlockProperties'
import type { BlockRow } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { t } from '@/lib/i18n'
import type { ListStyle } from '@/lib/list-style'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import type { FlatBlock } from '@/lib/tree-utils'
import { createPageBlockStore, PageBlockContext } from '@/stores/page-blocks'

export const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL } as const

const NEXT_STATE: Record<string, string | null> = { TODO: 'DOING', DOING: 'DONE', DONE: null }
const NEXT_PRIORITY: Record<string, string | null> = { '1': '2', '2': '3', '3': null }

/** The page store, properties and attachments the node view reads, as plain maps. */
export class FakeTasks implements PageTaskSource {
  readonly blocks = new Map<string, FlatBlock>()
  readonly properties = new Map<string, InlineProperty[]>()
  readonly attachments = new PageAttachments({})
  readonly refCounts = new Map<string, number>()
  readonly tags = new Map<string, readonly string[]>()
  restingDay: string | null = null
  private readonly listeners = new Set<() => void>()

  constructor() {
    this.attachments.subscribe(() => this.changed())
  }

  /** Change block `id`'s row as the page store would, and tell the views. */
  setBlock(id: string, patch: Partial<FlatBlock>): void {
    this.blocks.set(id, makeBlock({ ...this.blocks.get(id), id, ...patch }))
    this.changed()
  }

  setProperties(id: string, properties: InlineProperty[]): void {
    this.properties.set(id, properties)
    this.changed()
  }

  changed(): void {
    for (const listener of this.listeners) listener()
  }

  listenerCount(): number {
    return this.listeners.size
  }

  blockOf = (id: string) => this.blocks.get(id)
  propertiesOf = (id: string) => this.properties.get(id) ?? []
  attachmentsOf = (id: string) => this.attachments.of(id)
  picturesDrawn = (id: string, now: readonly string[]) => this.attachments.drawnIn(id, now)
  refCountOf = (id: string) => this.refCounts.get(id) ?? 0
  tagsOf = (id: string) => this.tags.get(id) ?? []
  restingDayOf = () => this.restingDay
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  cycle = vi.fn((id: string) => {
    this.setBlock(id, { todo_state: NEXT_STATE[this.blocks.get(id)?.todo_state ?? ''] ?? 'TODO' })
  })
  setTask = vi.fn<PageTaskSource['setTask']>((id, state) => {
    this.setBlock(id, { todo_state: state })
  })
  setKind = vi.fn<PageTaskSource['setKind']>((id, { task }) => {
    void this.setTask(id, task)
  })
  cyclePriority = vi.fn((id: string) => {
    this.setBlock(id, { priority: NEXT_PRIORITY[this.blocks.get(id)?.priority ?? ''] ?? '1' })
  })
  setPriority = vi.fn((id: string, level: '1' | '2' | '3') => {
    this.setBlock(id, { priority: level })
  })
  setTodo = vi.fn((ids: string[], state: string | null) => {
    for (const id of ids) this.setBlock(id, { todo_state: state })
  })
  setPriorities = vi.fn((ids: string[], level: '1' | '2' | '3') => {
    for (const id of ids) this.setBlock(id, { priority: level })
  })
  duplicate = vi.fn<(ids: string[]) => void>()
  openDatePicker = vi.fn<(id: string, mode: 'due' | 'schedule', anchor?: HTMLElement) => void>()
  openDatesPicker = vi.fn<(ids: string[], mode: 'due' | 'schedule') => void>()
  openDateLinkPicker = vi.fn<() => void>()
  openPropertyDrawer = vi.fn<(id: string, key?: string) => void>()
  openHistory = vi.fn<(id: string) => void>()
  propertiesEdited = vi.fn<() => void>()
  attachmentsChanged = vi.fn<() => void>()
  attach = vi.fn<(id: string, files: File[]) => void>()
  edit = vi.fn<(id: string) => void>()
  saveQuery = vi.fn((_id: string, _expression: string) => Promise.resolve(true))
  navigate = vi.fn<(id: string) => void>()
  openReferences = vi.fn<(id: string) => void>()
  resolveBlockTitle = (id: string) => `title of ${id}`
}

/** `lists`, whose `setStyle` shows a style and settles its write at once, as a write that succeeds. */
export function listSource(lists: PageLists) {
  return {
    lists,
    setStyle: vi.fn((id: string, style: ListStyle) => {
      lists.settle(id, lists.want(id, style), style)
    }),
  }
}

/** `rows` in page mode's editor with `tasks`' controls and `lists`' markers, rendered. */
export function mountNodeViews(
  rows: readonly Row[],
  tasks: FakeTasks = new FakeTasks(),
  lists: PageLists = new PageLists(
    {},
    rows.map(([id, depth]) => ({ id, depth })),
    () => false,
  ),
) {
  const source = listSource(lists)
  const editor = openPage(rows, idMinter(), undefined, source, tasks)
  editor.setOptions({ editorProps: { attributes: { 'aria-label': t('pageMode.editorLabel') } } })
  const store = createPageBlockStore(PAGE)
  const view = render(
    <PageBlockContext.Provider value={store}>
      <div data-testid="scroller" style={{ overflowY: 'auto' }}>
        <EditorContent editor={editor} />
      </div>
    </PageBlockContext.Provider>,
  )
  return { ...view, editor, tasks, lists, setStyle: source.setStyle }
}

/** Block `id`'s view in `container`. */
export function blockEl(container: HTMLElement, id: string): HTMLElement {
  const found = container.querySelector(`[data-page-block-id="${id}"]`)
  if (!(found instanceof HTMLElement)) throw new Error(`no block ${id}`)
  return found
}

/** `selector` in `el`, now: a wait would turn a mutant's quick red into a timeout. */
export function getIn(el: HTMLElement, selector: string): HTMLElement {
  const found = el.querySelector(selector)
  if (!(found instanceof HTMLElement)) throw new Error(`no ${selector}`)
  return found
}

/**
 * Let a control's render land: `ReactRenderer` renders on a microtask. No
 * retrying wait, so a mutant that draws nothing goes red at once, not after
 * the setup's long `asyncUtilTimeout`, which Stryker counts as a timeout.
 */
export async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
  })
}

/**
 * Let the reads a render starts land, over the mock backend: its answers and
 * TanStack Query's notifications each take a task, so this runs a fixed count
 * of them, in order, rather than waiting on the clock.
 */
export async function settleReads(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

/** `selector` in `el`, once the renders queued have landed. */
export async function findIn(el: HTMLElement, selector: string): Promise<HTMLElement> {
  await settle()
  return getIn(el, selector)
}

/**
 * Lower page mode's cap for one test, as an e2e build may (`page-mode-fit.ts`); the caller's
 * `vi.unstubAllEnvs` and `vi.unstubAllGlobals` give the app's back.
 */
export function lowerPageModeCap(cap: number): void {
  vi.stubEnv('VITE_E2E', 'true')
  vi.stubGlobal('__pageModeBlockCap', cap)
}

/** A page in the mock backend holding `texts`, one top-level block each; resolves its id. */
export function seedPage(
  texts: readonly string[],
  title = 'Page mode',
): { pageId: string; ids: string[] } {
  const pageId = dispatch('create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  }) as string
  const created = dispatch('create_blocks_batch', {
    specs: texts.map((content) => ({
      blockType: 'content',
      content,
      parentId: pageId,
      position: null,
    })),
  }) as { blocks: BlockRow[] }
  return { pageId, ids: created.blocks.map((block) => block.id) }
}

/** `PageModeEditor` on `pageId`, as `PageEditor` mounts it. */
export function renderPageMode(
  pageId: string,
  props: {
    onNavigateToPage?: NavigateToPageFn
    opening?: PageModeOpening
    onShown?: () => void
  } = {},
) {
  const store = createPageBlockStore(pageId)
  const handle = createRef<PageModeEditorHandle>()
  const onBlocked = vi.fn()
  const view = render(
    <PageBlockContext.Provider value={store}>
      <PageModeEditor pageId={pageId} onBlocked={onBlocked} ref={handle} {...props} />
    </PageBlockContext.Provider>,
  )
  return { ...view, store, handle, onBlocked }
}

/**
 * Page mode's editor, once page mode has finished opening: mounted after its read of the page
 * lands, and past the frame in which the opening's caret placement takes focus (TipTap's `focus`
 * focuses a frame late), so the caller sees the focus the opening took, or that it took none.
 */
export async function editorIn(container: HTMLElement): Promise<Editor> {
  const editor = await waitFor(() => {
    const dom = container.querySelector('[data-testid="page-mode-editor"]') as
      | (HTMLElement & { editor?: Editor })
      | null
    if (dom?.editor === undefined) throw new Error('page mode editor not mounted')
    return dom.editor
  })
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
  return editor
}
