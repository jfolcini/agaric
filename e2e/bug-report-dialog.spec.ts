/**
 * E2E — Report-a-bug dialog body scrolls when its content overflows.
 *
 * Regression for the dialog overflow bug: `DialogContent` is bounded by
 * `max-height` only, so its height is content-driven and NOT "definite".
 * A percentage `h-full` on the Radix scroll viewport therefore fell back
 * to `auto` and grew to content height, overflowing (and being clipped
 * by) the body's flex-sized Root — the lower part of the form (logs list,
 * confirmation checkbox, footer) was cut off with no way to scroll to it.
 *
 * The fix makes the viewport a flex child (`flex-auto min-h-0`) of a
 * flex-column Root so it shrinks below its content and scrolls. This test
 * forces overflow with a short window and asserts the body actually
 * scrolls.
 */

import { readFile } from 'node:fs/promises'

import type { Page } from '@playwright/test'
import JSZip from 'jszip'

import {
  activeDialog,
  expect,
  getInvokeCalls,
  installIpcRecorder,
  navigateToView,
  openSettingsTab,
  test,
  waitForBoot,
} from './helpers'

async function openBugReportFromAbout(page: Page) {
  await page.getByRole('button', { name: 'Report a bug', exact: true }).click()
  await expect(page.getByTestId('bug-report-preview')).toContainText('Device ID')
  return activeDialog(page)
}

function openedUrls(page: Page): Promise<string[]> {
  return getInvokeCalls(page, 'plugin:opener|open_url').then((calls) =>
    calls.map((c) => String(c['url'])),
  )
}

/** Download the diagnostics ZIP and return the `device_id` its `metadata.json` carries. */
async function zippedDeviceId(page: Page): Promise<unknown> {
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download zip', exact: true }).click()
  const zip = await JSZip.loadAsync(await readFile(await (await download).path()))
  const metadata = zip.file('metadata.json')
  if (!metadata) throw new Error('the ZIP holds no metadata.json')
  return (JSON.parse(await metadata.async('string')) as { device_id: unknown }).device_id
}

test.describe('Report-a-bug dialog @settings', () => {
  test('body scrolls when content overflows a short window', async ({ page }) => {
    // A short window guarantees the dialog content exceeds the available
    // height regardless of how much of the form is expanded.
    await page.setViewportSize({ width: 900, height: 480 })
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()

    // The dialog is mounted at App level and listens for this event.
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('agaric:report-bug', { detail: { message: 'overflow probe' } }),
      )
    })

    const body = page.getByTestId('bug-report-body')
    await expect(body).toBeVisible()

    const viewport = body.locator('[data-slot="scroll-area-viewport"]').first()

    // Content must overflow the viewport (otherwise the test proves nothing).
    const { clientHeight, scrollHeight } = await viewport.evaluate((el) => ({
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    }))
    expect(scrollHeight).toBeGreaterThan(clientHeight)

    // And it must actually scroll — the bug was that scrollTop stayed pinned
    // at 0 because the viewport grew to content height instead of clipping.
    await viewport.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    const scrolled = await viewport.evaluate((el) => el.scrollTop)
    expect(scrolled).toBeGreaterThan(0)
  })

  test('body content does not overflow horizontally', async ({ page }) => {
    // Regression: Radix's ScrollArea viewport wraps children in a
    // `display:table` div that shrink-wraps to content width, so the form
    // controls (inputs, textarea, preview) ran off the right edge with no
    // wrap and — vertical-only scroller — no horizontal scrollbar.
    await page.setViewportSize({ width: 900, height: 800 })
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()

    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('agaric:report-bug', { detail: { message: 'overflow probe' } }),
      )
    })

    const body = page.getByTestId('bug-report-body')
    await expect(body).toBeVisible()
    const viewport = body.locator('[data-slot="scroll-area-viewport"]').first()

    const { clientWidth, scrollWidth } = await viewport.evaluate((el) => ({
      clientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth,
    }))
    // No horizontal overflow: content fits the viewport width (allow 1px
    // sub-pixel rounding).
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 1)
  })

  // Settings puts a switch right of its label; the bug report put it left (#7040).
  test('its switches sit right of their labels, as in Settings', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 800 })
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('agaric:report-bug', { detail: { message: 'probe' } }))
    })
    const body = page.getByTestId('bug-report-body')
    await expect(body).toBeVisible()

    for (const name of ['Include diagnostic logs', 'Redact file paths and device ID']) {
      const toggle = body.getByRole('switch', { name, exact: true })
      const label = body.locator('label').filter({ hasText: name })
      const [switchBox, labelBox] = await Promise.all([toggle.boundingBox(), label.boundingBox()])
      if (!switchBox || !labelBox) throw new Error(`${name} is not laid out`)
      expect(switchBox.x).toBeGreaterThanOrEqual(labelBox.x + labelBox.width)
    }
  })
})

test.describe('Report a bug from Settings › About @settings', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Settings')
    await openSettingsTab(page, 'About')
    await installIpcRecorder(page)
  })

  test('Cancel opens nothing; a reviewed report opens a GitHub issue carrying its title and description', async ({
    page,
  }) => {
    let dialog = await openBugReportFromAbout(page)
    await dialog.getByRole('textbox', { name: 'Short title' }).fill('Draft only')
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByTestId('bug-report-body')).toHaveCount(0)
    expect(await openedUrls(page)).toEqual([])

    dialog = await openBugReportFromAbout(page)
    await expect(dialog.getByRole('textbox', { name: 'Short title' })).toHaveValue('')
    await dialog.getByRole('textbox', { name: 'Short title' }).fill('Export drops tags')
    await dialog.getByRole('textbox', { name: 'What went wrong?' }).fill('Tags vanish after export')
    await expect(page.getByTestId('bug-report-preview')).toContainText('Tags vanish after export')

    const open = dialog.getByRole('button', { name: 'Open in GitHub', exact: true })
    await expect(open).toBeDisabled()
    await dialog.getByRole('checkbox', { name: "I've reviewed what will be shared" }).check()
    await expect(open).toBeEnabled()
    await open.click()

    await expect(page.getByText('Bug report submitted.', { exact: false })).toBeVisible()
    await expect(page.getByTestId('bug-report-body')).toHaveCount(0)
    const urls = await openedUrls(page)
    expect(urls).toHaveLength(1)
    const url = new URL(urls[0] ?? '')
    expect(`${url.origin}${url.pathname}`).toBe('https://github.com/jfolcini/agaric/issues/new')
    expect(url.searchParams.get('title')).toBe('Export drops tags')
    expect(url.searchParams.get('actual')).toBe('Tags vanish after export')
  })

  test('the diagnostics ZIP redacts the device ID until Redact is turned off', async ({ page }) => {
    const dialog = await openBugReportFromAbout(page)
    const redact = dialog.getByRole('switch', { name: 'Redact file paths and device ID' })
    await expect(redact).toBeDisabled()
    await dialog.getByRole('switch', { name: 'Include diagnostic logs' }).click()
    await expect(redact).toBeChecked()
    expect(await zippedDeviceId(page)).toBe('[REDACTED_DEVICE_ID]')

    await redact.click()
    await expect(redact).not.toBeChecked()
    expect(await zippedDeviceId(page)).toBe('mock-device-id')
  })
})
