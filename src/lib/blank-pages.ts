import { unwrap } from '@/lib/app-error'
import { type BlockRow, commands } from '@/lib/bindings'

const isBlank = (line: BlockRow) => line.todo_state === null && !line.content?.trim()

/** Those of `pageIds` that nothing is written on: one line begun and left, say. */
export async function blankPages(spaceId: string, pageIds: string[]): Promise<Set<string>> {
  if (pageIds.length === 0) return new Set()
  const first = unwrap(await commands.firstChildForBlocks(pageIds))
  const blank = await Promise.all(
    pageIds.map(async (id) => {
      const line = first[id]
      if (line === undefined) return id
      if (!isBlank(line)) return null
      const { blocks } = unwrap(
        await commands.loadPageSubtree(id, { kind: 'active', space_id: spaceId }),
      )
      return blocks.every(isBlank) ? id : null
    }),
  )
  return new Set(blank.filter((id) => id !== null))
}
