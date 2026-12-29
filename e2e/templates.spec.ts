// @real-backend
import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  activePopover,
  activeRoleDialog,
  chooseSelectOption,
  expect,
  expectViewLoaded,
  focusBlock,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  openSettingsTab,
  reopenPage,
  switchToSpace,
  test,
  typeSlashCommand,
  waitForBoot,
} from './helpers'

// Template-lifecycle tests chain create/remove/apply template
// sequences inside a describe — serial run prevents cross-test mock-state
// interleaving under fullyParallel.
test.describe.configure({ mode: 'serial' })

/**
 * E2E tests for the templates system.
 *
 * Covers:
 *  1. Save a page as template (via PageHeader kebab menu)
 *  2. Stop using a page as a template
 *  3. View template list via /template slash command
 *  4. Apply template to a page (inserts template children)
 *  5. Template variable expansion (<% today %> becomes current date)
 *  6. Set/remove journal template via kebab menu
 *  7. The journal offers the template pages and a new one; a new day copies the picked one,
 *     nesting included
 *
 * Seed data (`src/lib/tauri-mock/seed.ts`):
 *   PAGE_TMPL_MEETING ("Meeting Notes Template") — 3 child blocks:
 *     BLOCK_TMPL_M1: "## Attendees"
 *     BLOCK_TMPL_M2: "## Notes — <% today %>"
 *     BLOCK_TMPL_M3: "## Action items for <% page title %>"
 *   Property: template = 'true' (pre-seeded)
 *
 *   PAGE_GETTING_STARTED ("Getting Started") — used as target for template insertion
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Open the kebab (page actions) menu on the current page. */
async function openKebabMenu(page: import('@playwright/test').Page) {
  const kebab = page.getByRole('button', { name: 'Page actions' })
  await expect(kebab).toBeVisible()
  await kebab.click()
}

// The canonical race-free `typeSlashCommand` helper lives in `./helpers` and
// is imported above. See the JSDoc there for the split-keystroke rationale
// (it avoids the slash-extension's 200ms single-match auto-execute timer).

/**
 * Open the template picker via the /template slash command and return its
 * dialog locator.
 *
 * Types `/template`, then presses Enter to select the single match (#924
 * removed the un-cued 200ms auto-execute, so selection is now always explicit).
 * Selecting the TEMPLATE command dispatches `ctx.openTemplatePicker()`, which
 * opens the dialog — we then wait for it.
 */
async function openTemplatePicker(page: import('@playwright/test').Page) {
  await typeSlashCommand(page, 'template')
  // Slash commands no longer auto-execute; select the single match
  // explicitly (the un-cued 200ms auto-fire was removed).
  await page.keyboard.press('Enter')
  const dialog = activeRoleDialog(page)
  await expect(dialog).toBeVisible({ timeout: 5000 })
  return dialog
}

test('the template picker leads to Templates, and what was typed stays @editor @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  await openPage(page, 'Getting Started')
  await focusBlockById(page, SEED_IDS.BLOCK_GS_1)
  await page.keyboard.press('End')
  await page.keyboard.type(' kept words ')
  const dialog = await openTemplatePicker(page)
  await dialog.getByRole('option', { name: 'Manage templates…', exact: true }).click()
  await expectViewLoaded(page, 'Templates')

  // Read back by id: a block still open in the editor is not a static one.
  const stored = () => ipc<{ content: string }>(page, 'get_block', { blockId: SEED_IDS.BLOCK_GS_1 })
  await expect.poll(async () => (await stored()).content).toContain('kept words')
  await openPage(page, 'Getting Started')
  await expect(page.locator('#main-content')).toContainText('kept words')
})

// ===========================================================================
// 1. Save a page as template
// ===========================================================================

