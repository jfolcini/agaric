import { expectToastCloseInside } from './domain'
import { clearConsoleErrors, deleteBlockViaContextMenu, expect, test } from './helpers'

interface MockErrorWindow extends Window {
  __injectMockError?: (command: string, error: string | { kind: string; message: string }) => void
  __clearMockErrors?: () => void
}

/**
 * E2E error scenario tests for the Agaric app.
 *
 * These tests inject errors via the mock layer's __injectMockError window
 * global and verify the app handles failures gracefully (e.g. error toasts,
 * no crashes). The mock layer (`src/lib/tauri-mock/`) auto-activates in the browser.
 *
 * Block operations use the "Getting Started" seed page (TipTap roving editor).
 */

async function openGettingStarted(page: import('@playwright/test').Page) {
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Pages', exact: true })
    .click()
  await page.getByText('Getting Started').click()
  await expect(page.locator('[aria-label="Page title"]')).toBeVisible({ timeout: 5000 })
}

/** Click "Add block", wait for editor, type text, press Enter to save. */
async function addBlock(page: import('@playwright/test').Page, text: string) {
  await page.getByRole('button', { name: /add block/i }).click()
  const editor = page.getByRole('textbox', { name: 'Block editor' })
  await expect(editor).toBeVisible({ timeout: 5000 })
  await editor.pressSequentially(text, { delay: 30 })
  await editor.press('Enter')
  await expect(page.getByText(text)).toBeVisible()
}

test.describe('Error scenarios @editor', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    // Wait for BootGate to resolve and Journal view to load
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
  })

  test.afterEach(async ({ page }) => {
    // Always clean up injected errors
    await page.evaluate(() => {
      ;(window as unknown as MockErrorWindow).__clearMockErrors?.()
    })
    // These tests deliberately inject backend failures that flow through
    // logger.error → console.error. The global expectNoConsoleErrors gate
    // (helpers.ts:114) would otherwise fail every test in this file; the
    // documented opt-out (helpers.ts:39-42) is to clear the captured-error
    // buffer here, since the errors are intentional rehearsals of the
    // production failure path, not regressions.
    clearConsoleErrors(page)
  })

  test('shows error toast when block creation fails', async ({ page }) => {
    await openGettingStarted(page)

    // Inject an error for the create_block command
    await page.evaluate(() => {
      ;(window as unknown as MockErrorWindow).__injectMockError?.(
        'create_block',
        'Validation failed',
      )
    })

    // Try to create a block via the Add block button
    await page.getByRole('button', { name: /add block/i }).click()

    // Verify error feedback appears (toast or error message)
    await expect(page.getByText(/failed|error/i)).toBeVisible()
  })

  test("an error toast's close button sits inside it, on its text's line", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openGettingStarted(page)
    await page.evaluate(() => {
      ;(window as unknown as MockErrorWindow).__injectMockError?.(
        'create_block',
        'Validation failed',
      )
    })
    await page.getByRole('button', { name: /add block/i }).click()

    const toast = page.locator('[data-sonner-toast]', { hasText: 'Failed to create block' })
    await expect(toast).toBeVisible()
    await expectToastCloseInside(toast)
  })

  test('a full disk is named once, however many commands fail on it (#6554)', async ({ page }) => {
    await openGettingStarted(page)
    await page.evaluate(() => {
      ;(window as unknown as MockErrorWindow).__injectMockError?.('create_block', {
        kind: 'storage_full',
        message: 'The disk is full',
      })
    })

    const addBlockButton = page.getByRole('button', { name: /add block/i })
    await addBlockButton.click()
    const banner = page.getByTestId('storage-failure-banner')
    await expect(banner).toContainText('The disk is full, so changes are not being saved.')
    await addBlockButton.click()
    await expect(page.getByText('Failed to create block')).not.toHaveCount(0)
    await expect(banner.getByText(/The disk is full/)).toHaveCount(1)

    // It stays up across views until dismissed.
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Journal', exact: true })
      .click()
    await expect(banner).toBeVisible()
    await banner.getByRole('button', { name: 'Dismiss' }).click()
    await expect(banner).toHaveCount(0)
  })

  test('shows error toast when the Enter split fails', async ({ page }) => {
    await openGettingStarted(page)

    // Click the first seed block to open the editor. Static blocks are
    // Passive div containers, located via data-testid.
    const firstBlock = page.locator('[data-testid="block-static"]').first()
    await firstBlock.click()

    // Now inject an error for future split_block calls
    await page.evaluate(() => {
      ;(window as unknown as MockErrorWindow).__injectMockError?.(
        'split_block',
        'Content too large',
      )
    })

    // Type additional content at the caret, which lands mid-text
    const editor = page.getByRole('textbox', { name: 'Block editor' })
    await expect(editor).toBeVisible()
    await editor.pressSequentially(' modified', { delay: 30 })

    // Press Enter mid-text to split (one split_block, which will fail)
    await editor.press('Enter')

    // Verify error feedback appears
    await expect(page.getByText(/failed|error/i)).toBeVisible()
  })

  test('app does not crash when delete fails', async ({ page }) => {
    await openGettingStarted(page)

    // Create a block first
    await addBlock(page, 'Block to fail-delete')

    // Inject an error for delete_block
    await page.evaluate(() => {
      ;(window as unknown as MockErrorWindow).__injectMockError?.(
        'delete_block',
        'Permission denied',
      )
    })

    // Try to delete the block via the context menu
    const block = page
      .locator('[data-testid="sortable-block"]')
      .filter({ hasText: 'Block to fail-delete' })
    await deleteBlockViaContextMenu(page, block)

    // The block should still be visible (delete failed) and the app should not crash
    // Check app is still functional by verifying header is still visible
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
  })

  test('recovers after clearing injected errors', async ({ page }) => {
    await openGettingStarted(page)

    // Inject an error
    await page.evaluate(() => {
      ;(window as unknown as MockErrorWindow).__injectMockError?.(
        'create_block',
        'Temporary failure',
      )
    })

    // Try to create a block — should fail
    await page.getByRole('button', { name: /add block/i }).click()

    // Clear the errors
    await page.evaluate(() => {
      ;(window as unknown as MockErrorWindow).__clearMockErrors?.()
    })

    // Now creation should succeed
    await addBlock(page, 'Should succeed')
    await expect(page.getByText('Should succeed')).toBeVisible()
  })
})
