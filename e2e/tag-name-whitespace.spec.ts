// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeDialog,
  activePopover,
  expect,
  ipc,
  navigateToView,
  openPage,
  pickTagAction,
  tagField,
  test,
  waitForBoot,
} from './helpers'

/**
 * A new tag name holds no whitespace, which Obsidian's `#tag` cannot
 * spell. The Tags view's Create row and a picker's offer the dashed name
 * instead, and create it. The rename dialog refuses one and says to use `-`,
 * and nothing is written: re-read from the backend after navigating away and
 * back.
 */

const MESSAGE = "A tag name can't contain spaces. Use - instead, as in deep-work."

async function tagNames(page: Page): Promise<string[]> {
  const rows = await ipc<Array<{ name: string }>>(page, 'list_all_tags_in_space', {
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
  })
  return rows.map((row) => row.name).toSorted()
}

async function reopenTags(page: Page): Promise<void> {
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Tags')
}

test.describe('A tag name holds no whitespace (#6278 I4) @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Tags')
  })

  test('`deep work` in the field creates `deep-work`', async ({ page }) => {
    await tagField(page).fill('deep work')
    await page.getByRole('button', { name: 'Create "#deep-work"', exact: true }).click()

    await expect(page.getByTestId('tag-item-deep-work')).toBeVisible()
    await reopenTags(page)
    await expect(page.getByTestId('tag-item-deep-work')).toBeVisible()
    expect(await tagNames(page)).toEqual(['deep-work', 'idea', 'personal', 'work'])
  })

  test('renaming to `deep work` says to use a dash and keeps the name', async ({ page }) => {
    await pickTagAction(page, 'idea', 'Rename tag')
    const dialog = activeDialog(page)
    await dialog.getByLabel('New tag name').fill('deep work')
    await expect(dialog.getByRole('alert')).toHaveText(MESSAGE)
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()

    await page.keyboard.press('Escape')
    await reopenTags(page)
    await expect(page.getByTestId('tag-item-idea')).toBeVisible()
    expect(await tagNames(page)).toEqual(['idea', 'personal', 'work'])
  })

  test('a tag found by its old name stays listed under the new one, and no alert is raised', async ({
    page,
  }) => {
    await tagField(page).fill('idea')
    await pickTagAction(page, 'idea', 'Rename tag')
    // The dialog fades out with the new name in it, which the list holds by then.
    await page.evaluate(() => {
      new MutationObserver(() => {
        const alert = document.querySelector('[role="dialog"] [role="alert"]')?.textContent
        if (alert) document.body.dataset['raised'] = alert
      }).observe(document.body, { childList: true, subtree: true, characterData: true })
    })
    const dialog = activeDialog(page)
    await dialog.getByLabel('New tag name').fill('insight')
    await dialog.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByTestId('tag-item-insight')).toBeVisible()
    await expect(tagField(page)).toHaveValue('insight')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator('body')).not.toHaveAttribute('data-raised')
  })
})

test.describe('A picker names the tag it creates (#6278 I4) @pages', () => {
  test('the page header offers `deep-work` for `deep work`, creating and applying it', async ({
    page,
  }) => {
    await waitForBoot(page)
    await openPage(page, 'Getting Started')
    await page.getByRole('button', { name: 'Page actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Add tag', exact: true }).click()
    await activePopover(page).getByLabel('Search tags').fill('deep work')
    await activePopover(page).getByRole('button', { name: 'Create "deep-work"' }).click()

    await expect(
      page.getByRole('button', { name: 'Remove tag deep-work', exact: true }),
    ).toBeVisible()
    await navigateToView(page, 'Tags')
    await expect(page.getByTestId('tag-item-deep-work')).toBeVisible()
    expect(await tagNames(page)).toEqual(['deep-work', 'idea', 'personal', 'work'])
  })
})