test.describe('Save page as template @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('kebab menu shows "Use as template" for non-template page', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await openKebabMenu(page)

    // The kebab menu is a Radix Popover; scope to the active
    // popover-content so a stale portal from a previous test can't match.
    await expect(activePopover(page).getByText('Use as template')).toBeVisible()
  })

  test('clicking "Use as template" shows success toast', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await openKebabMenu(page)

    await activePopover(page).getByText('Use as template').click()

    // Success toast is rendered by sonner (outside Radix portals) — leave
    // it at page scope.
    await expect(page.getByText('Saved as template')).toBeVisible()
  })

  test('after saving as template, kebab shows "Stop using as template"', async ({ page }) => {
    await openPage(page, 'Getting Started')

    // Use as template
    await openKebabMenu(page)
    await activePopover(page).getByText('Use as template').click()
    await expect(page.getByText('Saved as template')).toBeVisible()

    // Re-open kebab — should now show "Stop using as template"
    await openKebabMenu(page)
    await expect(activePopover(page).getByText('Stop using as template')).toBeVisible()
  })
})

// ===========================================================================
// 2. Stop using as template
// ===========================================================================

test.describe('Stop using as template @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('pre-seeded template page shows "Stop using as template" in kebab', async ({ page }) => {
    await openPage(page, 'Meeting Notes Template')
    await openKebabMenu(page)

    await expect(activePopover(page).getByText('Stop using as template')).toBeVisible()
  })

  test('removing template status shows success toast', async ({ page }) => {
    await openPage(page, 'Meeting Notes Template')
    await openKebabMenu(page)

    await activePopover(page).getByText('Stop using as template').click()

    await expect(page.getByText('Template status removed')).toBeVisible()
  })

  test('after removing, kebab shows "Use as template" again', async ({ page }) => {
    await openPage(page, 'Meeting Notes Template')

    // Stop using as template
    await openKebabMenu(page)
    await activePopover(page).getByText('Stop using as template').click()
    await expect(page.getByText('Template status removed')).toBeVisible()

    // Re-open kebab — should now show "Use as template"
    await openKebabMenu(page)
    await expect(activePopover(page).getByText('Use as template')).toBeVisible()
  })
})

// ===========================================================================
// 3. Template list via /template slash command
// ===========================================================================

test.describe('Template picker via slash command @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('/template slash command shows template picker dialog', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    const dialog = await openTemplatePicker(page)

    // Should show the seeded template
    await expect(dialog.getByText('Meeting Notes Template')).toBeVisible()
  })

  test('template picker shows preview text', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    const dialog = await openTemplatePicker(page)

    // The first child block's text, rendered without its Markdown
    await expect(dialog.getByText('Attendees', { exact: true })).toBeVisible()
    await expect(dialog).not.toContainText('##')
  })

  test('typing a name and Enter insert that template, from a list at the caret’s line', async ({
    page,
  }) => {
    const template = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Weekly review',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: 'What went well',
      parentId: template,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      blockId: null,
    })
    await ipc(page, 'set_property', {
      blockId: template,
      key: 'template',
      value: {
        value_text: 'true',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    const line = await page.getByTestId('block-editor').boundingBox()
    const dialog = await openTemplatePicker(page)
    await expect(dialog.getByRole('option')).toHaveCount(3)
    const list = await dialog.boundingBox()
    if (line === null || list === null) throw new Error('the block or the list has no box')
    const below = list.y - (line.y + line.height)
    const above = line.y - (list.y + list.height)
    expect(Math.max(below, above)).toBeLessThan(40)

    await page.keyboard.type('week')
    await page.keyboard.press('Enter')
    await expect(page.getByText('Template inserted')).toBeVisible()
    await expect(page.getByTestId('sortable-block').getByText('What went well')).toBeVisible()
  })

  test('Escape closes the template picker', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    const dialog = await openTemplatePicker(page)

    await page.keyboard.press('Escape')

    await expect(dialog).not.toBeVisible()
    await expect(page.getByTestId('block-editor').locator('.ProseMirror')).toBeFocused()
  })
})

// ===========================================================================
// 4. Apply template to a page
// ===========================================================================

