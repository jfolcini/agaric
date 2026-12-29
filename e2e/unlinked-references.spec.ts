// @real-backend
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, ipc, openPage, settleBackend, test, waitForBoot } from './helpers'

/**
 * E2E — Unlinked References "Link it" flow.
 *
 * `e2e/menus-popovers.spec.ts` and `e2e/inner-links.spec.ts` only ever touch
 * `getByTestId('linked-references')` as a popover host / layout anchor.
 * `UnlinkedReferences.tsx` — the panel that surfaces plain-text mentions of
 * a page's title and lets the user promote one into a real `[[link]]` — had
 * zero e2e coverage before this spec.
 *
 * No seed page mentions another page's title as plain (unlinked) text
 * (checked `src/lib/tauri-mock/seed.ts` — `src/lib/tauri-mock/seed.ts:567-575` explicitly
 * warns "Quick Notes is a SHARED fixture" other specs depend on, so it is
 * not edited here). Per the established e2e convention (`addBlock` in
 * `e2e/error-scenarios.spec.ts`, `focusBlock`/`saveBlock` in
 * `e2e/helpers.ts`), the mention is created at runtime through the real
 * editor — a genuine `create_block` IPC round trip — on the seeded
 * "Meetings" page, which mentions no other page title by default.
 *
 * Attribute-only production hook added for this spec:
 * `src/components/backlinks/UnlinkedReferences.tsx` gained
 * `data-testid="unlinked-references"` on its root `<section>`, matching the
 * sibling `src/components/backlinks/LinkedReferences.tsx:304` convention (`linked-references`) —
 * the unlinked panel previously had no stable root selector at all.
 *
 * This file asserts the source block's rendered content becoming a real link
 * chip after "Link it" (the text rewrite happened) and the occurrence leaving
 * Unlinked (the panel's optimistic removal). That the Linked References panel
 * then shows the new link, from the backend's change feed, is asserted on the
 * bridge by `link-it-linked-refs.spec.ts`. A row's text opens its block on
 * its page.
 */

async function addBlock(page: import('@playwright/test').Page, text: string) {
  await page.getByRole('button', { name: /add block/i }).click()
  const editor = page.getByRole('textbox', { name: 'Block editor' })
  await expect(editor).toBeVisible({ timeout: 5000 })
  await editor.pressSequentially(text, { delay: 30 })
  await editor.press('Enter')
  await expect(page.getByText(text)).toBeVisible()
}

test.describe('Unlinked references — link this occurrence @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a plain-text page-title mention appears under Unlinked References', async ({ page }) => {
    await openPage(page, 'Meetings')
    await addBlock(page, 'Getting Started has more onboarding tips for new teammates.')

    await openPage(page, 'Getting Started')
    const unlinked = page.getByTestId('unlinked-references')
    await expect(unlinked).toBeVisible()

    // Collapsed by default (UnlinkedReferences.tsx:70) — expand via the
    // header (class-scoped: the header's own accessible name is dynamic
    // count text, so a stable class selector avoids re-deriving it).
    await unlinked.locator('.unlinked-references-header').click()

    const row = unlinked
      .locator('.unlinked-reference-item')
      .filter({ hasText: 'Getting Started has more onboarding tips' })
    await expect(row).toBeVisible()
    await expect(row.locator('.link-it-button')).toBeVisible()
  })

  test('clicking "Link it" converts the mention to a real link and removes it from Unlinked', async ({
    page,
  }) => {
    await openPage(page, 'Meetings')
    await addBlock(page, 'Getting Started has more onboarding tips for new teammates.')

    await openPage(page, 'Getting Started')
    const unlinked = page.getByTestId('unlinked-references')
    await expect(unlinked).toBeVisible()
    await unlinked.locator('.unlinked-references-header').click()

    const row = unlinked
      .locator('.unlinked-reference-item')
      .filter({ hasText: 'Getting Started has more onboarding tips' })
    await expect(row).toBeVisible()

    await row.locator('.link-it-button').click()

    // Optimistic removal (UnlinkedReferences.tsx:232-256) — the row leaves
    // the list without a refetch/reload.
    await expect(row).toHaveCount(0)

    // Verify the underlying content actually changed: navigate to the
    // source page ("Meetings") and confirm the mention now renders as a
    // resolved link chip, exactly like the seeded [[ULID]] chips asserted
    // in e2e/inner-links.spec.ts:36. "Meetings" is now a RECENT page (we're
    // on "Getting Started"), so `openPage`'s `getByText(title, {exact})`
    // would strict-mode-collide between the QuickAccessBar recents chip and
    // the Pages-browser row (QuickAccessBar.tsx:60 excludes only the
    // CURRENTLY active page from recents, and "Meetings" isn't it anymore)
    // — go via the recents chip directly instead of reopening the browser.
    await page
      .getByTestId('quick-access-bar')
      .getByRole('button', { name: 'Meetings', exact: true })
      .click()
    await expect(page.locator('[aria-label="Page title"]')).toBeVisible()
    await expect(
      page.locator('[data-testid="block-link-chip"]', { hasText: 'Getting Started' }),
    ).toBeVisible()
  })
})

