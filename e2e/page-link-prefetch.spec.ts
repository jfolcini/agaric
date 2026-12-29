// @real-backend
/**
 * A page link hovered in a task row warms its page's blocks for a few seconds
 * (`prefetch-page-subtree.ts`). A task ticked in the meantime is a property
 * write, which the backend's change feed names in the `properties` domain
 * only, so the warmed copy must expire on it as it does on a structure change.
 * The mock's feed names every domain, so only the real backend can show this.
 */

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { stateMenu } from './domain'
import {
  expect,
  getInvokeCalls,
  installIpcRecorder,
  navigateToView,
  seedSearchBlocks,
  test,
  waitForBoot,
} from './helpers'

const PROJECTS = SEED_IDS.PAGE_PROJECTS
const TASK = 'Water the ferns'

test.beforeEach(async ({ page }) => {
  await waitForBoot(page)
})

test('a page link hovered before its task changes state opens the page with the new state @journal @pages @editor', async ({
  page,
}) => {
  const [id] = await seedSearchBlocks(page, [{ content: TASK, todo: 'TODO', due: 0 }])
  // Leave and re-enter the journal so the Due panel fetches the seeded task.
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  const row = page.getByTestId('due-panel-item').filter({ hasText: TASK })
  await expect(row.getByTestId('task-checkbox-todo')).toHaveCount(1)

  await installIpcRecorder(page)
  const link = row.getByRole('link', { name: 'Projects' })
  await link.hover()
  await expect
    .poll(async () =>
      (await getInvokeCalls(page, 'load_page_subtree')).filter(
        (args) => args['rootBlockId'] === PROJECTS,
      ),
    )
    .toHaveLength(1)

  await row.getByTestId('task-marker').click({ button: 'right' })
  await stateMenu(page).getByRole('button', { name: 'DOING' }).click()
  await expect(row.getByTestId('task-checkbox-doing')).toHaveCount(1)
  await link.click()

  await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveText('Projects')
  const block = page.locator(`[data-testid="sortable-block"][data-block-id="${id}"]`)
  await expect(block).toHaveCount(1)
  await expect(block.getByTestId('task-checkbox-doing')).toHaveCount(1)
})