test.describe('Apply template @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('selecting template inserts blocks and shows success toast', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    const dialog = await openTemplatePicker(page)

    // Pick the Meeting Notes Template from the picker
    await dialog.getByText('Meeting Notes Template').click()

    // Success toast
    await expect(page.getByText('Template inserted')).toBeVisible({ timeout: 5000 })
  })

  test('applied template blocks appear on the page', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    const dialog = await openTemplatePicker(page)
    await dialog.getByText('Meeting Notes Template').click()

    await expect(page.getByText('Template inserted')).toBeVisible({ timeout: 5000 })

    // Template blocks should be rendered on the page
    // "## Attendees" should appear (first template child)
    await expect(
      page.locator('[data-testid="sortable-block"]', { hasText: 'Attendees' }),
    ).toBeVisible({
      timeout: 5000,
    })
  })
})

test.describe('Where /template inserts @editor @pages', () => {
  const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
  const TEMPLATE = ['Attendees', /^Notes/, /^Action items/]

  /** A page of `lines`, open, and the lines’ ids. */
  async function openLines(page: Page, lines: string[]): Promise<string[]> {
    const parentId = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Places',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    const ids: string[] = []
    for (const content of lines) {
      const args = { blockType: 'content', content, parentId, index: null, scope: SCOPE }
      ids.push((await ipc<{ id: string }>(page, 'create_block', { ...args, blockId: null })).id)
    }
    await openPage(page, 'Places')
    return ids
  }

  /** `/template` in the block `id`, picking the meeting template; what the page then holds. */
  async function insertIn(page: Page, id: string | undefined): Promise<Locator> {
    await focusBlockById(page, id as string)
    await page.keyboard.press('End')
    const dialog = await openTemplatePicker(page)
    await dialog.getByText('Meeting Notes Template').click()
    await expect(page.getByText('Template inserted')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-testid="block-editor"]')).toHaveCount(0)
    await reopenPage(page, 'Places')
    return page.getByTestId('block-static')
  }

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('the lines go right after the line it was typed in', async ({ page }) => {
    const [, second] = await openLines(page, ['one', 'two', 'three'])
    const lines = await insertIn(page, second)
    await expect(lines).toHaveText(['one', /^two\s*$/, ...TEMPLATE, 'three'])
  })

  test('from an empty line, they take its place', async ({ page }) => {
    const [, second] = await openLines(page, ['one', 'x', 'three'])
    await focusBlockById(page, second as string)
    await page.keyboard.press('Backspace')
    const dialog = await openTemplatePicker(page)
    await dialog.getByText('Meeting Notes Template').click()
    await expect(page.getByText('Template inserted')).toBeVisible()
    await expect(page.locator('[data-testid="block-editor"]')).toContainText('Attendees')
    await reopenPage(page, 'Places')
    await expect(page.getByTestId('block-static')).toHaveText(['one', ...TEMPLATE, 'three'])
  })
})

// ===========================================================================
// 5. Template variable expansion
// ===========================================================================

test.describe('Template variable expansion @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('<% today %> is expanded to current date', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    const dialog = await openTemplatePicker(page)
    await dialog.getByText('Meeting Notes Template').click()
    await expect(page.getByText('Template inserted')).toBeVisible({ timeout: 5000 })

    // The template child "## Notes — <% today %>" should become "## Notes — YYYY-MM-DD"
    const now = new Date()
    const yyyy = now.getFullYear()
    const mm = String(now.getMonth() + 1).padStart(2, '0')
    const dd = String(now.getDate()).padStart(2, '0')
    const todayStr = `${yyyy}-${mm}-${dd}`

    await expect(
      page.locator('[data-testid="sortable-block"]', { hasText: `Notes — ${todayStr}` }),
    ).toBeVisible({ timeout: 5000 })
  })

  test('<% page title %> is expanded to target page title', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await focusBlock(page)
    const dialog = await openTemplatePicker(page)
    await dialog.getByText('Meeting Notes Template').click()
    await expect(page.getByText('Template inserted')).toBeVisible({ timeout: 5000 })

    // The template child "## Action items for <% page title %>" should become
    // "## Action items for Getting Started"
    await expect(
      page.locator('[data-testid="sortable-block"]', {
        hasText: 'Action items for Getting Started',
      }),
    ).toBeVisible({ timeout: 5000 })
  })
})

