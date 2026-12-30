// @real-backend
import { devices } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  createPageFromPagesView,
  deleteBlockViaContextMenu,
  expect,
  focusBlockById,
  ipc,
  navigateToView,
  openPage,
  openPageMobile,
  pauseClock,
  reopenPage,
  replaceEditorText,
  saveBlock,
  test,
  waitForBoot,
} from './helpers'

const SEED_GS_1 = SEED_IDS.BLOCK_GS_1
const SEED_GS_2 = SEED_IDS.BLOCK_GS_2
const SEED_GS_3 = SEED_IDS.BLOCK_GS_3
const SEED_GS_4 = SEED_IDS.BLOCK_GS_4

/**
 * Editor lifecycle: CRUD operations, navigation, persistence.
 * All block operations use the "Getting Started" seed page.
 *
 * Key selectors:
 * Static blocks: `[data-testid="block-static"]` div (passive container after no role/aria-label)
 * - TipTap editor: `[role="textbox"][aria-label="Block editor"]` (contenteditable)
 * - Sortable wrapper: `[data-testid="sortable-block"]`
 * - Enter saves; Escape saves and selects the block.
 */

async function openGettingStarted(page: import('@playwright/test').Page) {
  await page
    .locator('[data-slot="sidebar"]')
    .getByRole('button', { name: 'Pages', exact: true })
    .click()
  // Scope to the page list so we don't match the page-title textbox or a
  // block-link-chip that also renders "Getting Started" (strict-mode
  // Violation under parallel load — flake, session 679).
  await page.locator('[data-page-item]').filter({ hasText: 'Getting Started' }).first().click()
  await expect(page.locator('[aria-label="Page title"]')).toBeVisible({ timeout: 5000 })
  // The title shows before the blocks arrive: a count taken then reads 0.
  await expect(page.locator('[data-testid="sortable-block"]').first()).toBeVisible()
}

/**
 * Answer each `edit_block` only once a page read has returned its block, so that read predates
 * the edit: a reopened page then shows the edit only if it reads again after it lands.
 */
async function holdEditsUntilBlockReread(page: import('@playwright/test').Page): Promise<void> {
  await page.evaluate(() => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> }
      }
    ).__TAURI_INTERNALS__
    const invoke = internals.invoke.bind(internals)
    const waiting = new Map<string, () => void>()
    internals.invoke = async (cmd, ...rest) => {
      if (cmd === 'edit_block') {
        const { blockId } = rest[0] as { blockId: string }
        await new Promise<void>((resolve) => waiting.set(blockId, resolve))
        return invoke(cmd, ...rest)
      }
      const answer = await invoke(cmd, ...rest)
      if (cmd === 'load_page_subtree') {
        for (const { id } of (answer as { blocks: Array<{ id: string }> }).blocks) {
          waiting.get(id)?.()
          waiting.delete(id)
        }
      }
      return answer
    }
  })
}

/** Hold every `create_block` from here on; the function returned lets them go and waits for their answers. */
async function holdCreates(page: import('@playwright/test').Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const held = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> }
      __letCreatesGo: () => Promise<unknown>
    }
    const invoke = held.__TAURI_INTERNALS__.invoke.bind(held.__TAURI_INTERNALS__)
    let letGo = () => {}
    const released = new Promise<void>((resolve) => {
      letGo = resolve
    })
    const answers: Promise<unknown>[] = []
    held.__TAURI_INTERNALS__.invoke = (cmd, ...rest) => {
      if (cmd !== 'create_block') return invoke(cmd, ...rest)
      const answer = released.then(() => invoke(cmd, ...rest))
      answers.push(answer)
      return answer
    }
    held.__letCreatesGo = () => {
      letGo()
      return Promise.all(answers)
    }
  })
  return () =>
    page.evaluate(async () => {
      await (window as unknown as { __letCreatesGo: () => Promise<unknown> }).__letCreatesGo()
    })
}

/** Click "Add block", wait for the TipTap editor to appear, type text, press Enter to save. */
async function addBlock(page: import('@playwright/test').Page, text: string) {
  await page.getByRole('button', { name: /add block/i }).click()
  const editor = page.getByRole('textbox', { name: 'Block editor' })
  await expect(editor).toBeVisible({ timeout: 5000 })
  await editor.pressSequentially(text, { delay: 30 })
  await editor.press('Enter')
  // Wait for the static block with the new text to appear
  await expect(page.getByText(text)).toBeVisible()
  // Enter saves the just-typed block AND opens a fresh empty sibling
  // editor (`use-block-keyboard.ts` "Enter: save + create new sibling"). The
  // tests care about the content block only; dismiss the empty sibling with
  // Escape so it doesn't count toward the sortable-block total.
  const freshEditor = page.getByRole('textbox', { name: 'Block editor' })
  if (await freshEditor.isVisible().catch(() => false)) {
    await freshEditor.press('Escape')
  }
}

