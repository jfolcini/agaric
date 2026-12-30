import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activeMenu,
  activePopover,
  activeSheet,
  expect,
  openPage,
  test,
  waitForBoot,
} from './helpers'

// The sheet stands halfway and then jumps into place, so its button passes
// Playwright's stability check mid-slide, as it can on a loaded runner (#7271).
const JUMPING_SLIDE = `[data-slot="sheet-content"][data-state="open"] {
  animation-duration: 3s !important;
  animation-timing-function: linear(0.5 0% 99%, 1) !important;
}`

test('a press in a sheet that is sliding in waits for it to arrive @editor', async ({ page }) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await page.addStyleTag({ content: JUMPING_SLIDE })
  await page
    .locator(`[data-testid="sortable-block"][data-block-id="${SEED_IDS.BLOCK_GS_1}"]`)
    .click({ button: 'right' })
  await activeMenu(page)
    .getByRole('menuitem', { name: /^Properties/ })
    .click()

  // A click by hand, released once the slide is over.
  const sheet = activeSheet(page)
  await sheet.getByRole('button', { name: 'Add property', exact: true }).hover()
  await page.mouse.down()
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((slide) => slide.finished)))
  await page.mouse.up()

  await expect(
    activePopover(page).getByRole('textbox', { name: 'Find or create a property' }),
  ).toBeVisible()
})