// ===========================================================================
// 6. Journal template toggle
// ===========================================================================

test.describe('Journal template toggle @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('kebab menu shows "Set as journal template" option', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await openKebabMenu(page)

    await expect(activePopover(page).getByText('Set as journal template')).toBeVisible()
  })

  test('setting journal template shows success toast', async ({ page }) => {
    await openPage(page, 'Getting Started')
    await openKebabMenu(page)

    await activePopover(page).getByText('Set as journal template').click()

    // The toast's body text matches the menu-item text verbatim ("Set as
    // journal template"). Wait for the popover to fully unmount before
    // asserting on the toast so both aren't matched simultaneously.
    await expect(activePopover(page)).not.toBeVisible()
    await expect(page.getByText('Set as journal template', { exact: false })).toBeVisible()
  })

  test('after setting, kebab shows "Remove journal template"', async ({ page }) => {
    await openPage(page, 'Getting Started')

    // Set as journal template
    await openKebabMenu(page)
    await activePopover(page).getByText('Set as journal template').click()

    // Deterministic wait: the click closes the popover, indicating the
    // command dispatched. The in-memory mock backend applies the state
    // change synchronously after dispatch. Wait on the active popover
    // going invisible — not on a stale `[role="menu"]` (the kebab is a
    // Popover, not a menu).
    await expect(activePopover(page)).not.toBeVisible()

    // Re-open kebab
    await openKebabMenu(page)
    await expect(activePopover(page).getByText('Remove journal template')).toBeVisible()
  })

  test('a second page set as journal template takes the place of the first', async ({ page }) => {
    const setFromMenu = async (title: string) => {
      await openPage(page, title)
      await openKebabMenu(page)
      await activePopover(page).getByText('Set as journal template').click()
      await expect(activePopover(page)).not.toBeVisible()
    }
    const marked = async () => {
      const { items } = await ipc<{ items: Array<{ content: string }> }>(
        page,
        'query_by_property',
        {
          request: { key: 'journal-template', valueText: 'true', limit: 100 },
          scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
        },
      )
      return items.map((row) => row.content)
    }
    await setFromMenu('Getting Started')
    await expect.poll(marked).toEqual(['Getting Started'])
    await setFromMenu('Meeting Notes Template')
    await expect.poll(marked).toEqual(['Meeting Notes Template'])
  })
})

// ===========================================================================
// 7. Journal template from Settings › General
// ===========================================================================

/** Pick `name` as the space's journal template in Settings › General, then open it. */
async function pickJournalTemplate(
  page: import('@playwright/test').Page,
  name: string,
): Promise<void> {
  await navigateToView(page, 'Settings')
  await openSettingsTab(page, 'General')
  await chooseSelectOption(page, 'Journal template', name)
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(name)
}