test.describe('Editor lifecycle @editor @mobile @journal @pages', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
  })

  test('Getting Started page loads with seed blocks', async ({ page }) => {
    await openGettingStarted(page)
    // Seed page has blocks — verify at least one is visible
    await expect(page.locator('[data-testid="sortable-block"]').first()).toBeVisible()
  })

  test('creates a block via the Add block button', async ({ page }) => {
    await openGettingStarted(page)
    const initialCount = await page.locator('[data-testid="sortable-block"]').count()

    await addBlock(page, 'Hello from E2E')

    // Verify block count increased
    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(initialCount + 1)
    await expect(page.getByText('Hello from E2E')).toBeVisible()
  })

  test('creates multiple blocks', async ({ page }) => {
    await openGettingStarted(page)
    const initialCount = await page.locator('[data-testid="sortable-block"]').count()

    await addBlock(page, 'Block A')
    await addBlock(page, 'Block B')

    await expect(page.locator('[data-testid="sortable-block"]')).toHaveCount(initialCount + 2)
    await expect(page.getByText('Block A')).toBeVisible()
    await expect(page.getByText('Block B')).toBeVisible()
  })

  test('a new line left and gone back to keeps its words when its create is answered late', async ({
    page,
  }) => {
    await openGettingStarted(page)
    const rows = page.locator('[data-testid="sortable-block"]')
    const initialCount = await rows.count()
    const letCreatesGo = await holdCreates(page)
    const addButton = page.getByRole('button', { name: /add block/i })
    const editor = page.getByRole('textbox', { name: 'Block editor' })

    await addButton.click()
    await editor.press('Escape')
    await expect(editor).toHaveCount(0)
    // Back into the same line, which is still blank.
    await addButton.click()
    await editor.pressSequentially('typed before the answer')
    await letCreatesGo()
    await editor.press('Escape')

    await expect(rows).toHaveCount(initialCount + 1)
    await reopenPage(page, 'Getting Started')
    await expect(page.getByText('typed before the answer')).toBeVisible()
  })

  test('clicks a block to edit it inline', async ({ page }) => {
    await openGettingStarted(page)

    // Click the first seed block to focus it. Static blocks are passive
    // Div containers, located via data-testid.
    const firstBlock = page.locator('[data-testid="block-static"]').first()
    const originalText = (await firstBlock.textContent())?.trim()
    if (!originalText) throw new Error('seed block had no text content')
    await firstBlock.click()

    // TipTap editor should appear
    const editor = page.getByRole('textbox', { name: 'Block editor' })
    await expect(editor).toBeVisible()

    // Escape leaves the block without changing it
    await editor.press('Escape')
    await expect(page.getByText(originalText)).toBeVisible()
  })

  test('a click on a lower block while editing moves the editor there and saves', async ({
    page,
  }) => {
    await openGettingStarted(page)
    const statics = page.locator('[data-testid="block-static"]')
    const lastId = await statics.last().getAttribute('data-block-id')
    await statics.first().click()
    const editor = page.getByRole('textbox', { name: 'Block editor' })
    await expect(editor).toBeFocused()
    await page.keyboard.press('Control+a')
    await page.keyboard.type('edited before moving')
    await expect(editor).toHaveText('edited before moving')

    // The press must not collapse the edited block before the release, or the
    // rows below move up under the pointer and the click is lost.
    await statics.last().click()

    await expect(
      page.locator(`[data-testid="block-editor"][data-block-id="${lastId}"]`),
    ).toBeVisible()
    await expect(statics.first()).toHaveText('edited before moving')
    // The moved editor keeps keyboard focus: typing lands in the clicked block.
    await page.keyboard.press('Control+a')
    await page.keyboard.type('typed after moving')
    await expect(editor).toHaveText('typed after moving')
  })

  // The press blurs the editor; had its block left edit mode then, the rows
  // below would move up by the toolbar's height before the release.
  for (const chip of [
    {
      kind: 'link',
      edited: SEED_GS_1,
      below: SEED_GS_2,
      testId: 'block-link-chip',
      to: 'Quick Notes',
    },
    { kind: 'tag', edited: SEED_GS_3, below: SEED_GS_4, testId: 'tag-ref-chip', to: 'work' },
  ]) {
    test(`a click on a ${chip.kind} chip in the block below the edited one follows it`, async ({
      page,
    }) => {
      await openGettingStarted(page)
      await focusBlockById(page, chip.edited)
      await replaceEditorText(page, 'saved before following')
      await expect(page.getByTestId('formatting-toolbar')).toBeVisible()

      await page
        .locator(`[data-testid="block-static"][data-block-id="${chip.below}"]`)
        .getByTestId(chip.testId)
        .filter({ hasText: chip.to })
        .click()

      await expect(page.locator('[aria-label="Page title"]')).toHaveText(chip.to)
      await openGettingStarted(page)
      await expect(
        page.locator(`[data-testid="block-static"][data-block-id="${chip.edited}"]`),
      ).toHaveText('saved before following')
    })
  }

  test('deletes a block via the delete button', async ({ page }) => {
    await openGettingStarted(page)

    // Create a block to delete
    await addBlock(page, 'Delete me')

    // Delete the block via the context menu
    const block = page.locator('[data-testid="sortable-block"]').filter({ hasText: 'Delete me' })
    await deleteBlockViaContextMenu(page, block)

    // Verify block is gone
    await expect(page.getByText('Delete me')).not.toBeVisible()
  })

  test('navigates between views', async ({ page }) => {
    // Use the dedicated `header-label` testid (the App.tsx shell header)
    // so the assertions are unambiguous — TrashView, SettingsView, and
    // friends now render their own `<header>` via `FeaturePageHeader`,
    // which made the previous `locator('header').getByText(...)` race
    // against an `<h1>` carrying the same text inside a sibling `<header>`.
    const headerLabel = page.getByTestId('header-label')

    // Navigate to Tags
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Tags', exact: true })
      .click()
    await expect(headerLabel).toHaveText('Tags')

    // Navigate to Trash (sidebar)
    await navigateToView(page, 'Trash')
    await expect(headerLabel).toHaveText('Trash')

    // Navigate to Status (a Settings tab)
    await navigateToView(page, 'Status')
    await expect(headerLabel).toHaveText('Settings')
    await expect(page.getByTestId('settings-panel-status')).toBeVisible()

    // (Conflicts nav-item removed in Session 700 / Phase 5.)

    // Navigate back to Journal (no header label — has mode tabs instead)
    await page.getByRole('button', { name: 'Journal', exact: true }).click()
    await expect(page.getByRole('tab', { name: /daily/i })).toBeVisible()
  })

  test('pages view allows creating a new page', async ({ page }) => {
    await page
      .locator('[data-slot="sidebar"]')
      .getByRole('button', { name: 'Pages', exact: true })
      .click()
    await expect(page.getByTestId('header-label')).toHaveText('Pages')

    // The New page dialog creates the page and opens it.
    await createPageFromPagesView(page, 'E2E Test Page')
  })

  test('blocks persist within the same page session', async ({ page }) => {
    await openGettingStarted(page)

    await addBlock(page, 'Persistent block')

    // Navigate away and back
    await page.getByRole('button', { name: 'Journal', exact: true }).click()
    await expect(page.getByRole('tab', { name: /daily/i })).toBeVisible()

    await openGettingStarted(page)

    // Block should still be there (mock state persists within session)
    await expect(page.getByText('Persistent block')).toBeVisible()
  })

  test('an edit still saving as its page reopens shows once saved', async ({ page }) => {
    const text = 'saved after the page reopened'
    await openGettingStarted(page)
    await focusBlockById(page, SEED_GS_1)
    await replaceEditorText(page, text)
    await holdEditsUntilBlockReread(page)
    await saveBlock(page, 'Escape')
    await reopenPage(page, 'Getting Started')

    await expect(
      page.locator(`[data-block-id="${SEED_GS_1}"] [data-testid="block-static"]`),
    ).toHaveText(text)
    expect(
      (await ipc<{ content: string }>(page, 'get_block', { blockId: SEED_GS_1 })).content,
    ).toBe(text)
  })

  // A new page's first block is blank, so the leave writes it through the blur's early persist.
  test("a new page's first block still saving as the page reopens shows once saved", async ({
    page,
  }) => {
    const title = 'Saved after reopening'
    const text = 'typed into the first block'
    await navigateToView(page, 'Pages')
    await createPageFromPagesView(page, title)
    await page.keyboard.type(text)
    const editor = page.getByRole('textbox', { name: 'Block editor' })
    await expect(editor).toHaveText(text)
    await holdEditsUntilBlockReread(page)
    await navigateToView(page, 'Journal')
    await expect(page.getByRole('tab', { name: /daily/i })).toBeVisible()
    await openPage(page, title)

    await expect(page.locator('[data-testid="block-static"]')).toHaveText([text])
  })

  // A day's block survives the Journal unmounting, whether Enter committed it
  // or the sidebar click left it mid-typing (the blur saves it, then drops the draft).
  test('a journal day keeps a committed block and one left mid-typing across a view teardown', async ({
    page,
  }) => {
    const committed = 'committed on the day'
    const typed = 'typed and left by the sidebar'
    const day = page.locator('[data-testid="block-static"]')
    const editor = page.getByRole('textbox', { name: 'Block editor' })
    await page.getByRole('button', { name: 'Add block', exact: true }).click()
    await expect(editor).toBeFocused()
    await page.keyboard.insertText(committed)
    await page.keyboard.press('Enter')
    await expect(day.filter({ hasText: committed })).toBeVisible()
    await expect(editor).toHaveText('')
    await page.keyboard.insertText(typed)
    await expect(editor).toHaveText(typed)

    // No Enter, no Escape: the sidebar click is the only exit. Settings shares
    // no tree with the Journal, which re-reads the day on its return.
    await navigateToView(page, 'Settings')
    await expect(page.getByTestId('header-label')).toHaveText('Settings')
    await navigateToView(page, 'Journal')
    await expect(day.filter({ hasText: committed })).toHaveCount(1)
    await expect(day.filter({ hasText: typed })).toHaveCount(1)
  })

  test('handles special characters in block content', async ({ page }) => {
    await openGettingStarted(page)

    await addBlock(page, 'Special: & "quotes" \'apos\'')

    await expect(page.getByText('Special: & "quotes" \'apos\'')).toBeVisible()
  })

  // A reload reseeds the mock; the bridge's vault keeps the block.
  test('mock resets on page reload (test isolation) @mock-only', async ({ page }) => {
    await openGettingStarted(page)

    await addBlock(page, 'Session block')

    // Reload the page — mock state resets.
    // Under heavy parallel load the dev server can still be serving stale
    // bundles when reload resolves; wait for the network to settle so the
    // App shell is fully hydrated before asserting (flake).
    await page.reload()
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible({
      timeout: 10000,
    })

    // Navigate back to Getting Started
    await openGettingStarted(page)

    // The seed blocks are back, and the session block is gone (mock reset).
    await expect(page.locator('[data-testid="sortable-block"]').first()).toBeVisible()
    await expect(page.getByText('Session block')).not.toBeVisible()
  })
})

