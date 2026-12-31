// @real-backend
import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  emitMockEvent,
  expect,
  focusBlockById,
  getInvokeCalls,
  installIpcRecorder,
  ipc,
  navigateToView,
  replaceEditorText,
  test,
  waitForBoot,
} from './helpers'

/**
 * E2E tests for journal daily-view panels that agenda-advanced.spec.ts never
 * exercised: the Done panel, the Due panel's tabs on today's page, and
 * projected repeat occurrences.
 *
 * Seed data (`src/lib/tauri-mock/seed.ts`) relevant here:
 *   PAGE_PROJECTS ("Projects") — BLOCK_PROJ_3 "Update dependencies", DONE,
 *     `completed_at` = today. NOT excluded from today's Done panel (its
 *     parent is PAGE_PROJECTS, not today's own daily page), so it is the
 *     one seeded item the Done panel is expected to show without any setup.
 *   PAGE_PROJECTS also owns BLOCK_OVERDUE_1 "Submit report" — TODO, P1,
 *     due_date = yesterday: the one seeded item under today's Overdue.
 *
 * Both panels only render in daily mode (DaySection.tsx: `mode === 'daily'`),
 * and the JournalPage mounts exactly one mode's view at a time (daily /
 * weekly / monthly / stream / agenda are mutually exclusive tabpanels). The
 * app therefore defaults to today's daily view on boot, which is where these
 * two panels are asserted below.
 */

/** Local YYYY-MM-DD, matching `date-utils.formatDate` / the seed's `todayDate()`. */
function localDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

// ===========================================================================
// 1. Done panel
// ===========================================================================

test.describe('Done panel @journal', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a task completed today appears in the Done panel grouped by its source page', async ({
    page,
  }) => {
    // Journal defaults to today's daily view, where DaySection mounts the
    // DonePanel (`#journal-done-panel`).
    const donePanel = page.locator('.done-panel')
    await expect(donePanel).toBeVisible({ timeout: 5000 })

    // Grouped by source page — BLOCK_PROJ_3's parent is "Projects".
    await expect(donePanel.locator('.done-panel-group-header-row')).toContainText('Projects')
    await expect(donePanel.getByText('Update dependencies')).toBeVisible()

    await expect(donePanel.getByTestId('task-checkbox-done').first()).toBeVisible()
  })

  test('a Done panel whose read failed says so, and Retry loads it', async ({ page }) => {
    // The panel has read once: the read that fails is the event's below. Were it this first one,
    // the event's would come after the flag drops, load the list, and leave no Retry to press.
    const done = page.locator('#journal-done-panel')
    await expect(done.getByText('Update dependencies')).toBeVisible()
    // Every completed-items read fails until the flag drops; the other reads pass.
    await page.evaluate(() => {
      const w = window as unknown as {
        __failDoneReads__: boolean
        __TAURI_INTERNALS__: {
          invoke: (cmd: string, args?: unknown, ...rest: unknown[]) => Promise<unknown>
        }
      }
      w.__failDoneReads__ = true
      const internals = w.__TAURI_INTERNALS__
      const invoke = internals.invoke.bind(internals)
      internals.invoke = (cmd, args, ...rest) => {
        const key = (args as { request?: { key?: string } } | undefined)?.request?.key
        if (w.__failDoneReads__ && cmd === 'query_by_property' && key === 'completed_at') {
          return Promise.reject({ kind: 'Database', message: 'disk I/O error' })
        }
        return invoke(cmd, args, ...rest)
      }
    })
    // A property-change event makes the panel read again; that read is the one that fails. The
    // event, not a write: a write's change feed sends a second invalidation once the background
    // queue settles, and when that lands after the flag drops, its read succeeds and takes the
    // Retry button away before the click.
    await emitMockEvent(page, 'block:properties-changed', {
      block_id: SEED_IDS.PAGE_PROJECTS,
      changed_keys: ['effort'],
    })
    await expect(done.getByRole('alert')).toHaveText(/Failed to load completed items\./)
    await expect(done.getByText('Update dependencies')).toHaveCount(0)

    await page.evaluate(() => {
      ;(window as unknown as { __failDoneReads__: boolean }).__failDoneReads__ = false
    })
    await done.getByRole('button', { name: 'Retry loading completed items' }).click()
    await expect(done.getByRole('alert')).toHaveCount(0)
    await expect(done.getByText('Update dependencies')).toBeVisible()
  })
})

// ===========================================================================
// 2. Today's tabs
// ===========================================================================

