/** Canvas pages in the mock backend, for the canvas suites (#7214). */

import { invoke } from '@tauri-apps/api/core'
import { vi } from 'vitest'

import type { BlockRow, PropertyRow } from '@/lib/bindings'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'

/**
 * Give the canvas viewport 1,000 × 600 px; every other element keeps the test DOM's zero size.
 * The test DOM has no layout, and a camera that sees nothing mounts no card. Returns the restore.
 */
export function sizeCanvasViewport(): () => void {
  const size = (el: HTMLElement, px: number) =>
    el.dataset['testid'] === 'canvas-viewport' ? px : 0
  const spies = [
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return size(this, 1000)
    }),
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return size(this, 600)
    }),
  ]
  return () => {
    for (const spy of spies) spy.mockRestore()
  }
}

export const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL } as const

/** The mock backend, with `over` answering first where it returns something. */
export function withBackend(over: (cmd: string, args: unknown) => unknown = () => undefined): void {
  vi.mocked(invoke).mockImplementation(
    async (cmd, args) => (await over(cmd, args)) ?? dispatch(cmd, args),
  )
}

/** The `canvas_rect` the mock backend holds for a block, or null with none. */
export function storedRect(blockId: string): string | null {
  const rows = dispatch('get_batch_properties', { blockIds: [blockId] }) as Record<
    string,
    PropertyRow[]
  >
  return rows[blockId]?.find((row) => row.key === 'canvas_rect')?.value_text ?? null
}

/** Set text property `key` of `blockId`, as `set_property` does. */
export function setText(blockId: string, key: string, value: string): void {
  dispatch('set_property', { blockId, key, value: { value_text: value } })
}

/** A page with no blocks and no canvas marker. */
export function seedPlainPage(title: string): string {
  return dispatch('create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  }) as string
}

/**
 * A canvas page whose top-level blocks are `cards`, in order: each its text and, where it is
 * placed, its `canvas_rect` value.
 */
export function seedCanvas(
  cards: ReadonlyArray<readonly [text: string, rect?: string]>,
  title = 'Board',
): { pageId: string; ids: string[] } {
  const pageId = seedPlainPage(title)
  setText(pageId, 'canvas', 'true')
  const ids: string[] = []
  for (const [content, rect] of cards) {
    const id = seedBlock(pageId, content)
    if (rect !== undefined) setText(id, 'canvas_rect', rect)
    ids.push(id)
  }
  return { pageId, ids }
}

/** A block under `parentId`, after its siblings. */
export function seedBlock(parentId: string, content: string): string {
  const { id } = dispatch('create_block', {
    blockType: 'content',
    content,
    parentId,
    index: null,
    scope: SCOPE,
    blockId: null,
  }) as BlockRow
  return id
}