// A mouse press that blurs the editor keeps its block in edit mode until the
// press ends, so the click lands where it was pressed; a key leaves at
// once.
test.describe('Editor blur by a press or a key @editor @mobile @journal', () => {
  const editorRow = (page: import('@playwright/test').Page) =>
    page.locator('[data-testid="block-editor"]')
  const staticRow = (page: import('@playwright/test').Page, blockId: string) =>
    page.locator(`[data-testid="block-static"][data-block-id="${blockId}"]`)

  test.beforeEach(async ({ page }) => {
    // Tab moves focus instead of indenting, so it can leave the editor.
    await page.addInitScript(() => localStorage.setItem('agaric-tab-indents-blocks', 'false'))
    await waitForBoot(page)
  })

  test('Tab leaves the editor at once, and the edit is saved', async ({ page }) => {
    await openGettingStarted(page)
    await focusBlockById(page, SEED_GS_1)
    await replaceEditorText(page, 'left by Tab')

    await page.keyboard.press('Tab')

    await expect(editorRow(page)).toHaveCount(0)
    await openGettingStarted(page)
    await expect(staticRow(page, SEED_GS_1)).toHaveText('left by Tab')
  })

  test('a drag-select from inside the editor that ends above the blocks keeps the editor', async ({
    page,
  }) => {
    await openGettingStarted(page)
    const editor = await focusBlockById(page, SEED_GS_1)
    await replaceEditorText(page, 'selected by dragging')
    const from = await editor.boundingBox()
    const to = await page.locator('[aria-label="Page title"]').boundingBox()
    if (!from || !to) throw new Error('no layout box')

    // From past the last character to the title: the whole text. Over another block it is that
    // block's too, and the editor closes (`copy-blocks.spec.ts`).
    await page.mouse.move(from.x + from.width - 10, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + 2, to.y + to.height / 2, { steps: 5 })
    await page.mouse.up()

    await expect(editor).toBeFocused()
    await page.keyboard.insertText('replaced')
    await expect(editor).toHaveText('replaced')
    // The press ended with the release: a key still leaves at once.
    await page.keyboard.press('Tab')
    await expect(editorRow(page)).toHaveCount(0)
    await expect(staticRow(page, SEED_GS_1)).toHaveText('replaced')
  })

  test('a press released outside the window ends the edit', async ({ page }) => {
    await openGettingStarted(page)
    await focusBlockById(page, SEED_GS_1)
    await replaceEditorText(page, 'released outside')
    const chip = await staticRow(page, SEED_GS_2).getByTestId('block-link-chip').boundingBox()
    if (!chip) throw new Error('no layout box')

    await page.mouse.move(chip.x + chip.width / 2, chip.y + chip.height / 2)
    await page.mouse.down()
    await expect(editorRow(page)).toHaveCount(1)
    await page.mouse.move(-20, -20, { steps: 3 })
    await page.mouse.up()

    await expect(editorRow(page)).toHaveCount(0)
    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Getting Started')
    await expect(staticRow(page, SEED_GS_1)).toHaveText('released outside')
  })

  test('a click on a block in another journal day moves the editor there, and typing lands', async ({
    page,
  }) => {
    await page.getByRole('tab', { name: 'Weekly view' }).click()
    const emptyDays = page.locator('section[id^="journal-"]', { hasText: 'Nothing written on' })
    const [upperId, lowerId] = await Promise.all([
      emptyDays.nth(0).getAttribute('id'),
      emptyDays.nth(1).getAttribute('id'),
    ])
    const upper = page.locator(`section[id="${upperId}"]`)
    const lower = page.locator(`section[id="${lowerId}"]`)

    await lower.getByRole('button', { name: 'Add block', exact: true }).click()
    await expect(lower.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
    await page.keyboard.insertText('lower day')
    await page.keyboard.press('Escape')
    const lowerBlock = lower.locator('[data-testid="block-static"]')
    await expect(lowerBlock).toHaveText('lower day')

    await upper.scrollIntoViewIfNeeded()
    await upper.getByRole('button', { name: 'Add block', exact: true }).click()
    await expect(upper.getByRole('textbox', { name: 'Block editor' })).toBeFocused()
    await page.keyboard.insertText('upper day')
    await expect(page.getByTestId('formatting-toolbar')).toBeVisible()

    await lowerBlock.click()

    const lowerEditor = lower.getByRole('textbox', { name: 'Block editor' })
    await expect(lowerEditor).toBeFocused()
    await replaceEditorText(page, 'typed after moving')
    await expect(lowerEditor).toHaveText('typed after moving')
    // On a Tuesday today's section lies between the two, and a block scrolled away draws no text.
    await upper.scrollIntoViewIfNeeded()
    await expect(upper.locator('[data-testid="block-static"]')).toHaveText('upper day')
    await page.keyboard.press('Escape')
    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: 'Weekly view' }).click()
    await lower.scrollIntoViewIfNeeded()
    await expect(lower.locator('[data-testid="block-static"]')).toHaveText('typed after moving')
    await upper.scrollIntoViewIfNeeded()
    await expect(upper.locator('[data-testid="block-static"]')).toHaveText('upper day')
  })
})