test.describe('Today’s tabs @journal', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('a list that comes in late leaves the page where it was scrolled to', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 420 })
    await navigateToView(page, 'Pages')
    // Day's rows are answered once `__answer` is called.
    await page.evaluate(() => {
      const w = window as unknown as {
        __answer: () => void
        __TAURI_INTERNALS__: {
          invoke: (cmd: string, args?: unknown, ...rest: unknown[]) => Promise<unknown>
        }
      }
      const answered = new Promise<void>((resolve) => {
        w.__answer = resolve
      })
      const internals = w.__TAURI_INTERNALS__
      const invoke = internals.invoke.bind(internals)
      internals.invoke = async (cmd, args, ...rest) => {
        const key = (args as { request?: { key?: string } } | undefined)?.request?.key
        if (cmd === 'list_blocks' || key === 'todo_state') await answered
        return invoke(cmd, args, ...rest)
      }
    })
    await navigateToView(page, 'Journal')
    await expect(page.locator('.done-panel').getByText('Update dependencies')).toBeAttached()
    const pane = page.locator('#main-content')
    await expect(pane.getByTestId('block-tree').getByTestId('sortable-block')).toHaveCount(5)
    await pane.hover()
    await page.mouse.wheel(0, 100)
    const scrolled = () => pane.evaluate((el) => el.scrollTop)
    await expect.poll(scrolled).toBe(100)
    const rows = page.getByTestId('due-panel-item')
    await expect(rows).toHaveCount(0)

    await page.evaluate(() => (window as unknown as { __answer: () => void }).__answer())
    await expect(rows.filter({ hasText: 'Submit report' })).toBeAttached()
    expect(await scrolled()).toBe(100)
  })

  test('tasks that move from beside the notes to under them leave the page where it was scrolled to', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1680, height: 300 })
    const pane = page.locator('#main-content')
    const rows = page.getByTestId('due-panel-item')
    await expect(rows.filter({ hasText: 'Submit report' })).toBeAttached()
    // Beside the notes the list has a scroller of its own.
    const column = page
      .getByTestId('day-tasks')
      .locator('[data-slot="scroll-area-viewport"]')
      .filter({ has: rows })
    await expect(column).toHaveCount(1)
    await pane.evaluate((el) => {
      el.scrollTop = 100
    })
    const scrolled = () => pane.evaluate((el) => el.scrollTop)
    expect(await scrolled()).toBe(100)

    await page.setViewportSize({ width: 1000, height: 300 })
    await expect(column).toHaveCount(0)
    await expect(rows.filter({ hasText: 'Submit report' })).toBeAttached()
    expect(await scrolled()).toBe(100)
  })

  // Today's tabs put each open task under the one tab its dates name, each tab
  // counting what it lists. The rows come from the agenda and
  // the open tasks the backend reads.
  test('today’s tabs place each open task by its date, and count what they list', async ({
    page,
  }) => {
    const scope = { kind: 'active', space_id: SEED_IDS.SPACE_PERSONAL }
    const day = (offset: number): string => {
      const d = new Date()
      d.setDate(d.getDate() + offset)
      return localDateStr(d)
    }
    const task = async (content: string): Promise<string> => {
      const row = await ipc<{ id: string }>(page, 'create_block', {
        blockType: 'content',
        content,
        parentId: SEED_IDS.PAGE_PROJECTS,
        index: null,
        scope,
      })
      await ipc(page, 'set_todo_state', { blockId: row.id, state: 'TODO' })
      return row.id
    }
    const scheduled = await task('Plan the offsite')
    await ipc(page, 'set_scheduled_date', { blockId: scheduled, date: day(-1) })
    // Planned for yesterday and due later: not late, so it is today's.
    const notLate = await task('Draft the programme')
    await ipc(page, 'set_scheduled_date', { blockId: notLate, date: day(-1) })
    await ipc(page, 'set_due_date', { blockId: notLate, date: day(10) })
    const later = await task('Book the venue')
    await ipc(page, 'set_due_date', { blockId: later, date: day(10) })
    await task('Someday read the manual')
    await navigateToView(page, 'Pages')
    await navigateToView(page, 'Journal')

    const panel = page.getByTestId('due-panel')
    const tab = (name: string) => panel.getByRole('tab', { name: new RegExp(`^${name} \\d+$`) })
    const rows = panel.getByTestId('due-panel-item')
    const listed = async (name: string, texts: string[]): Promise<void> => {
      await tab(name).click()
      for (const text of texts) await expect(rows.filter({ hasText: text })).toHaveCount(1)
      const count = Number((await tab(name).textContent())?.replace(/\D+/g, ''))
      await expect(rows).toHaveCount(count)
    }

    await listed('Overdue', ['Plan the offsite', 'Submit report'])
    await expect(rows.filter({ hasText: /Book the venue|Draft the programme/ })).toHaveCount(0)
    await listed('Today', ['Draft the programme'])
    await listed('Later', ['Book the venue'])
    await listed('No date', ['Someday read the manual'])
    await expect(page.getByText('Hide future scheduled')).toHaveCount(0)
  })
})

