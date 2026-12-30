// @real-backend
import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { runSlashCommand } from './domain'
import {
  activeSuggestionPopup,
  answerHeld,
  blurEditors,
  chooseForSelection,
  expect,
  focusBlockById,
  holdAnswer,
  ipc,
  saveBlock,
  selectedCheckboxes,
  selectEditorRange,
  test,
  waitForBoot,
} from './helpers'

/**
 * An edit that changes a block's kind is one undo step with the kind it took
 * off: Ctrl+Z after a bulleted block was made a heading or a task, or
 * a task made bulleted, brings back the text, the bullet and the task state it
 * had, and leaves the edit made before. In block mode and in page mode, each
 * checked after navigating away and back, against what the backend holds.
 * Ctrl+Z inside the editor, the editor's own history, brings the bullet back
 * too when it takes back the change that took it off.
 *
 * A task's `created_at` stamp comes and goes with its state, and a write made
 * after the change, which the page's undo stack never recorded, survives the
 * undo: the entry's refs leave it.
 */

const SCOPE = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
const EDITOR = '[data-testid="page-mode-editor"]'
const BULLET = {
  value_text: 'bullet',
  value_num: null,
  value_date: null,
  value_ref: null,
  value_bool: null,
}

interface Kind {
  text: string
  listStyle: string | null
  todo: string | null
}

/** A page of four blocks: `alpha` and `beta` bulleted, `gamma` a task, and a plain `delta`. */
async function seed(page: Page, title: string): Promise<string[]> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SCOPE.space_id,
  })
  const ids: string[] = []
  for (const content of ['alpha', 'beta', 'gamma', 'delta']) {
    const row = await ipc<{ id: string }>(page, 'create_block', {
      blockType: 'content',
      content,
      parentId: pageId,
      index: null,
      scope: SCOPE,
    })
    ids.push(row.id)
  }
  for (const id of ids.slice(0, 2)) {
    await ipc(page, 'set_property', { blockId: id, key: 'listStyle', value: BULLET })
  }
  await ipc(page, 'set_todo_state', { blockId: ids[2], state: 'TODO' })
  return ids
}

/** What the backend holds of block `blockId`'s kind: its text, list style and task state. */
async function kindOf(page: Page, blockId: string): Promise<Kind> {
  const row = await ipc<{ content: string; todo_state: string | null }>(page, 'get_block', {
    blockId,
  })
  const props = await ipc<Array<{ key: string; value_text: string | null }>>(
    page,
    'get_properties',
    { blockId },
  )
  return {
    text: row.content.trimEnd(),
    listStyle: props.find((p) => p.key === 'listStyle')?.value_text ?? null,
    todo: row.todo_state,
  }
}

/** Whether block `blockId` holds the `created_at` stamp a task state writes. */
async function stampedOf(page: Page, blockId: string): Promise<boolean> {
  const props = await ipc<Array<{ key: string }>>(page, 'get_properties', { blockId })
  return props.some((p) => p.key === 'created_at')
}

/** A write the page's undo stack never records, made after the change: its undo must leave it. */
async function laterWrite(page: Page, blockId: string): Promise<void> {
  await ipc(page, 'set_priority', { blockId, level: '2' })
}

async function priorityOf(page: Page, blockId: string): Promise<string | null> {
  return (await ipc<{ priority: string | null }>(page, 'get_block', { blockId })).priority
}

async function openViaPalette(page: Page, title: string): Promise<void> {
  await page.keyboard.press('Escape')
  await expect
    .poll(() => page.evaluate((sel) => document.activeElement?.matches(sel) ?? false, EDITOR))
    .toBe(false)
  await page.keyboard.press('Control+k')
  await page.locator('[cmdk-input]').first().fill(title)
  await page.locator('[cmdk-item]').filter({ hasText: title }).first().waitFor()
  await page.keyboard.press('Enter')
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(title)
  await expect(page.getByTestId('view-transition-wrapper')).toHaveCSS('opacity', '1')
}

async function openInPageMode(page: Page, title: string): Promise<void> {
  await openViaPalette(page, title)
  await page
    .getByRole('radiogroup', { name: 'Editing mode' })
    .getByRole('radio', { name: 'Page' })
    .click()
  await expect(page.locator(`${EDITOR} [data-page-block]`)).toHaveCount(4)
}