const { defaultBrowserType: _, ...pixel7 } = devices['Pixel 7']

// A write of the block that the editor's baseline did not follow: the next commit, sent from the
// older baseline, is replayed on the text that write stored, and the backend keeps both.
test.describe('A save behind the editor leaves its text written once @editor', () => {
  const editorRow = '[data-testid="block-editor"]'
  const stored = async (page: import('@playwright/test').Page, blockId: string) =>
    (await ipc<{ content: string }>(page, 'get_block', { blockId })).content
  const setVisibility = (page: import('@playwright/test').Page, state: 'hidden' | 'visible') =>
    page.evaluate((s) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s })
      document.dispatchEvent(new Event('visibilitychange'))
    }, state)

  test('a window switch with the tag picker open on a new block, then a pick', async ({ page }) => {
    const tagged = /^call #\[[0-9A-Z]{26}\] ?$/
    await waitForBoot(page)
    await openGettingStarted(page)
    await page.getByRole('button', { name: /add block/i }).click()
    const editor = page.locator(`${editorRow} [contenteditable="true"]`)
    await expect(editor).toBeFocused()
    const blockId = (await page.locator(editorRow).getAttribute('data-block-id')) as string
    await editor.pressSequentially('call #wor', { delay: 30 })
    await expect(page.getByRole('option', { name: /work/ })).toBeVisible()

    // The window loses the focus with the picker open: the new block's text is saved.
    await editor.evaluate((el) => (el as HTMLElement).blur())
    await expect.poll(() => stored(page, blockId)).toBe('call #wor')
    await editor.focus()
    await page.keyboard.press('Enter')
    await expect(editor.getByTestId('tag-ref-chip')).toHaveText('work')

    // The pick's own save, once typing pauses.
    await expect.poll(() => stored(page, blockId), { timeout: 8000 }).toMatch(tagged)
    await page.keyboard.press('Escape')
    await openGettingStarted(page)
    expect(await stored(page, blockId)).toMatch(tagged)
  })

  /** The first `edit_block` is written at once, and answers when the function returned is called. */
  async function holdFirstEdit(
    page: import('@playwright/test').Page,
  ): Promise<() => Promise<void>> {
    await page.evaluate(() => {
      type Invoke = (cmd: string, args?: unknown, options?: unknown) => Promise<unknown>
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: Invoke }
        __answerFirst: () => void
      }
      const { invoke } = w.__TAURI_INTERNALS__
      const answered = new Promise<void>((resolve) => {
        w.__answerFirst = resolve
      })
      w.__TAURI_INTERNALS__.invoke = async (cmd, args, options) => {
        const answer = await invoke(cmd, args, options)
        if (cmd === 'edit_block') await answered
        return answer
      }
    })
    return () =>
      page.evaluate(() => (window as unknown as { __answerFirst: () => void }).__answerFirst())
  }

  test('typing saved while the first save of a new block is unanswered', async ({ page }) => {
    await page.clock.install()
    await waitForBoot(page)
    await openGettingStarted(page)
    await page.getByRole('button', { name: /add block/i }).click()
    const editor = page.locator(`${editorRow} [contenteditable="true"]`)
    await expect(editor).toBeFocused()
    const blockId = (await page.locator(editorRow).getAttribute('data-block-id')) as string
    const answer = await holdFirstEdit(page)
    await pauseClock(page)
    await editor.pressSequentially('ab')
    // The link dialog takes the focus: the new block's text is saved, its editor stays.
    await page.keyboard.press('ControlOrMeta+a')
    await page.clock.runFor(300)
    await page.getByRole('button', { name: 'External link' }).click()
    await expect.poll(() => stored(page, blockId)).toBe('ab')
    await page.keyboard.press('Escape')
    await page.clock.runFor(300)
    await expect(editor).toBeFocused()
    await page.keyboard.press('End')
    await page.keyboard.type('c')
    // The idle save of `abc`, which waits for the first one's answer.
    await page.clock.runFor(700)
    await answer()
    await expect.poll(() => stored(page, blockId)).toBe('abc')

    await page.keyboard.type('d')
    await expect(editor).toHaveText('abcd')
    await page.keyboard.press('Escape')
    await expect.poll(() => stored(page, blockId)).toMatch(/d$/)
    await openGettingStarted(page)
    expect(await stored(page, blockId)).toBe('abcd')
  })

  test('typing saved by a dialog while the idle save of a new block is unanswered', async ({
    page,
  }) => {
    await page.clock.install()
    await waitForBoot(page)
    await openGettingStarted(page)
    await page.getByRole('button', { name: /add block/i }).click()
    const editor = page.locator(`${editorRow} [contenteditable="true"]`)
    await expect(editor).toBeFocused()
    const blockId = (await page.locator(editorRow).getAttribute('data-block-id')) as string
    const answer = await holdFirstEdit(page)
    await pauseClock(page)
    await editor.pressSequentially('ab')
    await page.clock.runFor(700)
    await expect.poll(() => stored(page, blockId)).toBe('ab')
    // The link dialog opens and closes before typing pauses, so no idle save follows its own.
    await page.keyboard.type('c')
    await page.keyboard.press('ControlOrMeta+a')
    await page.clock.runFor(300)
    await page.getByRole('button', { name: 'External link' }).click()
    await answer()
    await expect.poll(() => stored(page, blockId)).toBe('abc')
    await page.keyboard.press('Escape')
    await page.clock.runFor(200)
    await expect(editor).toBeFocused()
    await page.keyboard.press('End')
    await page.keyboard.type('d')
    await expect(editor).toHaveText('abcd')
    await page.keyboard.press('Escape')
    await expect.poll(() => stored(page, blockId)).toMatch(/d$/)
    await openGettingStarted(page)
    expect(await stored(page, blockId)).toBe('abcd')
  })

  test('the window hidden in the middle of typing keeps a draft, and typing goes on from it', async ({
    page,
  }) => {
    await page.clock.install()
    await waitForBoot(page)
    await ipc(page, 'edit_block', { blockId: SEED_GS_1, toText: 'note' })
    await openGettingStarted(page)
    const editor = await focusBlockById(page, SEED_GS_1)
    await editor.press('End')
    await pauseClock(page)
    // A key every 600 ms: the text's own save (700 ms idle) never runs, and past 5 s of that the
    // draft row is written.
    for (const key of ' typed on') {
      await page.keyboard.type(key)
      await page.clock.runFor(600)
    }
    await page.keyboard.type('!')
    await page.clock.runFor(1)
    const drafts = () => ipc<Array<{ block_id: string; content: string }>>(page, 'list_drafts', {})
    await expect.poll(drafts).toEqual([expect.objectContaining({ content: 'note typed on!' })])
    await page.keyboard.type('?')

    await setVisibility(page, 'hidden')
    // What a kill in the background leaves for the next start to recover.
    await expect
      .poll(drafts)
      .toEqual([expect.objectContaining({ block_id: SEED_GS_1, content: 'note typed on!?' })])
    await setVisibility(page, 'visible')
    await page.keyboard.type('.')
    await page.clock.runFor(700)

    await expect.poll(() => stored(page, SEED_GS_1)).toBe('note typed on!?.')
    await page.keyboard.press('Escape')
    await openGettingStarted(page)
    expect(await stored(page, SEED_GS_1)).toBe('note typed on!?.')
  })
})