// ===========================================================================
// 3. Projected repeat occurrences — MOCK-BLOCKED (documented, not faked)
// ===========================================================================
//
// DuePanel (agenda/DuePanel.tsx) renders dashed "Projected" entries
// (`data-testid="projected-entry"`) for future occurrences of repeating tasks,
// fetched via `listProjectedAgenda` -> the `list_projected_agenda` IPC
// (useDuePanelData.ts). The mock's handler for that command
// (src/lib/tauri-mock/handlers.ts, `list_projected_agenda: returnEmptyPage`)
// is an unconditional empty-page stub — it does not run the repeat-property
// projection math the real backend does
// (src-tauri/src/commands/agenda.rs `list_projected_agenda_inner`), so no
// seeded or created repeating task can ever produce a projected entry under
// this mock. Reimplementing that projection (three end-conditions + a dedup
// cache) inside the mock would risk exactly the "faked" coverage this task is
// meant to avoid — it would diverge from the real Rust logic and give false
// confidence, per #2708's own adversarial-verification note that a mock-backed
// e2e "could not catch a #2196-style Rust cache regression anyway". This test
// documents the current, real behavior (the FE does call the IPC; the mock
// returns nothing) rather than fabricating a projected entry.
test.describe('Projected repeat occurrences @journal', () => {
  test.beforeEach(async ({ page }) => {
    await waitForBoot(page)
  })

  test('DuePanel requests list_projected_agenda but the mock stub renders no projected entries', async ({
    page,
  }) => {
    // `installIpcRecorder` must run post-boot, which means the Due panel's
    // OWN initial (today's) fetch already fired uncaptured. useDuePanelData
    // also keeps a module-level 30s-TTL cache keyed on `<spaceId>|<date>`
    // (`projectedCache`), so simply remounting the SAME date would still
    // serve the (already-empty) cached response without a real IPC call.
    // Navigating to a DIFFERENT date changes the cache key, forcing a
    // genuine, captured `list_projected_agenda` call for that day.
    await installIpcRecorder(page)
    await page.getByRole('button', { name: 'Next day' }).click()
    await expect(page.getByTestId('due-panel')).toBeVisible({ timeout: 5000 })

    const calls = await getInvokeCalls(page, 'list_projected_agenda')
    expect(calls.length).toBeGreaterThanOrEqual(1)
    await expect(page.getByTestId('projected-entry')).toHaveCount(0)
  })
})

// ===========================================================================
// 5. Due panel header below an edited block
// ===========================================================================

// Seed id — BLOCK_DAILY_1 "Morning standup notes", the first block of today.
const BLOCK_DAILY_1 = SEED_IDS.BLOCK_DAILY_1

test('one click on the Due panel header lands while a block above is edited @journal @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  const header = page.getByTestId('due-panel-header')
  await expect(header).toHaveAttribute('aria-expanded', 'true')
  await focusBlockById(page, BLOCK_DAILY_1)
  await replaceEditorText(page, 'saved on the press')
  await expect(page.getByTestId('formatting-toolbar')).toBeVisible()

  await header.click()

  await expect(header).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('[data-testid="block-editor"]')).toHaveCount(0)
  await navigateToView(page, 'Pages')
  await navigateToView(page, 'Journal')
  await expect(
    page.locator(`[data-testid="block-static"][data-block-id="${BLOCK_DAILY_1}"]`),
  ).toHaveText('saved on the press')
})

// ===========================================================================
// 6. A day with nothing due or done
// ===========================================================================

declare global {
  interface Window {
    __panelMounts__?: string[]
    __panelReads__?: Array<{ cmd: string; settled: boolean }>
  }
}

// Two days back the seed has nothing due, scheduled or completed.
test('a day with nothing due or done mounts neither panel, not even while it reads @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await page.getByRole('button', { name: 'Previous day' }).click()
  await expect(page.getByTestId('due-panel').getByText('Submit report')).toBeVisible()

  // From here on: every mount of either panel, and every IPC call with whether it has answered.
  await page.evaluate(() => {
    const mounts: string[] = []
    const reads: Array<{ cmd: string; settled: boolean }> = []
    window.__panelMounts__ = mounts
    window.__panelReads__ = reads
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue
          for (const el of [node, ...node.querySelectorAll('*')]) {
            if (el.matches('[data-testid="due-panel"]')) mounts.push('due')
            if (el.matches('.done-panel')) mounts.push('done')
          }
        }
      }
    }).observe(document.body, { childList: true, subtree: true })
    const internals = (window as unknown as { __TAURI_INTERNALS__: Record<string, unknown> })
      .__TAURI_INTERNALS__
    const invoke = internals['invoke'] as (...args: unknown[]) => Promise<unknown>
    internals['invoke'] = (cmd: string, ...rest: unknown[]) => {
      const read = { cmd, settled: false }
      reads.push(read)
      return invoke(cmd, ...rest).finally(() => {
        read.settled = true
      })
    }
  })

  await page.getByRole('button', { name: 'Previous day' }).click()
  await expect(page.getByText(/^Nothing written on /)).toBeVisible()
  // The Due panel's projection read and the Done panel's read have both answered.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const reads = window.__panelReads__ ?? []
        const cmds = new Set(reads.map((r) => r.cmd))
        return (
          cmds.has('list_projected_agenda') &&
          cmds.has('query_by_property') &&
          reads.every((r) => r.settled)
        )
      }),
    )
    .toBe(true)

  expect(await page.evaluate(() => window.__panelMounts__)).toEqual([])
})