/**
 * E2E — "Link it" keeps the words of the mention, in a table too.
 *
 * The rewrite is the frontend's and the row's text the backend's, so what is
 * asserted is the content the backend stores.
 */
test.describe('Unlinked references — the words linked are kept @pages', () => {
  for (const { where, before, after } of [
    {
      where: 'a sentence',
      before: 'Notes on getting started with the garden.',
      after: 'Notes on [[ID|getting started]] with the garden.',
    },
    {
      where: 'a table cell',
      before: '| Topic | Owner |\n| --- | --- |\n| getting started | Bo |',
      after: '| Topic | Owner |\n| --- | --- |\n| [[ID\\|getting started]] | Bo |',
    },
  ]) {
    test(`in ${where}`, async ({ page }) => {
      await waitForBoot(page)
      const { id } = await ipc<{ id: string }>(page, 'create_block', {
        blockType: 'content',
        content: before,
        parentId: SEED_IDS.PAGE_MEETINGS,
        index: null,
        scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
        blockId: null,
      })
      await settleBackend(page)

      await openPage(page, 'Getting Started')
      const unlinked = page.getByTestId('unlinked-references')
      await unlinked.locator('.unlinked-references-header').click()
      const row = unlinked
        .locator('.unlinked-reference-item')
        .filter({ hasText: 'getting started' })
      await row.locator('.link-it-button').click()
      await expect(row).toHaveCount(0)
      await expect
        .poll(
          async () => (await ipc<{ content: string }>(page, 'get_block', { blockId: id })).content,
        )
        .toBe(after.replace('ID', SEED_IDS.PAGE_GETTING_STARTED))

      await openPage(page, 'Meetings')
      const source = page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
      await expect(source.getByTestId('block-link-chip')).toHaveText('getting started')
      if (where === 'a table cell') {
        await expect(source.getByRole('cell')).toHaveText(['getting started', 'Bo'])
      }
    })
  }
})

/**
 * E2E — the page-scoped reset survives the React Compiler.
 *
 * `UnlinkedReferences` closes its panel when `pageId` changes. That reset
 * moved from `useEffect(…, [pageId])` to a guarded render-phase adjust, and
 * `docs/architecture/frontend.md` is explicit that a
 * `react(set-state-in-effect)` sweep cannot be validated by vitest: the unit
 * suite runs with the compiler off (`vite.config.ts` — `!process.env.VITEST`),
 * so only a compiled build exercises the memoised path this rewrite lives on.
 *
 * The panel stays mounted across navigation, so the reset is the only thing
 * closing it. Going away and BACK is what distinguishes the two candidate
 * implementations: comparing the previous pageId forgets on every change,
 * while storing the current one would remember, and returning to a page
 * would reopen the panel the user left open. The final expand keeps the
 * assertion honest — the rows are there to be shown, the panel is shut.
 */
test.describe('Unlinked references — page-scoped panel reset @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('the panel closes again after navigating away and back', async ({ page }) => {
    await openPage(page, 'Meetings')
    await addBlock(page, 'Getting Started has more onboarding tips for new teammates.')
    await openPage(page, 'Getting Started')

    const unlinked = page.getByTestId('unlinked-references')
    const row = unlinked
      .locator('.unlinked-reference-item')
      .filter({ hasText: 'Getting Started has more onboarding tips' })

    await expect(unlinked).toBeVisible()
    await unlinked.locator('.unlinked-references-header').click()
    await expect(row).toBeVisible()

    // Both pages are recents by now, so `openPage`'s `getByText(title,
    // {exact})` would strict-mode collide with the Pages-browser row — the
    // same reason the spec above goes through the chip.
    const recents = page.getByTestId('quick-access-bar')
    await recents.getByRole('button', { name: 'Meetings', exact: true }).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Meetings')
    await recents.getByRole('button', { name: 'Getting Started', exact: true }).click()
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')

    await expect(unlinked).toBeVisible()
    await expect(row).toHaveCount(0)

    await unlinked.locator('.unlinked-references-header').click()
    await expect(row).toBeVisible()
  })
})

test('a row opens its block on its page, the cursor in it @pages', async ({ page }) => {
  await waitForBoot(page)
  const mention = 'Getting Started is where new teammates begin.'
  const { id } = await ipc<{ id: string }>(page, 'create_block', {
    blockType: 'content',
    content: mention,
    parentId: SEED_IDS.PAGE_MEETINGS,
    index: null,
    scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
    blockId: null,
  })
  await settleBackend(page)
  await openPage(page, 'Getting Started')

  const unlinked = page.getByTestId('unlinked-references')
  await unlinked.locator('.unlinked-references-header').click()
  await unlinked.getByRole('button', { name: mention, exact: true }).click()

  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Meetings')
  await expect(
    page.locator(
      `[data-testid="sortable-block"][data-block-id="${id}"] [data-testid="block-editor"]`,
    ),
  ).toBeVisible()
})
