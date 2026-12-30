// @real-backend
/**
 * Completing a repeating task brings the lines under it to its next occurrence,
 * their tasks open again and their dates moved, and one undo takes all of it back.
 *
 * On `REAL_BACKEND_SPECS`: the copy is several writes of the backend's, and the
 * Agenda lists a line of it once the materializer has indexed it.
 */

import { blockRow } from './domain'
import {
  blurEditors,
  expect,
  navigateToView,
  openPage,
  outlastUndoGroup,
  reopenPage,
  seedSearchBlocks,
  settleBackend,
  test,
  ungroupAgenda,
  waitForBoot,
} from './helpers'

const [TASK, DONE_STEP, NOTE, DATED_STEP] = [
  'Clean the greenhouse',
  'sweep the greenhouse',
  'the broom of the greenhouse is outside',
  'order glass for the greenhouse',
] as const

/** The local day `offset` days from today, as `YYYY-MM-DD`. */
function isoDay(offset: number): string {
  const day = new Date()
  day.setDate(day.getDate() + offset)
  return day.toLocaleDateString('en-CA')
}

test('the next occurrence comes right after the completed task @editor @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  await seedSearchBlocks(
    page,
    ['Water the ferns', 'Water the moss', 'Water the ivy'].map((content) => ({
      content,
      todo: 'TODO' as const,
      due: 0,
      props: { repeat: 'daily' },
    })),
  )
  await openPage(page, 'Projects')
  const rows = page.getByTestId('sortable-block').filter({ hasText: 'Water the' })
  await rows.first().getByTestId('task-marker').click()
  const kept = [/ferns/, /ferns/, /moss/, /ivy/]
  await expect(rows).toHaveText(kept)
  await reopenPage(page, 'Projects')
  await expect(rows).toHaveText(kept)
  await expect(rows.nth(0).getByTestId('task-checkbox-done')).toHaveCount(1)
  await expect(rows.nth(1).getByTestId('task-checkbox-todo')).toHaveCount(1)
})

test('the next occurrence has the steps, open and moved, and one undo takes them back @editor @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  const [task] = (await seedSearchBlocks(page, [
    { content: TASK, todo: 'DOING', due: 3, props: { repeat: '+1w' } },
  ])) as [string]
  const [step] = (await seedSearchBlocks(page, [
    { content: DONE_STEP, parentId: task, todo: 'DONE' },
    { content: DATED_STEP, parentId: task, todo: 'TODO', due: 2 },
  ])) as [string]
  await seedSearchBlocks(page, [{ content: NOTE, parentId: step }])

  const lines = [TASK, DONE_STEP, NOTE, DATED_STEP].map((text) => new RegExp(text))
  await openPage(page, 'Projects')
  const rows = page.getByTestId('sortable-block').filter({ hasText: 'greenhouse' })
  await expect(rows).toHaveText(lines)
  await outlastUndoGroup(page)
  await blockRow(page, task).getByTestId('task-marker').click()
  await expect(rows).toHaveText([...lines, ...lines])

  await blurEditors(page)
  await page.keyboard.press('Control+z')
  await expect(rows).toHaveText(lines)
  await reopenPage(page, 'Projects')
  await expect(rows).toHaveText(lines)

  await blockRow(page, task).getByTestId('task-marker').click()
  await expect(rows).toHaveText([...lines, ...lines])
  await reopenPage(page, 'Projects')
  await expect(rows).toHaveText([...lines, ...lines])
  const done = rows.filter({ has: page.getByTestId('task-checkbox-done') })
  await expect(done).toHaveText([new RegExp(TASK), new RegExp(DONE_STEP)])

  await settleBackend(page)
  await navigateToView(page, 'Agenda')
  await ungroupAgenda(page)
  const listed = page.getByTestId('agenda-results-item').filter({ hasText: DATED_STEP })
  // A near day is shown in words, so read the day the chip stands for.
  await expect
    .poll(() =>
      listed.locator('time').evaluateAll((days) => days.map((day) => day.getAttribute('datetime'))),
    )
    .toEqual([isoDay(2), isoDay(9)])
})
