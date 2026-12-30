import { clearConsoleErrors, emitMockEvent, expect, openPage, test, waitForBoot } from './helpers'

/**
 * A view that crashes during render shows its error panel, and the
 * panel stays with that view: every other view still renders, and returning
 * to the crashed view shows its own panel again, not another view's. The
 * same holds between two pages in the page editor.
 */

test('a crashed view keeps its error panel to itself @boot @pages', async ({ page }) => {
  await waitForBoot(page)
  // A malformed Pages response crashes the Pages view during render.
  await page.evaluate(() => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
      }
    ).__TAURI_INTERNALS__
    const invoke = internals.invoke.bind(internals)
    internals.invoke = (c, a) =>
      c === 'list_pages_with_metadata'
        ? Promise.resolve({ items: [null], next_cursor: null, has_more: false, total_count: 1 })
        : invoke(c, a)
  })
  const sidebar = page.locator('[data-slot="sidebar"]')
  const panel = page.getByRole('alert').filter({ hasText: 'encountered an error' })

  await sidebar.getByRole('button', { name: 'Pages', exact: true }).click()
  await expect(panel).toHaveText(/Pages encountered an error/)
  clearConsoleErrors(page)

  await sidebar.getByRole('button', { name: 'Tags', exact: true }).click()
  await expect(page.getByTestId('header-label')).toHaveText('Tags')
  await expect(page.getByTestId('tag-item-work')).toBeVisible()
  await expect(panel).toHaveCount(0)

  await sidebar.getByRole('button', { name: 'Pages', exact: true }).click()
  await expect(panel).toHaveText(/Pages encountered an error/)
  clearConsoleErrors(page)
})

test('a crashed page keeps its error panel to itself @pages', async ({ page }) => {
  await waitForBoot(page)
  // An alias that is not a string crashes Quick Notes' header during render.
  await page.evaluate(() => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
      }
    ).__TAURI_INTERNALS__
    const invoke = internals.invoke.bind(internals)
    internals.invoke = (c, a) =>
      c === 'get_page_aliases' &&
      (a as { pageId?: string } | undefined)?.pageId === '00000000000000000000PAGE02'
        ? Promise.resolve([{}])
        : invoke(c, a)
  })
  const back = page.locator('header').first().getByRole('button', { name: 'Back', exact: true })
  const forward = page
    .locator('header')
    .first()
    .getByRole('button', { name: 'Forward', exact: true })
  const pageTitle = page.locator('[aria-label="Page title"]')
  const panel = page.getByRole('alert').filter({ hasText: 'encountered an error' })

  await openPage(page, 'Getting Started')
  await page.locator('[data-testid="block-link-chip"]', { hasText: 'Quick Notes' }).click()
  await expect(panel).toHaveText(/Page editor encountered an error/)
  clearConsoleErrors(page)

  await back.click()
  await expect(pageTitle).toHaveText('Getting Started')
  await expect(panel).toHaveCount(0)

  // Returning renders Quick Notes again, which crashes again: its own panel.
  await forward.click()
  await expect(panel).toHaveText(/Page editor encountered an error/)
  clearConsoleErrors(page)
})

interface InvokeWindow {
  __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> }
  __liftFault?: () => void
}

test('a crashed page reports its crash, and Retry shows the page once the fault is gone @boot @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  // The alias fault of the test above, which can be lifted: aliases are read
  // afresh each time the header mounts.
  await page.evaluate(() => {
    const w = window as unknown as InvokeWindow
    const internals = w.__TAURI_INTERNALS__
    const invoke = internals.invoke
    internals.invoke = (c, a) =>
      c === 'get_page_aliases' &&
      (a as { pageId?: string } | undefined)?.pageId === '00000000000000000000PAGE02'
        ? Promise.resolve([{}])
        : invoke(c, a)
    w.__liftFault = () => {
      internals.invoke = invoke
    }
  })
  const panel = page.getByRole('alert').filter({ hasText: 'encountered an error' })
  await openPage(page, 'Getting Started')
  await page.locator('[data-testid="block-link-chip"]', { hasText: 'Quick Notes' }).click()
  await expect(panel).toHaveText(/Page editor encountered an error/)
  clearConsoleErrors(page)
  // The exception's own words are for the report.
  const message = /not valid as a React child/
  await expect(panel).not.toHaveText(message)

  await panel.getByRole('button', { name: 'Report this crash', exact: true }).click()
  const report = page.getByRole('dialog', { name: 'Report a bug' })
  await expect(report.getByLabel('Short title')).toHaveValue(message)
  await expect(report.getByLabel('What went wrong?')).toHaveValue(/\S/)
  await report.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(report).toHaveCount(0)

  await page.evaluate(() => (window as unknown as InvokeWindow).__liftFault?.())
  await panel.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(panel).toHaveCount(0)
  await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
  await expect(
    page.locator('[data-block-id="0000000000000000000B10CK08"] [data-testid="block-static"]'),
  ).toHaveText('These notes complement the Getting Started guide.')
})

test('a crash outside every view shows the app crash screen, which reports it and reloads @boot', async ({
  page,
}) => {
  await waitForBoot(page)
  // A space whose name is not text crashes the sidebar's space switcher, which no
  // view boundary holds. A sync that changed blocks re-reads the spaces.
  await page.evaluate(() => {
    const internals = (window as unknown as InvokeWindow).__TAURI_INTERNALS__
    const invoke = internals.invoke.bind(internals)
    internals.invoke = async (c, a) => {
      const answer = await invoke(c, a)
      if (c === 'list_spaces') {
        for (const space of answer as Array<Record<string, unknown>>) space['name'] = { text: 'x' }
      }
      return answer
    }
  })
  await emitMockEvent(page, 'sync:complete', {
    type: 'complete',
    remote_device_id: 'device-b',
    ops_received: 1,
    ops_sent: 0,
    changed_blocks: 1,
  })
  const screen = page.getByRole('alert').filter({ hasText: 'Something went wrong' })
  await expect(screen).toBeVisible()
  await expect(page.locator('[data-slot="sidebar"]')).toHaveCount(0)
  clearConsoleErrors(page)
  const message = /is not a function/
  await expect(screen).not.toHaveText(message)

  await screen.getByRole('button', { name: 'Report this crash', exact: true }).click()
  const report = page.getByRole('dialog', { name: 'Report a bug' })
  await expect(report.getByLabel('Short title')).toHaveValue(message)
  await expect(report.getByLabel('What went wrong?')).toHaveValue(/\S/)
  await report.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(report).toHaveCount(0)

  // The browser has no process to relaunch, so Reload falls back to reloading
  // the page: the app boots again, without the fault the page held.
  await screen.getByRole('button', { name: 'Reload', exact: true }).click()
  await expect(screen).toHaveCount(0)
  await expect(
    page.locator('[data-slot="sidebar"]').getByRole('button', { name: 'Journal', exact: true }),
  ).toBeVisible()
  clearConsoleErrors(page)
})
