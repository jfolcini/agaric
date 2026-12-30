// @real-backend
import type { Page } from '@playwright/test'

import {
  emitMockEvent,
  expect,
  navigateToView,
  TASK_STATE_NAME,
  test,
  waitForBoot,
} from './helpers'

/**
 * Quick capture reads its text as a paste does: a list becomes a block each, a
 * checkbox a task, `#tag` and `[[Page]]` the tag and the page. Today is read again
 * from the backend, after another view.
 */

async function captureAndReopenToday(page: Page, text: string): Promise<void> {
  await emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text })
  const dialog = page.getByTestId('quick-capture-dialog')
  await expect(dialog.getByRole('textbox', { name: 'Quick capture content' })).toHaveValue(text)
  await page.keyboard.press('Control+Enter')
  await expect(dialog).toHaveCount(0)
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
}

test('three captured checkboxes are three tasks, and one line is one block @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await captureAndReopenToday(page, '- [ ] Buy milk\n- [x] Buy eggs\n- [ ] Buy bread')
  const line = (text: string) => page.getByTestId('sortable-block').filter({ hasText: text })
  for (const [text, state] of [
    ['Buy milk', 'TODO'],
    ['Buy eggs', 'DONE'],
    ['Buy bread', 'TODO'],
  ] as const) {
    await expect(line(text)).toHaveCount(1)
    await expect(line(text)).toHaveText(text)
    await expect(line(text).getByTestId('task-marker')).toHaveAccessibleName(
      new RegExp(TASK_STATE_NAME[state]),
    )
  }

  await captureAndReopenToday(page, 'Ring the plumber about the *old* tap')
  await expect(line('Ring the plumber')).toHaveText('Ring the plumber about the old tap')
})

test('Task makes the captured line a task @journal', async ({ page }) => {
  await waitForBoot(page)
  await emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text: 'Pay the gas bill' })
  const dialog = page.getByTestId('quick-capture-dialog')
  await expect(dialog.getByRole('textbox', { name: 'Quick capture content' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Task', exact: true }).click()
  await page.keyboard.press('Control+Enter')
  await expect(dialog).toHaveCount(0)
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')

  const line = page.getByTestId('sortable-block').filter({ hasText: 'Pay the gas bill' })
  await expect(line).toHaveText('Pay the gas bill')
  await expect(line.getByTestId('task-marker')).toHaveAccessibleName(
    new RegExp(TASK_STATE_NAME.TODO),
  )
})

test('Task taken off by deleting its marker leaves plain text @journal', async ({ page }) => {
  await waitForBoot(page)
  await emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text: 'milk' })
  const dialog = page.getByTestId('quick-capture-dialog')
  const field = dialog.getByRole('textbox', { name: 'Quick capture content' })
  await expect(field).toBeFocused()
  const task = dialog.getByRole('button', { name: 'Task', exact: true })
  await task.click()
  await expect(field).toHaveValue('- [ ] milk')
  await field.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 6))
  await page.keyboard.press('Delete')
  await expect(field).toHaveValue('milk')
  await expect(task).toHaveAttribute('aria-pressed', 'false')
})

test('a tag and a page named in a capture are links, the tag a new one @journal @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await captureAndReopenToday(page, 'Call Ana about #greenhouse and [[Quick Notes]]')
  const line = page.getByTestId('sortable-block').filter({ hasText: 'Call Ana about' })
  await expect(line.getByTestId('tag-ref-chip')).toHaveText(/greenhouse/)
  await expect(line).not.toContainText('[[')
  await line.getByText('Quick Notes').click()
  await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveText('Quick Notes')
})
