// @real-backend
/**
 * E2E: a query block filters by another block, as by the page a block is on:
 * typed as text and kept, and made and reopened in the query builder.
 */
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  ipc,
  openPage,
  reopenPage,
  seedSearchBlocks,
  settleBackend,
  test,
  waitForBoot,
  writeQueryBlock,
} from './helpers'

const PAGE = 'Getting Started'

/** Two client pages by name, one in Spain, each with one open task and one done. */
async function seed(page: Page): Promise<{ Acme: string; Globex: string }> {
  const clients = { Acme: '', Globex: '' }
  const spaceId = SEED_IDS.SPACE_PERSONAL
  await ipc(page, 'create_property_def', {
    spaceId,
    key: 'country',
    valueType: 'text',
    options: null,
  })
  for (const [name, country] of [
    ['Acme', 'Spain'],
    ['Globex', 'France'],
  ] as const) {
    const blockId = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: name,
      spaceId,
    })
    clients[name] = blockId
    await ipc(page, 'set_property', { blockId, key: 'country', value: { value_text: country } })
    await seedSearchBlocks(page, [
      { content: `call ${name}`, todo: 'TODO', parentId: blockId },
      { content: `bill ${name}`, todo: 'DONE', parentId: blockId },
    ])
  }
  await settleBackend(page)
  return clients
}

test.describe('Query filters on another block @search @editor', () => {
  test('on a page that: typed, kept, and changed in the builder', async ({ page }) => {
    await waitForBoot(page)
    await seed(page)
    await openPage(page, PAGE)

    const text = 'state:TODO on-page:(prop:country=Spain)'
    const result = await writeQueryBlock(page, text)
    const items = result.getByTestId('query-result-item')
    await expect(items).toHaveText([/call Acme/])
    await reopenPage(page, PAGE)
    await expect(items).toHaveText([/call Acme/])

    await result.getByRole('button', { name: 'Edit query' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByTestId('expression-preview')).toContainText(text)
    await dialog.getByRole('button', { name: 'Remove condition' }).first().click()
    await dialog.getByRole('button', { name: 'Update query' }).click()
    await expect(items).toHaveCount(3)
    await reopenPage(page, PAGE)
    await expect(items).toHaveCount(3)
  })
  test('on a page it links to, and on the page a property holds', async ({ page }) => {
    await waitForBoot(page)
    const { Acme } = await seed(page)
    await ipc(page, 'create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'client',
      valueType: 'ref',
      options: null,
    })
    const [, held] = await seedSearchBlocks(page, [
      { content: `visit [[${Acme}]]` },
      { content: 'invoice seven' },
    ])
    await ipc(page, 'set_property', {
      blockId: held,
      key: 'client',
      value: { value_ref: Acme },
    })
    await settleBackend(page)
    await openPage(page, PAGE)

    const links = await writeQueryBlock(page, 'links-to:(prop:country=Spain)')
    await expect(links.getByTestId('query-result-item')).toHaveText([/visit/])
    const property = await writeQueryBlock(page, 'prop:client:(prop:country=Spain)')
    const items = property.getByTestId('query-result-item')
    await expect(items).toHaveText([/invoice seven/])
    await reopenPage(page, PAGE)
    await expect(items).toHaveText([/invoice seven/])
  })
  test('a client with nothing left to do: no open task below it', async ({ page }) => {
    await waitForBoot(page)
    const { Acme } = await seed(page)
    const [parent = ''] = await seedSearchBlocks(page, [{ content: 'plan', parentId: Acme }])
    await seedSearchBlocks(page, [{ content: 'deep task', todo: 'DOING', parentId: parent }])
    await settleBackend(page)
    await openPage(page, PAGE)

    const busy = await writeQueryBlock(page, 'prop:country= below:(state:DOING)')
    await expect(busy.getByTestId('query-result-item')).toHaveText([/Acme/])
    const free = await writeQueryBlock(page, 'prop:country= NOT below:(state:DOING)')
    const items = free.getByTestId('query-result-item')
    await expect(items).toHaveText([/Globex/])
    await reopenPage(page, PAGE)
    await expect(items).toHaveText([/Globex/])
  })
  test('one text on two pages lists what links to each: this-page', async ({ page }) => {
    await waitForBoot(page)
    const { Acme, Globex } = await seed(page)
    await seedSearchBlocks(page, [
      { content: `visit [[${Acme}]]` },
      { content: `phone [[${Globex}]]` },
    ])
    for (const [title, found] of [
      ['Acme', /visit/],
      ['Globex', /phone/],
    ] as const) {
      await openPage(page, title)
      const result = await writeQueryBlock(page, 'links-to:this-page')
      const items = result.getByTestId('query-result-item')
      await expect(items).toHaveText([found])
      await reopenPage(page, title)
      await expect(items).toHaveText([found])
    }
  })
})
