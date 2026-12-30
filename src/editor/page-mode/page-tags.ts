/**
 * Page mode's typed tags: a `#name` a block holds as text becomes the
 * tag it names through block mode's own commit (`commitTypedTags`): the
 * existing tag of that name in any case, else a new one, in the page's space.
 * The editor runs it for a block once its text is saved and the caret has left
 * it, block mode's moment. The edit goes through the block commands; bringing
 * the page in afterwards patches the block's text in place, outside undo
 * history, as a change from elsewhere is (`remote-patch.ts`).
 */

import { noteCommitted, type PageSaveApi, type PageSaveState } from '@/editor/page-mode/page-save'
import type { OpRef } from '@/lib/bindings'
import { bumpFlushSeq, commitTypedTags } from '@/stores/inline-property-commit'
import { tagsWrittenAsText } from '@/stores/unmount-flush'

/**
 * Write the tags block `id` holds as text, as last saved or as `markdown` when
 * a commit wrote it since, as the tags they name. Resolves the edit's refs,
 * none when nothing was written.
 */
export async function commitPageTags(
  id: string,
  save: PageSaveState,
  api: PageSaveApi,
  markdown = save.saved.get(id)?.markdown,
): Promise<OpRef[]> {
  if (markdown === undefined) return []
  const tags = tagsWrittenAsText(markdown)
  if (tags.length === 0) return []
  const refs: OpRef[] = []
  let steps: string[] = []
  await commitTypedTags({
    blockId: id,
    content: markdown,
    tags,
    textSaved: Promise.resolve(true),
    mySeq: bumpFlushSeq(id),
    onSteps: (texts) => {
      steps = texts
    },
    edit: async (_, named) => {
      refs.push(...(await api.edit(id, named, markdown)))
      noteCommitted(save, id, steps)
    },
    spaceId: save.spaceId,
  })
  return refs
}
