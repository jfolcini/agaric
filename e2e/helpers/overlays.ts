import { expect, type Locator, type Page } from '@playwright/test'

// ---------------------------------------------------------------------------
// Portal-scoped locator helpers.
//
// Radix UI primitives render Dialog / AlertDialog / Popover / Sheet / Tooltip
// content into `document.body` via portals. When a test closes an overlay,
// React may keep the DOM node around for a commit or two (e.g. during the
// unmount animation), and the next test can briefly see both the stale and
// the fresh portal container at the same time. Root-level queries like
// `page.getByRole('button', { name: 'Add' })` then either:
//   - match two elements → `toBeVisible()` throws "resolved to N elements"
//   - match the stale one first → the assertion hits the wrong subtree.
//
// The fix is test-side scoping: query WITHIN the active portal container,
// and pick `.last()` so the most-recent portal wins when two coexist briefly.
//
// Prefer these helpers over root `page.getByRole` / `page.getByText` for any
// Query that targets content inside a Radix overlay.
// ---------------------------------------------------------------------------

/** Active Radix Dialog content (data-slot="dialog-content"). */
export function activeDialog(page: Page): Locator {
  return page.locator('[data-slot="dialog-content"]').last()
}

/** Active Radix AlertDialog content (data-slot="alert-dialog-content"). */
export function activeAlertDialog(page: Page): Locator {
  return page.locator('[data-slot="alert-dialog-content"]').last()
}

/** Active Radix Popover content (data-slot="popover-content"). */
export function activePopover(page: Page): Locator {
  return page.locator('[data-slot="popover-content"]').last()
}

/** Active Radix Sheet content (data-slot="sheet-content"). */
export function activeSheet(page: Page): Locator {
  return page.locator('[data-slot="sheet-content"]').last()
}

/**
 * Active `role="dialog"` node. Matches Radix Dialog / Sheet / AlertDialog
 * (all apply role="dialog" internally) as well as hand-rolled popups that set
 * the role manually. Use `activeDialog` /
 * `activeSheet` when a tighter data-slot match is available.
 */
export function activeRoleDialog(page: Page): Locator {
  return page.locator('[role="dialog"]').last()
}

/** Active custom block-context menu (role="menu"). */
export function activeMenu(page: Page): Locator {
  return page.locator('[role="menu"]').last()
}

/** Active TipTap suggestion popup container (ReactRenderer portal). */
export function activeSuggestionPopup(page: Page): Locator {
  return page.locator('[data-testid="suggestion-popup"]').last()
}

/** Active TipTap suggestion list (role="listbox" child of the popup). */
export function activeSuggestionList(page: Page): Locator {
  return page.locator('[data-testid="suggestion-list"]').last()
}

/**
 * Enter in the open picker, which waits for the results of the last letter
 * typed and has the keys till then: what follows starts once it is gone.
 */
export async function pickWithEnter(page: Page) {
  await page.keyboard.press('Enter')
  await expect(activeSuggestionList(page)).toHaveCount(0)
}

/** Pick `option` from the Select labelled `combobox` and wait for the trigger to show it. */
export async function chooseSelectOption(
  page: Page,
  combobox: string,
  option: string,
): Promise<void> {
  const trigger = page.getByRole('combobox', { name: combobox, exact: true })
  await trigger.click()
  // Enter, not a click. In a list long enough to scroll, Radix mounts and unmounts its scroll
  // buttons as the list moves, so the options shift between a click's press and its release and
  // nothing is picked. The open list focuses its current option first, which would take the key.
  await expect(page.locator('[role="option"]:focus')).toHaveCount(1)
  await page.getByRole('option', { name: option, exact: true }).press('Enter')
  await expect(trigger).toHaveText(option)
}

/** Open the date editor of `field`, a `DateField`, type `text` and press Enter. */
export async function typeDate(page: Page, field: Locator, text: string): Promise<void> {
  await field.click()
  await page.getByRole('textbox', { name: 'Type a date' }).fill(text)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('date-editor')).toHaveCount(0)
}

/** The name a property of the user goes by in the app: `reading-status` is *Reading Status*. */
export const shownPropertyName = (key: string): string =>
  key.replaceAll(/[-_]/g, ' ').replaceAll(/(?<=^| )\p{L}/gu, (c) => c.toUpperCase())

/**
 * Open a user property's sheet from its Settings › Properties row, and
 * return it: a dialog on a wide screen, a bottom sheet on a phone. It holds the
 * property's Name, its options, Change type…, Merge into another property…,
 * Copy to another space… and Delete property.
 */
export async function openPropertySheet(page: Page, key: string): Promise<Locator> {
  await page
    .getByRole('button', { name: `Edit property ${shownPropertyName(key)}`, exact: true })
    .click()
  const sheet = activeDialog(page).or(activeSheet(page))
  await expect(sheet).toBeVisible()
  return sheet
}

/** The open page's properties dialog (a bottom sheet on a phone, #7155 R13). */
export function pagePropertiesDialog(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Properties', exact: true })
}

/** Open the page's properties from the Properties chip that ends its tags row. */
export async function openPageProperties(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: /^Properties \d+$/ }).click()
  await expect(pagePropertiesDialog(page)).toBeVisible()
  return pagePropertiesDialog(page)
}

/** Open the page's properties from its ⋮ menu, which offers them with or without any. */
export async function openPagePropertiesFromMenu(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Properties…', exact: true }).click()
  await expect(pagePropertiesDialog(page)).toBeVisible()
  return pagePropertiesDialog(page)
}

/** Close the page's properties, so the page behind takes clicks again. */
export async function closePageProperties(page: Page): Promise<void> {
  await pagePropertiesDialog(page).getByRole('button', { name: 'Close', exact: true }).click()
  await expect(pagePropertiesDialog(page)).toHaveCount(0)
}

/**
 * Pin a comment saying `words` on page `n` of the open PDF reader, its Comment
 * tool on. pdf.js places a new box among the page's other annotations one timer
 * after making it, by taking it out of the document, and gives it the focus
 * back one timer later; keys typed in between go to the dialog and are lost.
 */
export async function pinPdfComment(page: Page, n: number, words: string): Promise<void> {
  const reader = activeDialog(page)
  const pageBox = reader.locator(`.pdfViewer .page[data-page-number="${n}"]`)
  // The button shows pressed before pdf.js is in comment mode; the layer says when it is.
  await pageBox
    .locator('.annotationEditorLayer.freetextEditing')
    .click({ position: { x: 30, y: 30 } })
  const box = reader.getByRole('textbox')
  // Placing the box is also what ties it to the page's text for a screen reader.
  const id = await box.getAttribute('id')
  await expect(pageBox.locator(`.textLayer [aria-owns~="${id}"]`)).toBeAttached()
  await expect(box).toBeFocused()
  await page.keyboard.type(words)
  await expect(box).toHaveText(words)
}
