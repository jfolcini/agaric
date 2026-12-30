/**
 * A slash command and a split on leave start from the text the editor took the block with, so a
 * peer's edit of the block since stays, as one made while typing does (#6533). The backend is the
 * tauri mock, whose rebase is pinned to the real one; the peer's word sits between what each write
 * changes at the block's two ends.
 */

import { type InvokeArgs, invoke } from '@tauri-apps/api/core'
import type { TFunction } from 'i18next'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { answerInvokeFromMock, holdInvoke, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { applyContentEdit } from '@/components/block-tree/use-block-slash-commands/helpers'
import type { SlashCommandContext } from '@/components/block-tree/use-block-slash-commands/types'
import { parse } from '@/editor/markdown-serializer'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { createPageBlockStore } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)
const PAGE = SEED_IDS.PAGE_GETTING_STARTED
const BLOCK = SEED_IDS.BLOCK_GS_1
const TEXT = 'Buy milk'
const PEER = 'Buy oat milk'

let page: ReturnType<typeof createPageBlockStore>

const write = (toText: string) => dispatch('edit_block', { blockId: BLOCK, toText })
const stored = () => (dispatch('get_block', { blockId: BLOCK }) as { content: string }).content
const shown = () => page.getState().blocksById.get(BLOCK)?.content
/** The page's rows as the backend holds them, from `BLOCK` on. */
async function storedRows(): Promise<Array<string | null>> {
  const fresh = createPageBlockStore(PAGE)
  await fresh.getState().load()
  const { blocks } = fresh.getState()
  return blocks.slice(blocks.findIndex((b) => b.id === BLOCK)).map((b) => b.content)
}

beforeEach(async () => {
  vi.clearAllMocks()
  await answerInvokeFromMock(mockedInvoke)
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  write(TEXT)
  page = createPageBlockStore(PAGE)
  await page.getState().load()
})

/** Refuse `command` where `when` holds of its arguments. */
function refuse(command: string, when: (args: InvokeArgs) => boolean = () => true): void {
  const answer = mockedInvoke.getMockImplementation() as typeof invoke
  mockedInvoke.mockImplementation(
    mockInvokeCommands(
      {
        [command]: (args: InvokeArgs) =>
          when(args) ? Promise.reject(new Error('refused')) : answer(command, args),
      },
      { fallback: (cmd, args) => answer(cmd, args as InvokeArgs) },
    ),
  )
}

describe('applyContentEdit', () => {
  /** The roving editor on `active`, which it took holding `TEXT`, showing `typed`. */
  function editorOn(active: string | null, typed: string) {
    const rovingEditor = {
      editor: {
        getJSON: () => parse(rovingEditor.live),
        state: { doc: { descendants: () => {} }, selection: { anchor: 0, head: 0 } },
      },
      activeBlockId: active,
      storedMarkdown: active === BLOCK ? TEXT : 'other',
      live: typed,
      mount: (_: string, markdown: string) => {
        rovingEditor.activeBlockId = BLOCK
        rovingEditor.live = markdown
        rovingEditor.storedMarkdown = markdown
      },
    }
    return rovingEditor
  }

  const run = (rovingEditor: ReturnType<typeof editorOn>, markdown: string) =>
    applyContentEdit(
      {
        blockId: BLOCK,
        rootParentId: PAGE,
        pageStore: page,
        rovingEditor,
        t: ((key: string) => key) as unknown as TFunction,
      } as unknown as SlashCommandContext,
      markdown,
      'failed',
    )

  it('keeps the peer’s edit and the typing not saved yet', async () => {
    write(PEER)

    expect(await run(editorOn(BLOCK, `${TEXT} today`), `# ${TEXT} today`)).toBe(true)

    expect(stored()).toBe('# Buy oat milk today')
    expect(shown()).toBe('# Buy oat milk today')
  })

  it('starts from what the editor took, not from a peer’s text the store took since', async () => {
    write(PEER)
    await page.getState().load()
    expect(shown()).toBe(PEER)

    await run(editorOn(BLOCK, TEXT), `# ${TEXT}`)

    expect(stored()).toBe('# Buy oat milk')
  })

  it('writes the command once when there is no typing to save', async () => {
    const { sent } = holdInvoke(mockedInvoke, () => false)

    await run(editorOn(BLOCK, TEXT), `# ${TEXT}`)

    expect(sent).toEqual(['edit_block'])
  })

  it('a refused command keeps the peer’s edit and the typing', async () => {
    write(PEER)
    refuse('edit_block', (args) => (args as { toText: string }).toText.startsWith('# '))

    expect(await run(editorOn(BLOCK, `${TEXT} today`), `# ${TEXT} today`)).toBe(false)
    await page.getState().whenEditsSettle(BLOCK)

    expect(stored()).toBe('Buy oat milk today')
    expect(shown()).toBe('Buy oat milk today')
  })

  it('shows the command’s text while the write is on its way', async () => {
    const { held } = holdInvoke(mockedInvoke, (command) => command === 'edit_block')
    const editor = editorOn(BLOCK, TEXT)

    const running = run(editor, `# ${TEXT}`)
    await vi.waitFor(() => expect(held).toHaveLength(1))
    expect(editor.live).toBe(`# ${TEXT}`)
    held[0]?.()
    await running
  })

  it('a refused command with nothing typed puts the text back and writes no more', async () => {
    refuse('edit_block')
    const { sent } = holdInvoke(mockedInvoke, () => false)
    const editor = editorOn(BLOCK, TEXT)

    expect(await run(editor, `# ${TEXT}`)).toBe(false)

    expect([editor.live, shown()]).toEqual([TEXT, TEXT])
    expect(sent).toEqual(['edit_block'])
  })

  it('takes what it shows as the start when the editor is on another block', async () => {
    const { sent } = holdInvoke(mockedInvoke, () => false)

    await run(editorOn(null, TEXT), `# ${TEXT}`)

    expect(sent).toEqual(['edit_block'])
    expect(stored()).toBe(`# ${TEXT}`)
  })
})

describe('splitBlock', () => {
  it('keeps the peer’s edit of the first part', async () => {
    write(PEER)

    expect(await page.getState().splitBlock(BLOCK, `${TEXT} now\n\nmore`, { baseText: TEXT })).toBe(
      true,
    )

    expect((await storedRows()).slice(0, 2)).toEqual(['Buy oat milk now', 'more'])
  })

  it('keeps it when the text turns out to be one block', async () => {
    write(PEER)

    await page.getState().splitBlock(BLOCK, `${TEXT} now\n`, { baseText: TEXT })

    expect(stored()).toBe('Buy oat milk now')
  })

  it('starts from a save that answers while the parts are created', async () => {
    const { held } = holdInvoke(mockedInvoke, (command) => command === 'edit_block')
    void page.getState().edit(BLOCK, `${TEXT}!`, { baseText: TEXT })
    write(PEER)
    const split = page.getState().splitBlock(BLOCK, `${TEXT}!\n\nmore`, { baseText: TEXT })
    held[0]?.()
    await vi.waitFor(() => expect(held).toHaveLength(2))
    held[1]?.()

    expect(await split).toBe(true)
    expect((await storedRows()).slice(0, 2)).toEqual(['Buy oat milk!', 'more'])
  })

  it('keeps it when a part cannot be created and the block stays whole', async () => {
    write(PEER)
    refuse('create_block')

    expect(await page.getState().splitBlock(BLOCK, `${TEXT}\n\nmore`, { baseText: TEXT })).toBe(
      false,
    )

    expect(stored()).toBe('Buy oat milk\n\nmore')
  })
})