test.describe('Journal template setting @editor @pages @settings @journal', () => {
  const SPACE_SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
  const BLOCK_TMPL_ATTENDEES = SEED_IDS.BLOCK_TMPL_M1
  const NESTED = 'Nested under attendees'

  interface Row {
    id: string
    parent_id: string | null
    content: string | null
  }

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a template page picked in Settings seeds a new day with its nested blocks', async ({
    page,
  }) => {
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: NESTED,
      parentId: BLOCK_TMPL_ATTENDEES,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL },
      blockId: null,
    })

    await pickJournalTemplate(page, 'Meeting Notes Template')

    await navigateToView(page, 'Journal')
    await page.getByRole('button', { name: 'Next day' }).click()
    await page.getByRole('button', { name: 'Add your first block' }).click()
    await expect(page.locator('[data-testid="sortable-block"]', { hasText: NESTED })).toBeVisible()

    const tomorrow = await page.evaluate(() => {
      const d = new Date()
      d.setDate(d.getDate() + 1)
      const mm = String(d.getMonth() + 1).padStart(2, '0')
      const dd = String(d.getDate()).padStart(2, '0')
      return `${d.getFullYear()}-${mm}-${dd}`
    })
    const dayPage = await ipc<Row | null>(page, 'get_journal_page_by_date', {
      date: tomorrow,
      scope: SPACE_SCOPE,
    })
    expect(dayPage).not.toBeNull()
    const { blocks } = await ipc<{ blocks: Row[] }>(page, 'load_page_subtree', {
      rootBlockId: dayPage?.id,
      scope: SPACE_SCOPE,
    })
    const attendees = blocks.find((b) => b.content === '## Attendees')
    const nested = blocks.find((b) => b.content === NESTED)
    expect(attendees?.parent_id).toBe(dayPage?.id)
    expect(nested?.parent_id).toBe(attendees?.id)
  })

  // The mock copies content and nesting only.
  test(
    'a new day is made without a value its property no longer takes, and says so',
    { tag: '@real-only' },
    async ({ page }) => {
      const review = await ipc<Row>(page, 'create_block', {
        blockType: 'content',
        content: 'Review',
        parentId: SEED_IDS.PAGE_TMPL_MEETING,
        index: null,
        scope: SPACE_SCOPE,
        blockId: null,
      })
      const person = await ipc<string>(page, 'create_page_in_space', {
        parentId: null,
        content: 'Ana',
        spaceId: SEED_IDS.SPACE_PERSONAL,
      })
      await ipc(page, 'create_property_def', {
        spaceId: SEED_IDS.SPACE_PERSONAL,
        key: 'mentor',
        valueType: 'ref',
        options: null,
        multiple: false,
      })
      await ipc(page, 'set_property', {
        blockId: review.id,
        key: 'mentor',
        value: {
          value_text: null,
          value_num: null,
          value_date: null,
          value_ref: person,
          value_bool: null,
        },
      })
      await ipc(page, 'move_blocks_to_space', {
        blockIds: [person],
        spaceId: SEED_IDS.SPACE_WORK,
        acknowledgedLoss: null,
      })
      await pickJournalTemplate(page, 'Meeting Notes Template')

      await navigateToView(page, 'Journal')
      await page.getByRole('button', { name: 'Next day' }).click()
      await page.getByRole('button', { name: 'Add your first block' }).click()

      await expect(page.getByText('Left out “mentor: Ana” from the template')).toBeVisible()
      await expect(
        page.locator('[data-testid="sortable-block"]', { hasText: 'Review' }),
      ).toBeVisible()
    },
  )
})

/**
 * With a journal template, today is not created on arrival: the journal shows the
 * template and creates the day once the user starts writing in it. The Work space
 * has no page for today in the seed.
 */
test.describe('An untouched templated day stays unsaved @editor @journal', () => {
  test('today shows the template, and becomes a page only once written in', async ({ page }) => {
    await waitForBoot(page)
    const scope = { kind: 'active', space_id: SEED_IDS.SPACE_WORK }
    const template = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Work day template',
      spaceId: SEED_IDS.SPACE_WORK,
    })
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: 'Standup notes',
      parentId: template,
      index: null,
      scope,
      blockId: null,
    })
    await ipc(page, 'set_property', {
      blockId: template,
      key: 'journal-template',
      value: {
        value_text: 'true',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
    const today = await page.evaluate(() => {
      const d = new Date()
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    })
    const todayPage = () =>
      ipc<{ id: string } | null>(page, 'get_journal_page_by_date', { date: today, scope })

    await switchToSpace(page, 'Work')
    await navigateToView(page, 'Journal')
    const preview = page.getByTestId('journal-template-preview')
    await expect(preview).toContainText('Standup notes')
    expect(await todayPage()).toBeNull()

    // Leaving and coming back does not create it either.
    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')
    await expect(preview).toContainText('Standup notes')
    expect(await todayPage()).toBeNull()

    await preview.click()
    const editor = page.locator('[data-testid="block-editor"]')
    await expect(editor).toContainText('Standup notes')
    await expect(editor.locator('[contenteditable="true"]')).toBeFocused()
    await page.keyboard.press('End')
    await page.keyboard.type(' with Ana')
    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')
    await expect(
      page.locator('[data-testid="sortable-block"]', { hasText: 'Standup notes with Ana' }),
    ).toBeVisible()

    const dayPage = await todayPage()
    expect(dayPage).not.toBeNull()
    const { blocks } = await ipc<{ blocks: Array<{ content: string | null }> }>(
      page,
      'load_page_subtree',
      { rootBlockId: dayPage?.id, scope },
    )
    expect(blocks.map((b) => b.content)).toEqual(['Standup notes with Ana'])
  })
})