/** Put page mode's caret at the end of block `index`'s text. */
function caretAtEnd(page: Page, index: number): Promise<unknown> {
  return page.evaluate(
    ({ selector, i }) => {
      const { editor } = document.querySelector(selector) as HTMLElement & {
        editor: {
          state: { doc: { child: (n: number) => { nodeSize: number } } }
          commands: { setTextSelection: (pos: number) => boolean }
          view: { focus: () => void }
        }
      }
      let pos = 0
      for (let k = 0; k <= i; k += 1) pos += editor.state.doc.child(k).nodeSize
      editor.commands.setTextSelection(pos - 2)
      editor.view.focus()
      return new Promise((resolve) => setTimeout(resolve, 20))
    },
    { selector: EDITOR, i: index },
  )
}

function setMockLatency(page: Page, ms: number): Promise<void> {
  return page.evaluate((delay) => {
    ;(window as unknown as { __setMockLatency: (ms: number) => void }).__setMockLatency(delay)
  }, ms)
}

/** A page-level Ctrl+Z, with no editor focused, once it has run. */
async function pageUndo(page: Page): Promise<void> {
  await blurEditors(page)
  await page.keyboard.press('Control+z')
  await expect(page.getByLabel('Notifications alt+T').getByText(/Und(one|id)/)).toBeVisible()
}

const ALPHA: Kind = { text: 'alpha', listStyle: 'bullet', todo: null }
const BETA: Kind = { text: 'beta', listStyle: 'bullet', todo: null }
const GAMMA: Kind = { text: 'gamma', listStyle: null, todo: 'TODO' }
const DELTA: Kind = { text: 'delta typed', listStyle: null, todo: null }

