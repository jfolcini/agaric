/**
 * The Snap Store's animated demo, frame by frame: a line written in today's
 * page becomes a task with a date and a link, and shows up in the Agenda.
 * A frame's name ends in how long it stays, in ms; `scripts/ui-review.mjs`
 * makes the GIF of them.
 */

import { expect, type Locator } from '@playwright/test'

import type { Scene } from './app'

export async function demo({ page, shot }: Scene): Promise<void> {
  let count = 0
  const frame = (ms: number, open: () => Promise<unknown> = async () => {}) =>
    shot(`demo-${String(count++).padStart(3, '0')}-${ms}`, open, { hover: true })

  // A screenshot has no pointer of its own.
  const at = { x: 560, y: 330 }
  await page.evaluate(({ x, y }) => {
    const pointer = document.createElement('div')
    pointer.id = 'demo-pointer'
    pointer.style.cssText = `position:fixed;left:${x}px;top:${y}px;z-index:99999;pointer-events:none`
    pointer.innerHTML =
      '<svg width="20" height="24" viewBox="0 0 20 24"><path d="M2 2v17l4.6-4.3 3 7 3-1.3-3-6.8H16z" fill="#111" stroke="#fff" stroke-width="1.5"/></svg>'
    document.body.append(pointer)
  }, at)
  const click = async (target: Locator) => {
    const box = await target.boundingBox()
    if (!box) throw new Error('demo: nothing to click')
    const from = { ...at }
    const to = { x: box.x + Math.min(40, box.width / 2), y: box.y + box.height / 2 }
    for (const part of [0.2, 0.5, 0.8, 0.95, 1]) {
      at.x = from.x + (to.x - from.x) * part
      at.y = from.y + (to.y - from.y) * part
      await frame(part === 1 ? 250 : 60, async () => {
        await page.mouse.move(at.x, at.y)
        await page.evaluate(({ x, y }) => {
          const pointer = document.getElementById('demo-pointer')
          if (pointer) Object.assign(pointer.style, { left: `${x}px`, top: `${y}px`, opacity: 1 })
        }, at)
      })
    }
    await page.mouse.down()
    await page.mouse.up()
    // Out of the way of what is typed next, as a system's own pointer is.
    await page.locator('#demo-pointer').evaluate((pointer) => {
      pointer.style.opacity = '0'
    })
  }
  const type = async (text: string) => {
    for (const part of text.match(/.{1,2}/g) ?? []) {
      await frame(100, () => page.keyboard.type(part))
    }
  }
  const press = (key: string) => () => page.keyboard.press(key)
  const picker = page.getByTestId('suggestion-list')
  const command = async (name: string) => {
    await frame(350, async () => {
      await page.keyboard.type(' /')
      await expect(picker).toBeVisible()
    })
    await type(name)
    await frame(500, () =>
      expect(page.locator(`#suggestion-${name}`)).toHaveAttribute('aria-selected', 'true'),
    )
    await page.keyboard.press('Enter')
  }

  await frame(1300)
  await click(page.getByRole('button', { name: 'Add block' }).first())
  await frame(400)
  await type('Sow the broad beans in the ')
  await frame(350, async () => {
    await page.keyboard.type('[[')
    await expect(picker).toBeVisible()
  })
  await type('Kit')
  await frame(600, () => expect(picker.getByText('Kitchen garden').first()).toBeVisible())
  await frame(600, press('Enter'))
  await command('todo')
  await frame(600)
  await command('due')
  const date = page.getByTestId('date-picker-popup')
  await frame(500, () => expect(date).toBeVisible())
  // In one go: the field calls half a word no date.
  await frame(1000, () => date.getByRole('textbox').fill('friday'))
  await frame(1300, press('Enter'))
  await click(page.getByRole('button', { name: 'Agenda', exact: true }))
  await frame(2600, () =>
    expect(page.getByRole('main').getByText(/Sow the broad beans/)).toBeVisible(),
  )
}
