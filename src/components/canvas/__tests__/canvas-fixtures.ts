/**
 * Canvas pages in the mock backend, for the canvas suites (#7214). Importing this gives the
 * canvas viewport a size in every test of the importing file: the test DOM has no layout, and a
 * camera that sees nothing mounts no card.
 */

import { beforeEach, vi } from 'vitest'

import type { BlockRow } from '@/lib/bindings'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'

/** A 1,000 × 600 canvas viewport; every other element keeps the test DOM's zero size. */
beforeEach(() => {
  const size = (el: HTMLElement, px: number) =>
    el.dataset['testid'] === 'canvas-viewport' ? px : 0
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return size(this, 1000)
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return size(this, 600)
  })
})

export const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL } as const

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
