/**
 * E2E: the conditions the query builder makes, typed. The search box and a
 * query block find the same blocks for one text, the block holds it after
 * leaving the page, and the builder saves what it reopens as that text. Every
 * seeded block carries one rare word, so each text is checked against an
 * exact set.
 */
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  expectSearchListed,
  focusBlock,
  ipc,
  openPage,
  openSearchView,
  pickFilterRow,
  reopenPage,
  saveBlock,
  seedSearchBlocks,
  settleBackend,
  test,
  waitForBoot,
} from './helpers'

const WORD = 'zephyrine'
const AUTHOR = 'Ursula K. Le Guin'
const PAGE = 'Getting Started'

/** Books, by the rare word and their name: `dispossessed`, `lathe`, `solaris`, `essay`. */
async function seed(page: Page): Promise<Record<string, string>> {
  const spaceId = SEED_IDS.SPACE_PERSONAL
  const author = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: AUTHOR,
    spaceId,
  })
  for (const [key, valueType] of [
    ['stars', 'number'],
    ['finished', 'date'],
    ['author', 'ref'],
    ['owned', 'boolean'],
  ]) {
    await ipc(page, 'create_property_def', { spaceId, key, valueType, options: null })
  }
  const books: Array<[name: string, props: Record<string, object>, todo?: string]> = [
    [
      'dispossessed',
      {
        stars: { value_num: 5 },
        finished: { value_date: '2026-03-01' },
        author: { value_ref: author },
        owned: { value_bool: true },
      },
      'DONE',
    ],
    [
      'lathe',
      {
        stars: { value_num: 4 },
        finished: { value_date: '2026-08-01' },
        author: { value_ref: author },
        owned: { value_bool: false },
      },
      'TODO',
    ],
    ['solaris', { stars: { value_num: 3 } }, 'TODO'],
    [`essay on [[${author}]]`, {}],
  ]
  const ids = await seedSearchBlocks(
    page,
    books.map(([name, , todo]) => ({ content: `${WORD} ${name}`, ...(todo && { todo }) })),
  )
  for (const [i, [, props]] of books.entries()) {
    for (const [key, value] of Object.entries(props)) {
      await ipc(page, 'set_property', { blockId: ids[i], key, value })
    }
  }
  await settleBackend(page)
  return Object.fromEntries(books.map(([name], i) => [name.split(' ')[0] as string, ids[i] ?? '']))
}

/** Make the first block of the open page the query `text`; returns its result widget. */
async function writeQuery(page: Page, text: string): Promise<Locator> {
  await focusBlock(page)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type(`{{query ${text}}}`, { delay: 10 })
  await saveBlock(page)
  return page.getByTestId('sortable-block').first().getByTestId('query-result')
}

test.describe('Typed query conditions @search @editor @properties', () => {
  test('the search box finds what each condition says', async ({ page }) => {
    await openSearchView(page)
    const ids = await seed(page)
    const finds = async (text: string, ...names: string[]) =>
      expectSearchListed(
        page,
        `${WORD} ${text}`,
        names.map((name) => ids[name] ?? name),
      )

    await finds('prop:stars>=4', 'dispossessed', 'lathe')
    await finds('prop:finished=2026-01-01..2026-06-30', 'dispossessed')
    await finds(`prop:author=[[${AUTHOR}]]`, 'dispossessed', 'lathe')
    await finds('prop:owned=true', 'dispossessed')
    await finds(`links-to:[[${AUTHOR}]]`, 'essay')
    await finds('NOT state:TODO', 'dispossessed', 'essay')
    await finds('NOT (prop:stars<4 OR state:DONE)', 'lathe', 'essay')
    // A page the space does not have is linked from nowhere.
    await finds('links-to:[[No such page]]')
  })

  test('a query block runs the conditions, holds them, and the builder saves them as text', async ({
    page,
  }) => {
    await waitForBoot(page)
    await seed(page)
    await openPage(page, PAGE)

    const wrong = await writeQuery(page, 'prop:stars>=many')
    await expect(wrong.getByRole('alert')).toContainText('prop:stars>=many')
    const unknown = await writeQuery(page, 'prop:author=[[No such page]]')
    await expect(unknown.getByRole('alert')).toContainText('No such page')

    const text = `prop:author=[[${AUTHOR}]] NOT state:TODO`
    const result = await writeQuery(page, text)
    const items = result.getByTestId('query-result-item')
    await expect(items).toHaveText([/dispossessed/])
    await expect(result).toContainText('NOT')

    await reopenPage(page, PAGE)
    await expect(items).toHaveText([/dispossessed/])

    await result.getByRole('button', { name: 'Edit query' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByTestId('advanced-filter-count')).toHaveText('2 filters')
    const root = dialog.getByRole('group', { name: 'Filter', exact: true })
    const links = await pickFilterRow(page, 'Block type', root)
    await links.getByRole('checkbox', { name: 'Page', exact: true }).click()
    await links.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog.getByTestId('expression-preview')).toContainText(
      'NOT state:TODO block-type:page',
    )
    await dialog.getByRole('button', { name: 'Update query' }).click()
    await expect(items).toHaveCount(0)
    await reopenPage(page, PAGE)
    await expect(result).toContainText('block-type:page')
    await expect(items).toHaveCount(0)
  })
})
