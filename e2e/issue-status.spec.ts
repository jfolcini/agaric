/**
 * E2E — the state of a GitHub or GitLab issue or pull request beside its link,
 * once Settings › GitHub & GitLab names the link's host: in a static block, the
 * hover preview, the block being edited and page mode, and gone on Disconnect.
 *
 * The mock answers the statuses in `SEED_ISSUE_STATUSES`
 * (`src/lib/tauri-mock/seed.ts`) for configured hosts only. The real backend
 * asks GitHub or GitLab over the network, which no e2e lane reaches, so the
 * spec is not on the bridge.
 */

import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  expect,
  focusBlockById,
  navigateToView,
  openPage,
  openSettingsTab,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

const PAGE = 'Getting Started'
const PAGE_ID = SEED_IDS.PAGE_GETTING_STARTED
const TAB = 'GitHub & GitLab'
const GITHUB_PR = 'https://github.com/agaric-demo/notes/pull/3'
const GITLAB_MR = 'https://gitlab.com/agaric-demo/notes/-/merge_requests/4'

/** A static block's link to `href`. */
const staticLink = (page: Page, href: string) =>
  page.locator(`[data-testid="external-link"][data-href="${href}"]`)

async function openIntegrations(page: Page) {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, TAB)
  return page.getByTestId('settings-panel-integrations')
}

async function connectGitHub(page: Page): Promise<void> {
  const panel = await openIntegrations(page)
  await panel.getByLabel('Access token', { exact: true }).fill('ghp_e2e')
  await panel.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(panel.getByText('Connected as @mock-user', { exact: true })).toBeVisible()
}

/**
 * A block linking the PR and one linking the MR, on Getting Started; returns the first's id.
 * Text after each link keeps the caret `focusBlockById` leaves at the end off the link, where
 * the revealed `](url)` would sit beside it.
 */
async function seedLinks(page: Page): Promise<string> {
  const [prBlock] = await seedSearchBlocks(page, [
    { content: `Shipped in [the week view PR](${GITHUB_PR}) today`, parentId: PAGE_ID },
    { content: `Waiting on [the Bluetooth MR](${GITLAB_MR}) still`, parentId: PAGE_ID },
  ])
  if (prBlock === undefined) throw new Error('the seeded block has no id')
  return prBlock
}

test.describe('Issue and pull-request state beside external links @editor @settings', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a GitHub link shows its state once GitHub is connected, while edited and in page mode, until Disconnect', async ({
    page,
  }) => {
    const prBlock = await seedLinks(page)
    const pr = staticLink(page, GITHUB_PR)
    const mr = staticLink(page, GITLAB_MR)

    await openPage(page, PAGE)
    await expect(pr).toHaveAccessibleName('the week view PR (opens in new tab)')
    await expect(pr.locator('[data-issue-state]')).toHaveCount(0)

    await connectGitHub(page)
    await openPage(page, PAGE)
    await expect(pr.locator('[data-issue-state]')).toHaveAttribute('data-issue-state', 'pr_merged')
    await expect(pr).toHaveAccessibleName(
      'the week view PR, Merged pull request (opens in new tab)',
    )
    // gitlab.com is not configured: its link asks nothing, though GitHub's answered.
    await expect(mr).toHaveAccessibleName('the Bluetooth MR (opens in new tab)')
    await expect(mr.locator('[data-issue-state]')).toHaveCount(0)

    await pr.hover()
    await expect(page.getByTestId('link-preview-issue-state')).toHaveText('Merged pull request')
    await page.mouse.move(0, 0)

    const editor = await focusBlockById(page, prBlock)
    await expect(
      editor.locator(`a[href="${GITHUB_PR}"] [data-issue-state="pr_merged"]`),
    ).toBeVisible()

    const modes = page.getByRole('radiogroup', { name: 'Editing mode' })
    await modes.getByRole('radio', { name: 'Page' }).click()
    await expect(
      page.locator(
        `[data-testid="page-mode-editor"] a[href="${GITHUB_PR}"] [data-issue-state="pr_merged"]`,
      ),
    ).toBeVisible()
    await modes.getByRole('radio', { name: 'Blocks' }).click()

    const panel = await openIntegrations(page)
    await panel.getByRole('button', { name: 'Disconnect', exact: true }).click()
    await page
      .getByRole('alertdialog', { name: 'Disconnect GitHub?' })
      .getByRole('button', { name: 'Disconnect', exact: true })
      .click()
    await expect(panel.getByLabel('Access token', { exact: true })).toBeVisible()
    await openPage(page, PAGE)
    await expect(pr).toHaveAccessibleName('the week view PR (opens in new tab)')
    await expect(pr.locator('[data-issue-state]')).toHaveCount(0)
  })

  test('a GitLab merge request shows its state once gitlab.com is added, without a token', async ({
    page,
  }) => {
    await seedLinks(page)
    const mr = staticLink(page, GITLAB_MR)

    await openPage(page, PAGE)
    await expect(mr).toHaveAccessibleName('the Bluetooth MR (opens in new tab)')
    await expect(mr.locator('[data-issue-state]')).toHaveCount(0)

    const panel = await openIntegrations(page)
    await panel.getByRole('button', { name: 'Add server', exact: true }).click()
    await expect(panel.getByRole('listitem').filter({ hasText: 'gitlab.com' })).toContainText(
      'Public projects only, no token',
    )
    await openPage(page, PAGE)
    await expect(mr.locator('[data-issue-state]')).toHaveAttribute('data-issue-state', 'pr_draft')
    await expect(mr).toHaveAccessibleName('the Bluetooth MR, Draft pull request (opens in new tab)')
  })
})