test.describe('Editor lifecycle on touch @editor @mobile @pages', () => {
  test.use(pixel7)

  // A one-line edit, so the edited block is as short as the editor makes it:
  // a press that blurs the editor must not resize it, or the rows below move
  // under the finger and the release lands on another element.
  async function editFirstBlockToOneLine(page: import('@playwright/test').Page) {
    await waitForBoot(page)
    await openPageMobile(page, 'Getting Started')
    await page
      .locator('[data-testid="block-static"]')
      .first()
      .tap({ position: { x: 4, y: 4 } })
    const editor = page.getByRole('textbox', { name: 'Block editor' })
    await expect(editor).toBeVisible()
    await replaceEditorText(page, 'Short')
    await expect(editor).toHaveText('Short')
    return editor
  }

  test('a tap on the block below moves the editor there and saves', async ({ page }) => {
    const editor = await editFirstBlockToOneLine(page)
    const below = page.locator('[data-testid="block-static"]').first()
    const belowId = await below.getAttribute('data-block-id')

    // Its top edge, the part a resize of the edited block would move away.
    await below.tap({ position: { x: 4, y: 4 } })

    await expect(
      page.locator(`[data-testid="block-editor"][data-block-id="${belowId}"]`),
    ).toBeVisible()
    await expect(page.locator('[data-testid="block-static"]').first()).toHaveText('Short')
    await replaceEditorText(page, 'typed after moving')
    await expect(editor).toHaveText('typed after moving')
  })

  test('a tap on a link chip in the block below follows the link', async ({ page }) => {
    await editFirstBlockToOneLine(page)
    const chip = page
      .locator('[data-testid="block-static"] [data-testid="block-link-chip"]')
      .first()
    await expect(chip).toHaveText('Quick Notes')

    // A chip press still blurs the editor, so its upper part is what a resize
    // of the edited block would move from under the finger.
    await chip.tap({ position: { x: 4, y: 2 } })

    await expect(page.locator('[aria-label="Page title"]')).toHaveText('Quick Notes')
  })
})
