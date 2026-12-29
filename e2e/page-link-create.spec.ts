// @real-backend
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { blockRow } from './domain'
import {
  activeSuggestionList,
  blurEditors,
  expect,
  focusBlockById,
  ipc,
  openPage,
  reopenPage,
  test,
  waitForBoot,
} from './helpers'

/**
 * The `[[` picker's Create row: it creates the page and links it from the block. On
 * `REAL_BACKEND_SPECS`: creating the page and writing the link are two commands, and the page
 * list the new page must join is a backend view.
 */

const GS_1 = SEED_IDS.BLOCK_GS_1
const TITLE = 'Brand new topic'

test.describe('the [[ picker’s Create row @editor @pages', () => {
  test('creates the page and links it, both kept on return', async ({ page }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlockById(page, GS_1)
    await page.keyboard.press('End')
    await page.keyboard.type(' [[', { delay: 30 })
    const list = activeSuggestionList(page)
    await expect(list).toBeVisible()
    await page.keyboard.type(TITLE, { delay: 20 })
    await list.getByRole('option', { name: new RegExp(`^Create.*${TITLE}`) }).click()
    // The chip goes in once the backend has created the page.
    await expect(
      page.locator('[data-testid="block-editor"] [data-testid="block-link-chip"]', {
        hasText: TITLE,
      }),
    ).toBeVisible()
    await blurEditors(page)

    const link = blockRow(page, GS_1).getByTestId('block-link-chip').filter({ hasText: TITLE })
    await expect(link).toBeVisible()
    await expect
      .poll(async () => {
        const content =
          (await ipc<{ content: string | null }>(page, 'get_block', { blockId: GS_1 })).content ??
          ''
        const id = /\[\[([0-9A-Z]{26})\]\]$/.exec(content)?.[1]
        if (!id) return null
        return (await ipc<{ content: string | null }>(page, 'get_block', { blockId: id })).content
      })
      .toBe(TITLE)

    await reopenPage(page, 'Getting Started')
    await expect(link).toBeVisible()
    // The Pages list holds the new page.
    await reopenPage(page, TITLE)
    await expect(page.locator('[aria-label="Page title"]')).toHaveText(TITLE)
  })

  test('a name typed whole stays in a block left while its page is being created', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await focusBlockById(page, GS_1)
    // The create waits for `answer-create`; the title's lookup before it runs as usual.
    await page.evaluate(() => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> }
        }
      ).__TAURI_INTERNALS__
      const invoke = internals.invoke.bind(internals)
      internals.invoke = async (cmd, ...rest) => {
        if (cmd !== 'create_page_in_space') return invoke(cmd, ...rest)
        document.body.dataset['pageCreate'] = 'asked'
        await new Promise((done) =>
          document.addEventListener('answer-create', done, { once: true }),
        )
        const answer = await invoke(cmd, ...rest)
        document.body.dataset['pageCreate'] = 'answered'
        return answer
      }
    })
    await page.keyboard.press('End')
    await page.keyboard.type(` [[${TITLE}]]`, { delay: 20 })
    // A block left before the lookup answers creates no page.
    await expect(page.locator('body[data-page-create="asked"]')).toBeAttached()
    await blurEditors(page)

    await expect(blockRow(page, GS_1)).toContainText(`[[${TITLE}]]`)
    // The page is created all the same; the text stays as it was left.
    await page.evaluate(() => document.dispatchEvent(new Event('answer-create')))
    await expect(page.locator('body[data-page-create="answered"]')).toBeAttached()
    await reopenPage(page, 'Getting Started')
    await expect(blockRow(page, GS_1)).toContainText(`[[${TITLE}]]`)
    await expect(blockRow(page, GS_1).getByTestId('block-link-chip')).toHaveCount(0)
  })
})
