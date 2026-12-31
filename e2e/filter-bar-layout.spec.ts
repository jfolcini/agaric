/**
 * Every filter bar has one layout: with a mouse the active chips, Add filter
 * and the view's trailing controls follow each other on one row that wraps; on
 * a phone, which has the bars of Pages, Search and Graph in a sheet
 * (`phone-filters.spec.ts`), the chips have a row of their own above Add filter.
 * Add filter shows the funnel, and the view's trailing controls end the row.
 * Each chip's × takes 24 px of a pointer (WCAG 2.5.8). A small field in a filter
 * or a property row is as high as the select or button beside it.
 */

import { devices, type Locator, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import {
  addPagesFilterInSheet,
  chooseSelectOption,
  expect,
  ipc,
  navigateToView,
  openFiltersSheet,
  openPage,
  openPageMobile,
  openPageProperties,
  pickFilterRow,
  seedLinksTo,
  test,
  waitForBoot,
} from './helpers'

const pixel = devices['Pixel 7']
const PHONE = {
  viewport: pixel.viewport,
  userAgent: pixel.userAgent,
  hasTouch: true,
  isMobile: true,
}

async function bottom(locator: Locator): Promise<number> {
  const box = await locator.boundingBox()
  if (!box) throw new Error('no box')
  return box.y + box.height
}

/** `first` is left of `next` on the same row. */
async function expectBefore(first: Locator, next: Locator): Promise<void> {
  const [a, b] = [await first.boundingBox(), await next.boundingBox()]
  if (!a || !b) throw new Error('no box')
  expect(a.x + a.width).toBeLessThanOrEqual(b.x)
  expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThanOrEqual(1)
}

/**
 * Every chip in `bar` is on the row of its Add filter button, which carries the
 * funnel, before it; or, `above`, ends above it.
 */
async function expectChipsByAddFilter(bar: Locator, above: boolean): Promise<void> {
  const addFilter = bar.getByRole('button', { name: 'Add filter', exact: true })
  await expect(addFilter.locator('svg.lucide-funnel')).toHaveCount(1)
  const chips = bar.locator('[data-slot="filter-pill"]')
  await expect(chips.first()).toBeVisible()
  const addFilterBox = await addFilter.boundingBox()
  if (!addFilterBox) throw new Error('Add filter has no box')
  for (const chip of await chips.all()) {
    if (above) expect(await bottom(chip)).toBeLessThanOrEqual(addFilterBox.y)
    else await expectBefore(chip, addFilter)
    const remove = await chip.getByRole('button').last().boundingBox()
    expect(remove).toMatchObject({ width: 24, height: 24 })
  }
}

/**
 * The view's trailing controls end Add filter's row at the bar's inline end, or
 * a row of their own below it once they do not fit beside it.
 */
async function expectTrailingAtEnd(bar: Locator, trailing: Locator): Promise<void> {
  const end = await bar.boundingBox()
  const row = await bar.getByRole('button', { name: 'Add filter', exact: true }).boundingBox()
  const box = await trailing.boundingBox()
  if (!end || !row || !box) throw new Error('no box')
  expect(Math.abs(end.x + end.width - (box.x + box.width))).toBeLessThanOrEqual(1)
  expect(box.y + box.height / 2).toBeGreaterThanOrEqual(row.y)
}

/** Getting Started's references, enough of them for the filter controls. */
async function openReferences(page: Page, phone: boolean): Promise<Locator> {
  await seedLinksTo(page, SEED_IDS.PAGE_GETTING_STARTED, 5)
  await (phone ? openPageMobile : openPage)(page, 'Getting Started')
  return page.getByTestId('linked-references')
}

interface View {
  name: string
  open: (page: Page, phone: boolean) => Promise<Locator>
  /** The view's trailing controls, when it has any. */
  trailing?: (bar: Locator, phone: boolean) => Locator
}

const VIEWS: View[] = [
  {
    // The default "Exclude journal" chip. Focus on this page sits beside the
    // bar, outside its error boundary; in a phone's sheet the count ends the row.
    name: 'Graph',
    open: async (page, phone) => {
      await navigateToView(page, 'Graph')
      if (!phone) return page.getByTestId('graph-tag-filter')
      const sheet = await openFiltersSheet(page)
      const menu = await pickFilterRow(page, 'Has incoming links', sheet)
      await menu.getByRole('button', { name: 'Yes', exact: true }).tap()
      return sheet.getByTestId('graph-filter-bar')
    },
    trailing: (bar, phone) => bar.getByTestId(phone ? 'graph-filter-count' : 'local-graph-control'),
  },
  {
    // The default "Exclude journal pages" chip.
    name: 'Pages',
    open: async (page, phone) => {
      await navigateToView(page, 'Pages')
      if (!phone) return page.getByTestId('page-browser-filter-row')
      const sheet = await openFiltersSheet(page)
      await addPagesFilterInSheet(page, sheet, 'Empty page')
      return sheet.getByTestId('page-browser-filter-row')
    },
  },
  {
    // The default state chip.
    name: 'Agenda',
    open: async (page) => {
      await navigateToView(page, 'Agenda')
      return page.getByTestId('agenda-filter-builder')
    },
    trailing: (bar) => bar.getByTestId('agenda-sort-group-controls'),
  },
  {
    name: 'Search',
    open: async (page, phone) => {
      await navigateToView(page, 'Search')
      await page.getByPlaceholder('Search blocks...').fill('tag:#work')
      const view = phone ? await openFiltersSheet(page) : page
      return view.getByTestId('filter-chip-bar')
    },
  },
  {
    name: 'References',
    open: async (page, phone) => {
      const references = await openReferences(page, phone)
      const form = await pickFilterRow(page, 'Contains', references)
      await form.getByLabel('Contains text').fill('link')
      await form.getByRole('button', { name: 'Add', exact: true }).click()
      return references.locator('.backlink-filter-builder')
    },
    trailing: (bar) => bar.getByRole('group', { name: 'Sort references' }),
  },
]

for (const phone of [false, true]) {
  test.describe(`filter bars on ${phone ? 'a phone' : 'the desktop'} @graph @pages @journal @search @mobile`, () => {
    test.use(phone ? PHONE : { viewport: { width: 1440, height: 900 } })

    test.beforeEach(async ({ page }) => {
      await waitForBoot(page)
    })

    // On the desktop Search has Add filter on its header's line (`search-view-layout.spec.ts`).
    for (const view of VIEWS.filter(({ name }) => phone || name !== 'Search')) {
      test(`${view.name}: the chips, each with a 24 px ×, sit ${phone ? 'above' : 'before'} Add filter, which shows the funnel; trailing controls end the row`, async ({
        page,
      }) => {
        const bar = await view.open(page, phone)
        await expectChipsByAddFilter(bar, phone)
        if (view.trailing) await expectTrailingAtEnd(bar, view.trailing(bar, phone))
      })
    }

    // Source page is one of Add filter's categories, not a button of its own.
    test('References: Add filter alone starts the actions row; the header line holds only its toggle', async ({
      page,
    }) => {
      const references = await openReferences(page, phone)
      const actions = references.locator('[data-slot="filter-bar-actions"]')
      await actions.scrollIntoViewIfNeeded()
      await expect(actions.locator(':scope > button')).toHaveText(['Add filter'])

      const header = references.locator('.linked-references-header')
      const onHeaderLine = await references.getByRole('button').evaluateAll(
        (buttons, el) => {
          const line = (el as Element).getBoundingClientRect()
          return buttons.filter((b) => {
            const r = b.getBoundingClientRect()
            return r.bottom > line.top && r.top < line.bottom
          }).length
        },
        await header.elementHandle(),
      )
      expect(onHeaderLine).toBe(1)
    })

    test("References: each control takes the taps on its own face, not a neighbour's hit area", async ({
      page,
    }) => {
      const references = await openReferences(page, phone)
      const controls = [
        references.locator('button.linked-references-header'),
        ...(await references.getByRole('radio').all()),
        references.getByRole('button', { name: 'Add filter', exact: true }),
        references.getByRole('combobox', { name: 'Sort by' }),
        references.getByTestId('backlink-sort-direction'),
      ]
      await references
        .getByRole('button', { name: 'Add filter', exact: true })
        .evaluate((el) => el.scrollIntoView({ block: 'center' }))
      for (const control of controls) {
        // The centre and 2 px inside each edge must hit the control itself.
        const misses = await control.evaluate((el) => {
          const r = el.getBoundingClientRect()
          const cx = r.left + r.width / 2
          const cy = r.top + r.height / 2
          const points: [number, number][] = [
            [cx, cy],
            [r.left + 2, cy],
            [r.right - 2, cy],
            [cx, r.top + 2],
            [cx, r.bottom - 2],
          ]
          return points
            .filter(([x, y]) => {
              const hit = document.elementFromPoint(x, y)
              return hit !== el && !el.contains(hit)
            })
            .map(([x, y]) => `${Math.round(x)},${Math.round(y)}`)
        })
        expect(misses, await control.evaluate((el) => el.outerHTML.slice(0, 80))).toEqual([])
      }
    })

    const height = phone ? 36 : 28

    test('References: a filter form’s field is as high as the selects above it', async ({
      page,
    }) => {
      const references = await openReferences(page, phone)
      const form = await pickFilterRow(page, 'Property', references)
      await chooseSelectOption(page, 'Property key', 'Context')
      for (const field of [
        form.getByLabel('Property key'),
        form.getByLabel('Comparison'),
        form.getByLabel('Value'),
      ]) {
        // The popover zooms in, so the first reading can be short.
        await expect.poll(async () => (await field.boundingBox())?.height).toBe(height)
      }
    })

    test('Page properties: every value’s field is small with a mouse and a button high on touch', async ({
      page,
    }) => {
      for (const [key, value] of Object.entries({
        reviewer: { value_text: 'Ana' },
        venue: { value_text: 'Room 4' },
      })) {
        await ipc(page, 'set_property', { blockId: SEED_IDS.PAGE_QUICK_NOTES, key, value })
      }
      await (phone ? openPageMobile : openPage)(page, 'Quick Notes')
      const surface = await openPageProperties(page)
      const fields = surface.locator('[data-slot="input"]')
      await expect(fields).toHaveCount(2)
      for (const field of await fields.all()) {
        // The dialog zooms in, so the first reading can be short.
        await expect.poll(async () => (await field.boundingBox())?.height).toBe(height)
      }
    })

    const LONG_VALUE = 'The working group on shared notes, its two chairs and everyone they invited'

    test('A page’s tag, an alias and a list value: each chip’s × is 24 px too', async ({
      page,
    }) => {
      await ipc(page, 'add_tag', { blockId: SEED_IDS.PAGE_QUICK_NOTES, tagId: SEED_IDS.TAG_WORK })
      await ipc(page, 'set_page_aliases', { pageId: SEED_IDS.PAGE_QUICK_NOTES, aliases: ['Jot'] })
      await ipc(page, 'create_property_def', {
        spaceId: SEED_IDS.SPACE_PERSONAL,
        key: 'original-contributors',
        valueType: 'text',
        options: null,
        multiple: true,
      })
      await ipc(page, 'set_property', {
        blockId: SEED_IDS.PAGE_QUICK_NOTES,
        key: 'original-contributors',
        value: { value_list: ['Ana', LONG_VALUE] },
      })
      await (phone ? openPageMobile : openPage)(page, 'Quick Notes')
      await page.getByRole('button', { name: 'Edit', exact: true }).click()
      const box = (name: string) =>
        page.getByRole('button', { name, exact: true }).evaluate((el) => {
          const rect = el.getBoundingClientRect()
          return [rect.width, rect.height]
        })
      expect(await box('Remove tag work')).toEqual([24, 24])
      expect(await box('Remove alias Jot')).toEqual([24, 24])
      await openPageProperties(page)
      await expect.poll(() => box('Remove Ana')).toEqual([24, 24])
      // A long value is cut short before its × leaves the row, on a narrow phone too.
      if (phone) await page.setViewportSize({ width: 360, height: 800 })
      await expect(
        page.getByRole('button', { name: `Remove ${LONG_VALUE}`, exact: true }),
      ).toBeInViewport({ ratio: 1 })
    })

    test('Advanced query: Add filter shows the funnel', async ({ page }) => {
      await navigateToView(page, 'Advanced query')
      const addFilter = page.getByRole('button', { name: 'Add filter', exact: true }).first()
      await expect(addFilter.locator('svg.lucide-funnel')).toHaveCount(1)
    })
  })
}