test.describe('one Ctrl+Z takes back a kind change with the kind it took off @editor @pages', () => {
  test.beforeEach(async ({ page }) => {
    // Edits less than `UNDO_GROUP_WINDOW_MS` apart join one undo entry: the
    // clock steps past it, so the edit made first stays an entry of its own.
    // Each Ctrl+Z here undoes the refs that entry holds (`undo_ops`), which the
    // page groups by the browser's clock, so `page.clock` reaches the grouping
    // on the real backend too.
    await page.clock.install()
    await waitForBoot(page)
  })

  /**
   * Seed a page and open it in block mode, with `delta` edited first: the undo
   * of the kind change must leave that edit. Resolves the blocks' ids and a way
   * back to the page.
   */
  async function inBlockMode(page: Page, title: string) {
    const ids = (await seed(page, title)) as [string, string, string, string]
    await openViaPalette(page, title)
    await focusBlockById(page, ids[3])
    await page.keyboard.press('End')
    await page.keyboard.type(' typed')
    await saveBlock(page, 'Escape')
    await expect.poll(async () => (await kindOf(page, ids[3])).text).toBe('delta typed')
    await page.clock.fastForward(1000)
    const reopen = async () => {
      await openViaPalette(page, 'Getting Started')
      await openViaPalette(page, title)
    }
    return { ids, reopen }
  }

  /** `inBlockMode`, in page mode; also resolves a slash command at the end of a block. */
  async function inPageMode(page: Page, title: string) {
    const ids = (await seed(page, title)) as [string, string, string, string]
    await openInPageMode(page, title)
    await caretAtEnd(page, 3)
    await page.keyboard.type(' typed')
    await caretAtEnd(page, 0)
    await expect.poll(async () => (await kindOf(page, ids[3])).text).toBe('delta typed')
    await page.clock.fastForward(1000)
    const menu = activeSuggestionPopup(page)
    const command = async (index: number, query: string, id: string) => {
      await caretAtEnd(page, index)
      await page.keyboard.type(` /${query}`)
      await menu.locator(`#suggestion-${id}`).click()
      await expect(menu).toHaveCount(0)
    }
    const reopen = async () => {
      await openViaPalette(page, 'Getting Started')
      await openInPageMode(page, title)
    }
    return { ids, command, reopen }
  }

  test('block mode: a bullet made a heading with /h2', async ({ page }) => {
    const {
      ids: [alpha, , , delta],
      reopen,
    } = await inBlockMode(page, 'Block heading undo')
    await focusBlockById(page, alpha)
    await page.keyboard.press('End')
    await runSlashCommand(page, 'h2', 'Heading 2 — Medium heading')
    await saveBlock(page, 'Escape')
    await expect
      .poll(() => kindOf(page, alpha))
      .toEqual({ text: '## alpha', listStyle: null, todo: null })

    await pageUndo(page)
    await reopen()

    await expect.poll(() => kindOf(page, alpha)).toEqual(ALPHA)
    expect(await kindOf(page, delta)).toEqual(DELTA)
  })

  test('block mode: a bullet made code from the toolbar', async ({ page }) => {
    const {
      ids: [alpha, , , delta],
      reopen,
    } = await inBlockMode(page, 'Block code undo')
    await focusBlockById(page, alpha)
    await page.keyboard.press('End')
    await page
      .getByTestId('formatting-toolbar')
      .getByRole('button', { name: 'Turn into', exact: true })
      .click()
    await page.getByRole('menuitem', { name: 'Code block', exact: true }).click()
    // A language no built-in row has, so the picker offers it as its custom row.
    const language = page.getByRole('textbox', { name: 'Code block language' })
    await language.fill('zzlang')
    await page.getByTestId('use-custom-language').click()
    await expect(language).toHaveCount(0)
    await saveBlock(page, 'Escape')
    await expect
      .poll(() => kindOf(page, alpha))
      .toEqual({ text: '```zzlang\nalpha\n```', listStyle: null, todo: null })

    await pageUndo(page)
    await reopen()

    await expect.poll(() => kindOf(page, alpha)).toEqual(ALPHA)
    expect(await kindOf(page, delta)).toEqual(DELTA)
  })

  test('block mode: a bullet made a task', async ({ page }) => {
    const {
      ids: [, beta, , delta],
      reopen,
    } = await inBlockMode(page, 'Block task undo')
    await focusBlockById(page, beta)
    await page.keyboard.press('Control+Enter')
    await saveBlock(page, 'Escape')
    await expect
      .poll(() => kindOf(page, beta))
      .toEqual({ text: 'beta', listStyle: null, todo: 'TODO' })

    await pageUndo(page)
    await reopen()

    await expect.poll(() => kindOf(page, beta)).toEqual(BETA)
    expect(await kindOf(page, delta)).toEqual(DELTA)
  })

  test('block mode: a task made bulleted', async ({ page }) => {
    const {
      ids: [, , gamma, delta],
      reopen,
    } = await inBlockMode(page, 'Block bullet undo')
    expect(await stampedOf(page, gamma)).toBe(true)
    await focusBlockById(page, gamma)
    await runSlashCommand(page, 'bullet', 'BULLET LIST — Insert unordered list')
    await saveBlock(page, 'Escape')
    await expect
      .poll(() => kindOf(page, gamma))
      .toEqual({ text: 'gamma', listStyle: 'bullet', todo: null })
    expect(await stampedOf(page, gamma)).toBe(false)
    await laterWrite(page, gamma)

    await pageUndo(page)
    await reopen()

    await expect.poll(() => kindOf(page, gamma)).toEqual(GAMMA)
    expect(await stampedOf(page, gamma)).toBe(true)
    expect(await priorityOf(page, gamma)).toBe('2')
    expect(await kindOf(page, delta)).toEqual(DELTA)
  })

  test('block mode: a bullet made a task with /todo', async ({ page }) => {
    const {
      ids: [alpha, , , delta],
      reopen,
    } = await inBlockMode(page, 'Block todo undo')
    await focusBlockById(page, alpha)
    await page.keyboard.press('End')
    await runSlashCommand(page, 'todo', 'TODO — Mark as to-do')
    await saveBlock(page, 'Escape')
    await expect
      .poll(() => kindOf(page, alpha))
      .toEqual({ text: 'alpha', listStyle: null, todo: 'TODO' })
    expect(await stampedOf(page, alpha)).toBe(true)
    await laterWrite(page, alpha)

    await pageUndo(page)
    await reopen()

    await expect.poll(() => kindOf(page, alpha)).toEqual(ALPHA)
    expect(await stampedOf(page, alpha)).toBe(false)
    expect(await priorityOf(page, alpha)).toBe('2')
    expect(await kindOf(page, delta)).toEqual(DELTA)
  })

  test('block mode: two bullets made tasks from the batch toolbar', async ({ page }) => {
    const {
      ids: [alpha, beta, , delta],
      reopen,
    } = await inBlockMode(page, 'Block batch todo undo')
    // The Escape that saved `delta` left it selected; a second clears the selection.
    await page.keyboard.press('Escape')
    await expect(selectedCheckboxes(page)).toHaveCount(0)
    for (const id of [alpha, beta]) {
      await page
        .locator(`[data-testid="block-static"][data-block-id="${id}"]`)
        .click({ modifiers: ['Control'], position: { x: 6, y: 6 } })
    }
    const toolbar = page.getByTestId('batch-toolbar')
    await expect(toolbar).toContainText('2 selected')
    await chooseForSelection(page, 'State', 'TODO')
    for (const [id, text] of [
      [alpha, 'alpha'],
      [beta, 'beta'],
    ] as const) {
      await expect.poll(() => kindOf(page, id)).toEqual({ text, listStyle: null, todo: 'TODO' })
      expect(await stampedOf(page, id)).toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(toolbar).toHaveCount(0)
    await laterWrite(page, alpha)

    await pageUndo(page)
    await reopen()

    await expect.poll(() => kindOf(page, alpha)).toEqual(ALPHA)
    expect(await kindOf(page, beta)).toEqual(BETA)
    expect(await stampedOf(page, alpha)).toBe(false)
    expect(await stampedOf(page, beta)).toBe(false)
    expect(await priorityOf(page, alpha)).toBe('2')
    expect(await kindOf(page, delta)).toEqual(DELTA)
  })

  test('page mode: a bullet made a heading with /h2', async ({ page }) => {
    const {
      ids: [alpha, , , delta],
      command,
      reopen,
    } = await inPageMode(page, 'Page heading undo')
    await command(0, 'h2', 'h2')
    await expect
      .poll(() => kindOf(page, alpha))
      .toEqual({ text: '## alpha', listStyle: null, todo: null })

    await pageUndo(page)
    await reopen()

    await expect.poll(() => kindOf(page, alpha)).toEqual(ALPHA)
    expect(await kindOf(page, delta)).toEqual(DELTA)
  })

  test('page mode: a bullet made a task', async ({ page }) => {
    const {
      ids: [, beta, , delta],
      reopen,
    } = await inPageMode(page, 'Page task undo')
    await caretAtEnd(page, 1)
    await page.keyboard.press('Control+Enter')
    await expect
      .poll(() => kindOf(page, beta))
      .toEqual({ text: 'beta', listStyle: null, todo: 'TODO' })

    await pageUndo(page)
    await reopen()

    await expect.poll(() => kindOf(page, beta)).toEqual(BETA)
    expect(await kindOf(page, delta)).toEqual(DELTA)
  })

  // `@mock-only`: the slow write comes from the mock's `__setMockLatency`.
  test('page mode: a bullet made a task on a slow backend is still one undo step @mock-only', async ({
    page,
  }) => {
    const {
      ids: [, beta, , delta],
      reopen,
    } = await inPageMode(page, 'Page slow task undo')
    await caretAtEnd(page, 1)
    // Slower than `UNDO_GROUP_WINDOW_MS` from the task write to the list style it takes off.
    await setMockLatency(page, 300)
    await page.keyboard.press('Control+Enter')
    await expect
      .poll(() => kindOf(page, beta))
      .toEqual({ text: 'beta', listStyle: null, todo: 'TODO' })
    await setMockLatency(page, 0)

    await pageUndo(page)
    await reopen()

    await expect.poll(() => kindOf(page, beta)).toEqual(BETA)
    expect(await kindOf(page, delta)).toEqual(DELTA)
  })

  test('page mode: a task made bulleted', async ({ page }) => {
    const {
      ids: [, , gamma, delta],
      command,
      reopen,
    } = await inPageMode(page, 'Page bullet undo')
    await command(2, 'bullet', 'bullet-list')
    await expect
      .poll(() => kindOf(page, gamma))
      .toEqual({ text: 'gamma', listStyle: 'bullet', todo: null })

    await pageUndo(page)
    await reopen()

    await expect.poll(() => kindOf(page, gamma)).toEqual(GAMMA)
    expect(await kindOf(page, delta)).toEqual(DELTA)
  })

  test('page mode: Ctrl+Z in the editor after /h2 brings the bullet back', async ({ page }) => {
    const {
      ids: [alpha, , , delta],
      command,
      reopen,
    } = await inPageMode(page, 'Page heading editor undo')
    await command(0, 'h2', 'h2')
    await expect
      .poll(() => kindOf(page, alpha))
      .toEqual({ text: '## alpha', listStyle: null, todo: null })

    await expect(page.locator(EDITOR)).toBeFocused()
    // The undo takes back the command first, and what was typed to call it stays as text.
    await page.keyboard.press('Control+z')
    await expect.poll(() => kindOf(page, alpha)).toEqual({ ...ALPHA, text: 'alpha /h2' })
    await page.keyboard.press('Control+z')
    await expect.poll(() => kindOf(page, alpha)).toEqual(ALPHA)
    await reopen()

    await expect.poll(() => kindOf(page, alpha)).toEqual(ALPHA)
    expect(await kindOf(page, delta)).toEqual(DELTA)
  })

  test('page mode: Ctrl+Z all the way after a plain block was made a heading, then a bullet, leaves it plain', async ({
    page,
  }) => {
    const {
      ids: [, , , delta],
      command,
      reopen,
    } = await inPageMode(page, 'Page list over heading undo')
    await command(3, 'h2', 'h2')
    // Past the pause before a save. It also makes the two commands two steps of the editor's
    // history, not one.
    await page.clock.fastForward(1000)
    await expect
      .poll(() => kindOf(page, delta))
      .toEqual({ text: '## delta typed', listStyle: null, todo: null })
    await command(3, 'bullet', 'bullet-list')
    await page.clock.fastForward(1000)
    await expect
      .poll(() => kindOf(page, delta))
      .toEqual({ text: 'delta typed', listStyle: 'bullet', todo: null })
    // Once the page draws the bullet, the editor knows the block's style.
    await expect(
      page.locator(`${EDITOR} [data-page-block-id="${delta}"] > [data-testid="list-marker"]`),
    ).toHaveText('•')

    // More presses than the editor's history holds, so it ends with nothing left to undo.
    for (let i = 0; i < 30; i += 1) await page.keyboard.press('Control+z')
    await page.clock.fastForward(1000)
    await expect
      .poll(() => kindOf(page, delta))
      .toEqual({ text: 'delta', listStyle: null, todo: null })
    await reopen()

    await expect
      .poll(() => kindOf(page, delta))
      .toEqual({ text: 'delta', listStyle: null, todo: null })
  })

  test('block mode: Ctrl+Z in the editor after /code brings the bullet back', async ({ page }) => {
    const {
      ids: [alpha, , , delta],
      reopen,
    } = await inBlockMode(page, 'Block code editor undo')
    await focusBlockById(page, alpha)
    await page.keyboard.press('End')
    await runSlashCommand(page, 'code', 'CODE — Insert code block')
    // The space typed before the `/` stays in the code.
    await expect
      .poll(() => kindOf(page, alpha))
      .toEqual({ text: '```\nalpha \n```', listStyle: null, todo: null })

    // The undo takes back the command first, and what was typed to call it stays as text.
    await page.keyboard.press('Control+z')
    await expect.poll(() => kindOf(page, alpha)).toEqual({ ...ALPHA, text: 'alpha /code' })
    await page.keyboard.press('Control+z')
    await expect.poll(() => kindOf(page, alpha)).toEqual(ALPHA)
    await saveBlock(page, 'Escape')
    await reopen()

    await expect.poll(() => kindOf(page, alpha)).toEqual(ALPHA)
    expect(await kindOf(page, delta)).toEqual(DELTA)
  })

  test('block mode: Ctrl+Z in the editor after a typed `# ` brings the bullet back', async ({
    page,
  }) => {
    const {
      ids: [alpha, , , delta],
      reopen,
    } = await inBlockMode(page, 'Block typed heading editor undo')
    await focusBlockById(page, alpha)
    await selectEditorRange(page, 0, 0)
    await page.keyboard.type('# ')
    // Its save takes the bullet off.
    await expect
      .poll(() => kindOf(page, alpha))
      .toEqual({ text: '# alpha', listStyle: null, todo: null })

    // The undo takes back the heading first, and the `#` typed stays as text.
    await page.keyboard.press('Control+z')
    await expect
      .poll(() => kindOf(page, alpha))
      .toEqual({ text: '\\# alpha', listStyle: 'bullet', todo: null })
    await page.keyboard.press('Control+z')
    await expect.poll(() => kindOf(page, alpha)).toEqual(ALPHA)
    await saveBlock(page, 'Escape')
    await reopen()

    await expect.poll(() => kindOf(page, alpha)).toEqual(ALPHA)
    expect(await kindOf(page, delta)).toEqual(DELTA)
  })

  test('block mode: Ctrl+Z in the editor before the save of /code answers brings the bullet back', async ({
    page,
  }) => {
    const {
      ids: [alpha],
      reopen,
    } = await inBlockMode(page, 'Block early editor undo')
    const editor = await focusBlockById(page, alpha)
    await page.keyboard.press('End')
    // The save takes the bullet off last, so it is stored whole and not answered.
    await holdAnswer(page, 'delete_property')
    await runSlashCommand(page, 'code', 'CODE — Insert code block')
    await expect
      .poll(() => kindOf(page, alpha))
      .toEqual({ text: '```\nalpha \n```', listStyle: null, todo: null })

    await page.keyboard.press('Control+z')
    await expect(editor.locator('pre')).toHaveCount(0)
    await answerHeld(page)
    await expect.poll(() => kindOf(page, alpha)).toEqual({ ...ALPHA, text: 'alpha /code' })
    await page.keyboard.press('Control+z')
    await expect.poll(() => kindOf(page, alpha)).toEqual(ALPHA)
    await saveBlock(page, 'Escape')
    await reopen()

    await expect.poll(() => kindOf(page, alpha)).toEqual(ALPHA)
  })
})
