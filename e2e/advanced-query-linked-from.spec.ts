/**
 * Advanced query "Linked from" a page (#7343): a link is stored against the
 * block that holds it, so the facet must match what any block on the picked
 * page links to, not only its title row. On the real backend (the spec is in
 * `REAL_BACKEND_SPECS`), where the `block_links` rows are the materializer's.
 */
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { activePopover, expect, navigateToView, settleBackend, test, waitForBoot } from './helpers'

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

/** A page `source` whose body block links to the page `target`. */
async function seedBodyLink(page: Page, source: string, target: string): Promise<void> {
  await page.evaluate(
    async (seed) => {
      const internals = (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] as {
        invoke: (cmd: string, args: unknown) => Promise<unknown>
      }
      const createPage = async (content: string): Promise<string> =>
        (await internals.invoke('create_page_in_space', {
          parentId: null,
          content,
          spaceId: seed.spaceId,
        })) as string
      const targetId = await createPage(seed.target)
      const sourceId = await createPage(seed.source)
      await internals.invoke('create_blocks_batch', {
        specs: [
          {
            blockType: 'content',
            content: `see [[${targetId}]]`,
            parentId: sourceId,
            position: null,
          },
        ],
      })
    },
    { spaceId: SEED_IDS.SPACE_PERSONAL, source, target },
  )
  await settleBackend(page)
}

test('Linked from a page matches what a block on that page links to @search @pages', async ({
  page,
}) => {
  await seedBodyLink(page, 'Facet link source', 'Zephyrine omega')
  await navigateToView(page, 'Advanced query')

  const root = page.getByRole('group', { name: 'Filter', exact: true })
  await root.getByRole('button', { name: 'Add filter', exact: true }).click()
  const pop = activePopover(page)
  await pop.getByRole('button', { name: /^Linked from/ }).click()
  await pop.getByRole('textbox', { name: 'Search pages' }).fill('Facet link source')
  await pop.getByRole('button', { name: 'Facet link source', exact: true }).click()
  await expect(root.getByRole('group', { name: /^linked from / })).toBeVisible()

  const rows = page.getByRole('listbox', { name: 'Query results' }).getByRole('option')
  await expect(rows).toHaveText([/Zephyrine omega/])
})