/** Make a journal template page of `contents` in the Work space, which has no page for today. */
async function seedWorkDayTemplate(page: Page, contents: string[]): Promise<string[]> {
  const template = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: 'Work day template',
    spaceId: SEED_IDS.SPACE_WORK,
  })
  await ipc(page, 'set_property', {
    blockId: template,
    key: 'journal-template',
    value: {
      value_text: 'true',
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
    },
  })
  const ids: string[] = []
  for (const content of contents) {
    const { id } = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: template,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_WORK },
      blockId: null,
    })
    ids.push(id)
  }
  return ids
}

test.describe('A journal template in use @editor @journal', () => {
  test('a new day opens with the caret where the template says {{cursor}}', async ({ page }) => {
    await waitForBoot(page)
    await seedWorkDayTemplate(page, ['## Plan', '', '## Notes', '{{cursor}}', '## Tomorrow'])
    await switchToSpace(page, 'Work')
    await navigateToView(page, 'Journal')
    await page.getByTestId('journal-template-preview').click()
    await expect(page.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
    await page.keyboard.type('Sowed the beans')
    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')
    await expect(page.locator('[data-testid="sortable-block"]')).toContainText([
      'Plan',
      '',
      'Notes',
      'Sowed the beans',
      'Tomorrow',
    ])
  })

  test('the Agenda leaves out the tasks written in it', async ({ page }) => {
    await waitForBoot(page)
    const ids = await seedWorkDayTemplate(page, ['Water the beds'])
    await ipc(page, 'set_todo_state', { blockId: ids[0], state: 'TODO' })
    const own = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Kitchen garden',
      spaceId: SEED_IDS.SPACE_WORK,
    })
    const task = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content: 'Order seed potatoes',
      parentId: own,
      index: null,
      scope: { kind: 'active', space_id: SEED_IDS.SPACE_WORK },
      blockId: null,
    })
    await ipc(page, 'set_todo_state', { blockId: task.id, state: 'TODO' })

    await switchToSpace(page, 'Work')
    await navigateToView(page, 'Agenda')
    const main = page.locator('#main-content')
    await expect(main.getByText('Order seed potatoes')).toBeVisible()
    await expect(main.getByText('Water the beds')).toHaveCount(0)
  })
})

/**
 * The backend copies the journal template under a day as it creates it, and expands the
 * template's variables against that day, not the clock (`expand_journal_template_variables`).
 * A day other than today is what tells "the day" from "now".
 */
