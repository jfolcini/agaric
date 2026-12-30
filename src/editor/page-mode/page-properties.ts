/**
 * Page mode's block properties. A block's properties are the property
 * commands', not the document's, as its task is (`page-tasks.ts`): page mode
 * reads them with the page (`readPageFit`) and again each time it brings the
 * page in, and each block's row draws them as block mode's does: the property
 * chips and the repeat rule (`BlockMetadataRow`). A chip opens block mode's
 * property editor, and the `+N` pill its property drawer.
 *
 * A `key:: value` line typed into a block becomes the property once the caret
 * has left the block, through block mode's own commit
 * (`commitInlineProperties`): only a line whose key the block did not hold as
 * text before it was edited, as block mode's `classifyUnmountFlush` decides.
 */

import type { Node as PMNode } from '@tiptap/pm/model'

import { serialize } from '@/editor/markdown-serializer'
import { blockDocJson } from '@/editor/page-mode/page-document'
import { noteCommitted, type PageSaveApi, type PageSaveState } from '@/editor/page-mode/page-save'
import { extraPropertiesOf, type InlineProperty } from '@/hooks/useExtraBlockProperties'
import type { OpRef, PropertyRow } from '@/lib/bindings'
import { parseInlineProperties } from '@/lib/inline-property-parse'
import { bumpFlushSeq, commitInlineProperties } from '@/stores/inline-property-commit'
import { addedInlineProperties } from '@/stores/unmount-flush'

const NONE: InlineProperty[] = []

/** The page's block properties as block mode's row draws them, by block id. */
export class PageProperties {
  private shown = new Map<string, InlineProperty[]>()
  private readonly listeners = new Set<() => void>()

  constructor(rows: Record<string, PropertyRow[]>) {
    this.take(rows)
  }

  of(id: string): InlineProperty[] {
    return this.shown.get(id) ?? NONE
  }

  /** Hold what a read of the page found, and tell the listeners. */
  take(rows: Record<string, PropertyRow[]>): void {
    this.shown = new Map(Object.entries(rows).map(([id, list]) => [id, extraPropertiesOf(list)]))
    for (const listener of this.listeners) listener()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}

/**
 * Make the `key:: value` lines block `id` holds as text, as last saved or as
 * `markdown` when a commit wrote it since, its properties, through block
 * mode's commit: each property, then the text without the lines written. Only
 * a line whose key `loaded`, the block before it was edited (none for a new
 * block), did not hold counts. Resolves the edit's refs, and the block's text
 * as it now stands.
 */
export async function commitPageProperties(
  id: string,
  loaded: PMNode | null,
  save: PageSaveState,
  api: PageSaveApi,
  markdown = save.saved.get(id)?.markdown,
): Promise<{ refs: OpRef[]; markdown: string | undefined }> {
  if (markdown === undefined) return { refs: [], markdown }
  const inlineProps =
    loaded === null
      ? parseInlineProperties(markdown)
      : addedInlineProperties(serialize(blockDocJson(loaded)), markdown)
  if (inlineProps.length === 0) return { refs: [], markdown }
  const refs: OpRef[] = []
  let written = markdown
  let steps: string[] = []
  await commitInlineProperties({
    blockId: id,
    content: markdown,
    inlineProps,
    mySeq: bumpFlushSeq(id),
    onSteps: (texts) => {
      steps = texts
    },
    edit: async (_, text) => {
      // Every line refused: the text stays as it is saved.
      if (text === written) return
      refs.push(...(await api.edit(id, text, written)))
      noteCommitted(save, id, steps)
      written = text
    },
    rootParentId: save.pageId,
    spaceId: save.spaceId,
  })
  return { refs, markdown: written }
}