test.describe('Journal template variables (#5735) @editor @journal', () => {
  test('a past day expands the template variables for that day, not for today', async ({
    page,
  }) => {
    await waitForBoot(page)
    const scope = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
    const template = await ipc<string>(page, 'create_page_in_space', {
      parentId: null,
      content: 'Variables template',
      spaceId: SEED_IDS.SPACE_PERSONAL,
    })
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: 'jvar <% weekday %> <% date+1 %> <% today:EEEE, MMMM d, yyyy %>',
      parentId: template,
      index: null,
      scope,
      blockId: null,
    })
    await ipc(page, 'set_property', {
      blockId: template,
      key: 'journal-template',
      value: {
        value_text: 'true',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    })
    // Yesterday by the real clock, which the backend reads too; the names in the app's English.
    const { iso, nextIso, weekday, long } = await page.evaluate(() => {
      const isoOf = (d: Date) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      const day = new Date()
      day.setDate(day.getDate() - 1)
      const next = new Date(day)
      next.setDate(next.getDate() + 1)
      return {
        iso: isoOf(day),
        nextIso: isoOf(next),
        weekday: day.toLocaleDateString('en-US', { weekday: 'long' }),
        long: `${day.toLocaleDateString('en-US', { weekday: 'long' })}, ${day.toLocaleDateString('en-US', { month: 'long' })} ${day.getDate()}, ${day.getFullYear()}`,
      }
    })
    const expected = `jvar ${weekday} ${nextIso} ${long}`

    await navigateToView(page, 'Journal')
    await page.getByRole('button', { name: 'Previous day' }).click()
    await page.getByRole('button', { name: 'Add your first block' }).click()
    await expect(page.locator('[data-testid="block-editor"]')).toContainText(expected)

    const dayPage = await ipc<{ id: string } | null>(page, 'get_journal_page_by_date', {
      date: iso,
      scope,
    })
    expect(dayPage).not.toBeNull()
    const { blocks } = await ipc<{ blocks: Array<{ content: string | null }> }>(
      page,
      'load_page_subtree',
      { rootBlockId: dayPage?.id, scope },
    )
    expect(blocks.map((b) => b.content)).toContain(expected)
  })
})

test.describe('The recording placeholder @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('/template leaves out a `<% recording %>` block', async ({ page }) => {
    const scope = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: '<% recording %>',
      parentId: SEED_IDS.PAGE_TMPL_MEETING,
      index: null,
      scope,
      blockId: null,
    })

    await openPage(page, 'Getting Started')
    await focusBlock(page)
    const dialog = await openTemplatePicker(page)
    await dialog.getByText('Meeting Notes Template').click()
    await expect(page.getByText('Template inserted')).toBeVisible({ timeout: 5000 })

    await navigateToView(page, 'Pages')
    await openPage(page, 'Getting Started')
    const { blocks } = await ipc<{ blocks: Array<{ content: string | null }> }>(
      page,
      'load_page_subtree',
      { rootBlockId: SEED_IDS.PAGE_GETTING_STARTED, scope },
    )
    const contents = blocks.map((b) => b.content)
    expect(contents).toContain('## Attendees')
    expect(contents).not.toContain('<% recording %>')
  })
})

test.describe('The recording placeholder in a journal day @editor @pages @journal', () => {
  const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
  const UNDER = 'Under the placeholder'

  interface Row {
    id: string
    parent_id: string | null
    content: string | null
  }

  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a new day leaves out a `<% recording %>` block and keeps its child in its place', async ({
    page,
  }) => {
    const placeholder = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content: '<% Recording %>',
      parentId: SEED_IDS.PAGE_TMPL_MEETING,
      index: null,
      scope: SCOPE,
      blockId: null,
    })
    await ipc(page, 'create_block', {
      blockType: 'content',
      content: UNDER,
      parentId: placeholder.id,
      index: null,
      scope: SCOPE,
      blockId: null,
    })

    await pickJournalTemplate(page, 'Meeting Notes Template')

    await navigateToView(page, 'Journal')
    await page.getByRole('button', { name: 'Next day' }).click()
    await page.getByRole('button', { name: 'Add your first block' }).click()
    await expect(page.locator('[data-testid="sortable-block"]', { hasText: UNDER })).toBeVisible()

    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')
    const tomorrow = await page.evaluate(() => {
      const d = new Date()
      d.setDate(d.getDate() + 1)
      const mm = String(d.getMonth() + 1).padStart(2, '0')
      const dd = String(d.getDate()).padStart(2, '0')
      return `${d.getFullYear()}-${mm}-${dd}`
    })
    const dayPage = await ipc<Row | null>(page, 'get_journal_page_by_date', {
      date: tomorrow,
      scope: SCOPE,
    })
    const { blocks } = await ipc<{ blocks: Row[] }>(page, 'load_page_subtree', {
      rootBlockId: dayPage?.id,
      scope: SCOPE,
    })
    expect(blocks.map((b) => b.content)).not.toContain('<% Recording %>')
    expect(blocks.find((b) => b.content === UNDER)?.parent_id).toBe(dayPage?.id)
  })
})
