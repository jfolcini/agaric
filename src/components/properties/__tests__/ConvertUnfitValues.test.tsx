/**
 * Convert, the step of the "don't fit" review that replaces each
 * distinct value by one the user types, against the mock backend: each value
 * once with its counts, an input that matches the key's type, only the
 * values given a replacement sent with the counts shown, the toast's Undo,
 * a stale acknowledgement read again with the replacements kept, and the
 * backend's refusals.
 */

import { invoke, type InvokeArgs } from '@tauri-apps/api/core'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { typeDate } from '@/__tests__/helpers/date-field'
import { PropertyDefinitionsList } from '@/components/properties/PropertyDefinitionsList'
import { formatCompactDate } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { rowOf } from '@/lib/tauri-mock/property-keys'
import { blocks, properties, SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)
const PERSONAL = { id: SEED_IDS.SPACE_PERSONAL, name: 'Personal', accent_color: null }
const MTG_1 = SEED_IDS.BLOCK_MTG_1
const MTG_2 = SEED_IDS.BLOCK_MTG_2
const PROJ_1 = SEED_IDS.BLOCK_PROJ_1
const NO_SLOTS = {
  value_text: null,
  value_num: null,
  value_date: null,
  value_ref: null,
  value_bool: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  seedBlocks()
  useSpaceStore.setState({ currentSpaceId: PERSONAL.id, availableSpaces: [PERSONAL] })
  mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
})

async function declare(
  key: string,
  valueType: string,
  options: string | null = null,
  multiple: boolean | null = null,
) {
  await dispatch('create_property_def', { spaceId: PERSONAL.id, key, valueType, options, multiple })
}

/** `blockId` holds `fields` under `key` as a peer could write it, whatever the definition. */
function holds(blockId: string, key: string, fields: Record<string, unknown>): void {
  const held = properties.get(blockId) ?? new Map()
  held.set(key, rowOf(key, { ...NO_SLOTS, ...fields }))
  properties.set(blockId, held)
}

/** `when` is a date: `MTG_1` and `PROJ_1` hold "soon", `MTG_2` holds "later". */
async function whenHoldsWords(): Promise<void> {
  await declare('when', 'date')
  holds(MTG_1, 'when', { value_text: 'soon' })
  holds(PROJ_1, 'when', { value_text: 'soon' })
  holds(MTG_2, 'when', { value_text: 'later' })
}

function badge(key: string): HTMLElement | null {
  return screen.queryByTestId(`property-unfit-${key}`)
}

/** Open `key`'s review and go to its Convert step. */
async function openConvert(key: string): Promise<HTMLElement> {
  const user = userEvent.setup()
  await waitFor(() => {
    expect(badge(key)).toBeInTheDocument()
  })
  await user.click(badge(key) as HTMLElement)
  const dialog = await screen.findByRole('dialog')
  await user.click(within(dialog).getByRole('button', { name: t('propertiesView.convertOpen') }))
  return dialog
}

function replacement(dialog: HTMLElement, value: string): HTMLElement {
  return within(dialog).getByLabelText(t('propertiesView.convertReplacementLabel', { value }))
}

async function findRow(dialog: HTMLElement, value: string): Promise<HTMLElement> {
  return (await within(dialog).findByText(value)).closest('li') as HTMLElement
}

function convertButton(dialog: HTMLElement, count: number): HTMLElement {
  return within(dialog).getByRole('button', {
    name: t('propertiesView.convertConfirm', { count }),
  })
}

function undoOf(message: string): (() => void) | undefined {
  const call = vi.mocked(toast.success).mock.calls.find(([shown]) => shown === message)
  return (call?.[1] as { action?: { onClick: () => void } } | undefined)?.action?.onClick
}

function dateOf(blockId: string, key: string): unknown {
  return properties.get(blockId)?.get(key)?.['value_date']
}

function textOf(blockId: string, key: string): unknown {
  return properties.get(blockId)?.get(key)?.['value_text']
}

/** The `replacements` the first `convert_unfit_property_values` call sent. */
function sentReplacements(): unknown {
  const call = mockedInvoke.mock.calls.find(([cmd]) => cmd === 'convert_unfit_property_values')
  return (call?.[1] as { replacements?: unknown } | undefined)?.replacements
}

describe('ConvertUnfitValues', () => {
  it('lists each value once, with its live and trashed blocks', async () => {
    await whenHoldsWords()
    await dispatch('delete_block', { blockId: MTG_2 })
    render(<PropertyDefinitionsList />)
    const dialog = await openConvert('when')

    const soon = await findRow(dialog, 'soon')
    expect(soon).toHaveTextContent(t('propertiesView.convertBlocks', { count: 2 }))
    expect(soon).not.toHaveTextContent(t('propertiesView.convertInTrash', { count: 1 }))
    const later = await findRow(dialog, 'later')
    expect(later).toHaveTextContent(t('propertiesView.convertInTrash', { count: 1 }))
    expect(later).not.toHaveTextContent(t('propertiesView.convertBlocks', { count: 1 }))
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(2)
  })

  it.each([
    ['text', null, { value_num: 42 }, '42'],
    ['url', null, { value_num: 7 }, '7'],
    ['number', null, { value_text: 'many' }, 'many'],
  ])('gives a %s key a text input', async (valueType, options, fields, value) => {
    await declare('probe', valueType, options)
    holds(MTG_1, 'probe', fields)
    render(<PropertyDefinitionsList />)
    const dialog = await openConvert('probe')
    await findRow(dialog, value)
    const input = replacement(dialog, value) as HTMLInputElement
    expect(input.tagName).toBe('INPUT')
    // Text takes the value itself; the other types take none of it, by construction.
    const prefilled = valueType === 'text' || valueType === 'url'
    expect(input.value).toBe(prefilled ? value : '')
    expect(input.type).toBe('text')
    expect(input.getAttribute('inputmode')).toBe(valueType === 'number' ? 'decimal' : null)
  })

  it.each([
    ['boolean', null, [t('property.booleanTrue'), t('property.booleanFalse')]],
    ['select', '["alpha","gamma"]', ['alpha', 'gamma']],
  ])('gives a %s key a choice, with Leave as it is', async (valueType, options, choices) => {
    await declare('probe', valueType, options)
    holds(MTG_1, 'probe', { value_text: 'maybe' })
    render(<PropertyDefinitionsList />)
    const dialog = await openConvert('probe')
    await findRow(dialog, 'maybe')
    const picker = replacement(dialog, 'maybe')
    expect(picker.tagName).toBe('SELECT')
    const names = within(picker)
      .getAllByRole('option')
      .map((option) => option.textContent)
    expect(names).toEqual([t('propertiesView.convertLeave'), ...choices])
    expect(picker).toHaveDisplayValue(t('propertiesView.convertLeave'))
  })

  // A list key's replacement is its items, typed as `a, b`.
  it.each([
    ['number', null, { value_num: 3 }, '3'],
    ['date', null, { value_date: '2026-01-05' }, '2026-01-05'],
    ['select', '["alpha","gamma"]', { value_text: 'alpha' }, 'alpha'],
  ])(
    'gives a %s key that holds several values a text input that starts from the value',
    async (valueType, options, fields, value) => {
      await declare('probe', valueType, options, true)
      holds(MTG_1, 'probe', fields)
      render(<PropertyDefinitionsList />)
      const dialog = await openConvert('probe')
      const input = (await within(dialog).findByLabelText(
        t('propertiesView.convertReplacementLabel', { value }),
      )) as HTMLInputElement
      expect(input.tagName).toBe('INPUT')
      expect(input.type).toBe('text')
      expect(input.getAttribute('inputmode')).toBeNull()
      expect(input.value).toBe(value)
    },
  )

  it("sends a list key's replacement as its items' text", async () => {
    const user = userEvent.setup()
    await declare('probe', 'select', '["alpha","gamma"]', true)
    holds(MTG_1, 'probe', { value_text: 'alpha' })
    render(<PropertyDefinitionsList />)
    const dialog = await openConvert('probe')
    await within(dialog).findByLabelText(
      t('propertiesView.convertReplacementLabel', { value: 'alpha' }),
    )
    expect(
      within(dialog).getByText(
        t('propertiesView.convertIntroList', { type: t('pageProperty.selectType') }),
      ),
    ).toBeVisible()

    await user.type(replacement(dialog, 'alpha'), ', gamma')
    await user.click(convertButton(dialog, 1))

    await waitFor(() => {
      expect(sentReplacements()).toEqual([
        {
          value: 'alpha',
          replacement: 'alpha, gamma',
          acknowledged: { unfit: 1, unfit_in_trash: 0 },
        },
      ])
    })
  })

  it('sends only the values given a replacement, each with the counts it showed', async () => {
    const user = userEvent.setup()
    await whenHoldsWords()
    await dispatch('delete_block', { blockId: PROJ_1 })
    render(<PropertyDefinitionsList />)
    const dialog = await openConvert('when')
    await findRow(dialog, 'later')
    expect(convertButton(dialog, 0)).toBeDisabled()

    await typeDate(user, replacement(dialog, 'soon'), '2026-03-01')
    expect(within(dialog).getByText(t('propertiesView.convertSummary', { count: 2 }))).toBeVisible()
    await user.click(convertButton(dialog, 2))

    await waitFor(() => {
      expect(dateOf(MTG_1, 'when')).toBe('2026-03-01')
    })
    expect(dateOf(PROJ_1, 'when')).toBe('2026-03-01')
    expect(textOf(MTG_2, 'when')).toBe('later')
    const sent = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'convert_unfit_property_values')
    expect(sent).toEqual([
      [
        'convert_unfit_property_values',
        {
          spaceId: PERSONAL.id,
          key: 'when',
          replacements: [
            {
              value: 'soon',
              replacement: '2026-03-01',
              acknowledged: { unfit: 1, unfit_in_trash: 1 },
            },
          ],
        },
      ],
    ])
  })

  it('a date taken back leaves the value as it is', async () => {
    const user = userEvent.setup()
    await whenHoldsWords()
    render(<PropertyDefinitionsList />)
    const dialog = await openConvert('when')
    await findRow(dialog, 'soon')
    // There is no date to take back yet.
    await user.click(replacement(dialog, 'soon'))
    await screen.findByRole('grid')
    expect(screen.queryByRole('button', { name: t('dateChip.clear') })).toBeNull()
    await user.keyboard('{Escape}')
    await typeDate(user, replacement(dialog, 'soon'), '2026-03-01')
    expect(convertButton(dialog, 2)).toBeEnabled()

    await user.click(replacement(dialog, 'soon'))
    await user.click(await screen.findByRole('button', { name: t('dateChip.clear') }))
    expect(convertButton(dialog, 0)).toBeDisabled()
  })

  it('closes, counts again, and lists only the values left', async () => {
    const user = userEvent.setup()
    await whenHoldsWords()
    render(<PropertyDefinitionsList />)
    let dialog = await openConvert('when')
    await findRow(dialog, 'soon')
    await typeDate(user, replacement(dialog, 'soon'), '2026-03-01')
    await user.click(convertButton(dialog, 2))

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    await waitFor(() => {
      expect(badge('when')).toHaveTextContent(t('propertiesView.unfitBadge', { count: 1 }))
    })
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
      t('propertiesView.convertDone', { count: 2, key: 'when' }),
      expect.anything(),
    )
    dialog = await openConvert('when')
    await findRow(dialog, 'later')
    expect(within(dialog).queryByText('soon')).not.toBeInTheDocument()
  })

  it("puts the values back on the toast's Undo", async () => {
    const user = userEvent.setup()
    await whenHoldsWords()
    render(<PropertyDefinitionsList />)
    const dialog = await openConvert('when')
    await findRow(dialog, 'soon')
    await typeDate(user, replacement(dialog, 'soon'), '2026-03-01')
    await user.click(convertButton(dialog, 2))
    await waitFor(() => {
      expect(badge('when')).toHaveTextContent(t('propertiesView.unfitBadge', { count: 1 }))
    })

    const undo = undoOf(t('propertiesView.convertDone', { count: 2, key: 'when' }))
    expect(undo).toBeDefined()
    undo?.()
    await waitFor(() => {
      expect(badge('when')).toHaveTextContent(t('propertiesView.unfitBadge', { count: 3 }))
    })
    expect(textOf(MTG_1, 'when')).toBe('soon')
    expect(textOf(PROJ_1, 'when')).toBe('soon')
    expect(dateOf(MTG_1, 'when')).toBeNull()
  })

  it('reads the values again when they changed, and keeps the replacements', async () => {
    const user = userEvent.setup()
    await whenHoldsWords()
    render(<PropertyDefinitionsList />)
    const dialog = await openConvert('when')
    expect(await findRow(dialog, 'soon')).toHaveTextContent(
      t('propertiesView.convertBlocks', { count: 2 }),
    )
    await typeDate(user, replacement(dialog, 'soon'), '2026-03-01')

    // Another device writes "soon" on a third block.
    holds(MTG_2, 'when', { value_text: 'soon' })
    await user.click(convertButton(dialog, 2))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      t('propertiesView.typeChangeCountsChanged'),
    )
    await waitFor(async () => {
      expect(await findRow(dialog, 'soon')).toHaveTextContent(
        t('propertiesView.convertBlocks', { count: 3 }),
      )
    })
    expect(replacement(dialog, 'soon')).toHaveTextContent(formatCompactDate('2026-03-01'))
    expect(textOf(MTG_1, 'when')).toBe('soon')

    await user.click(convertButton(dialog, 3))
    await waitFor(() => {
      expect(dateOf(MTG_2, 'when')).toBe('2026-03-01')
    })
    expect(dateOf(MTG_1, 'when')).toBe('2026-03-01')
  })

  it("shows the backend's reason when a replacement doesn't fit, and converts nothing", async () => {
    const user = userEvent.setup()
    await declare('size', 'number')
    holds(MTG_1, 'size', { value_text: 'many' })
    render(<PropertyDefinitionsList />)
    const dialog = await openConvert('size')
    await findRow(dialog, 'many')
    await user.type(replacement(dialog, 'many'), 'lots')
    await user.click(convertButton(dialog, 1))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("'lots' doesn't fit 'size' (number)")
    })
    expect(textOf(MTG_1, 'size')).toBe('many')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  // A datetime key's replacement is a local date and time, sent as its canonical UTC value.
  it('converts a local date and time to a datetime', async () => {
    vi.stubEnv('TZ', 'Europe/Berlin')
    try {
      // A worker that ignores `TZ` (Stryker's threads) skips.
      if (new Date(Date.UTC(2026, 10, 14, 8, 30)).getHours() !== 9) return
      const user = userEvent.setup()
      await declare('when', 'datetime')
      holds(MTG_1, 'when', { value_text: 'soon' })
      render(<PropertyDefinitionsList />)
      const dialog = await openConvert('when')
      await findRow(dialog, 'soon')
      const label = t('propertiesView.convertReplacementLabel', { value: 'soon' })

      await typeDate(
        user,
        within(dialog).getByLabelText(t('property.datetimeDateLabel', { label })),
        '2026-11-14',
      )
      const time = within(dialog).getByLabelText(t('property.datetimeTimeLabel', { label }))
      fireEvent.change(time, { target: { value: '09:30' } })
      fireEvent.blur(time)
      await user.click(convertButton(dialog, 1))

      await waitFor(() => {
        expect(dateOf(MTG_1, 'when')).toBe('2026-11-14T08:30Z')
      })
      expect(sentReplacements()).toEqual([
        {
          value: 'soon',
          replacement: '2026-11-14T08:30Z',
          acknowledged: { unfit: 1, unfit_in_trash: 0 },
        },
      ])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  // A datetime key's day values (a date key changed to datetime) get one
  // time for all: each day at that local time, sent as one convert, one Undo.
  describe('set all days to one time', () => {
    /** Berlin is UTC+1 in November; a worker that ignores `TZ` (Stryker's threads) skips. */
    function inBerlin(): boolean {
      vi.stubEnv('TZ', 'Europe/Berlin')
      return new Date(Date.UTC(2026, 10, 14, 8, 30)).getHours() === 9
    }
    const timeField = (dialog: HTMLElement) =>
      within(dialog).getByLabelText(t('propertiesView.convertAllDaysTimeLabel'))
    const setAll = (dialog: HTMLElement, count: number) =>
      within(dialog).getByRole('button', {
        name: t('propertiesView.convertAllDaysConfirm', { count }),
      })

    afterEach(() => {
      vi.unstubAllEnvs()
    })

    it('fills each day with that local time, and converts them in one write', async () => {
      if (!inBerlin()) return
      const user = userEvent.setup()
      await declare('when', 'datetime')
      holds(MTG_1, 'when', { value_text: '2026-11-14' })
      holds(PROJ_1, 'when', { value_text: '2026-11-14' })
      holds(MTG_2, 'when', { value_text: 'later' })
      render(<PropertyDefinitionsList />)
      const dialog = await openConvert('when')
      await findRow(dialog, 'later')
      expect(timeField(dialog)).toHaveValue('00:00')
      expect(await axe(dialog)).toHaveNoViolations()

      fireEvent.change(timeField(dialog), { target: { value: '09:30' } })
      fireEvent.blur(timeField(dialog))
      await user.click(setAll(dialog, 2))
      expect(
        within(dialog).getByText(t('propertiesView.convertSummary', { count: 2 })),
      ).toBeVisible()
      await user.click(convertButton(dialog, 2))

      await waitFor(() => {
        expect(dateOf(MTG_1, 'when')).toBe('2026-11-14T08:30Z')
      })
      expect(dateOf(PROJ_1, 'when')).toBe('2026-11-14T08:30Z')
      expect(textOf(MTG_2, 'when')).toBe('later')
      expect(
        mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'convert_unfit_property_values'),
      ).toHaveLength(1)
    })

    it('covers the day values past the first page in the same write', async () => {
      if (!inBerlin()) return
      const user = userEvent.setup()
      await declare('when', 'datetime')
      // 51 distinct days: one more than a page of distinct values.
      const ids = Array.from({ length: 51 }, (_, i) => {
        const id = `0000000000000000000DAYS${String(i).padStart(3, '0')}`
        blocks.set(id, { ...blocks.get(MTG_1), id })
        holds(id, 'when', { value_text: `2026-01-${String((i % 31) + 1).padStart(2, '0')}` })
        return id
      })
      for (const [i, id] of ids.slice(31).entries()) {
        holds(id, 'when', { value_text: `2026-02-${String(i + 1).padStart(2, '0')}` })
      }
      render(<PropertyDefinitionsList />)
      const dialog = await openConvert('when')

      await user.click(
        await within(dialog).findByRole('button', {
          name: t('propertiesView.convertAllDaysConfirm', { count: 51 }),
        }),
      )
      await user.click(convertButton(dialog, 51))

      await waitFor(() => {
        expect(dateOf(ids[50] as string, 'when')).toBe('2026-02-19T23:00Z')
      })
      expect(dateOf(ids[0] as string, 'when')).toBe('2025-12-31T23:00Z')
      expect(
        mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'convert_unfit_property_values'),
      ).toHaveLength(1)
    })

    it('leaves a day the time does not exist on as it is, and says so', async () => {
      if (!inBerlin()) return
      const user = userEvent.setup()
      await declare('when', 'datetime')
      holds(MTG_1, 'when', { value_text: '2026-03-29' })
      holds(MTG_2, 'when', { value_text: '2026-03-30' })
      render(<PropertyDefinitionsList />)
      const dialog = await openConvert('when')
      await findRow(dialog, '2026-03-30')

      fireEvent.change(timeField(dialog), { target: { value: '02:30' } })
      fireEvent.blur(timeField(dialog))
      await user.click(setAll(dialog, 2))

      expect(
        within(dialog).getByText(
          t('propertiesView.convertAllDaysSkipped', { count: 1, days: '2026-03-29' }),
        ),
      ).toBeVisible()
      await user.click(convertButton(dialog, 1))
      await waitFor(() => {
        expect(dateOf(MTG_2, 'when')).toBe('2026-03-30T00:30Z')
      })
      expect(textOf(MTG_1, 'when')).toBe('2026-03-29')
    })
  })

  it('converts a typed number to a number', async () => {
    const user = userEvent.setup()
    await declare('size', 'number')
    holds(MTG_1, 'size', { value_text: 'many' })
    render(<PropertyDefinitionsList />)
    const dialog = await openConvert('size')
    await findRow(dialog, 'many')
    await user.type(replacement(dialog, 'many'), ' 3.5 ')
    await user.click(convertButton(dialog, 1))

    await waitFor(() => {
      expect(properties.get(MTG_1)?.get('size')?.['value_num']).toBe(3.5)
    })
    expect(textOf(MTG_1, 'size')).toBeNull()
  })

  it("sends a boolean's Yes as true and converts the value to a boolean", async () => {
    const user = userEvent.setup()
    await declare('flag', 'boolean')
    holds(MTG_1, 'flag', { value_text: 'maybe' })
    render(<PropertyDefinitionsList />)
    const dialog = await openConvert('flag')
    await findRow(dialog, 'maybe')
    await user.selectOptions(replacement(dialog, 'maybe'), t('property.booleanTrue'))
    await user.click(convertButton(dialog, 1))

    await waitFor(() => {
      expect(properties.get(MTG_1)?.get('flag')?.['value_bool']).toBe(1)
    })
    expect(sentReplacements()).toEqual([
      { value: 'maybe', replacement: 'true', acknowledged: { unfit: 1, unfit_in_trash: 0 } },
    ])
  })

  it('loads the next page on request, keeping what was typed on the one before', async () => {
    const user = userEvent.setup()
    await whenHoldsWords()
    // The mock's two values, one to a page: `later` on the first, `soon` after its cursor.
    const page = (value: string, unfit: number, next: string | null) => ({
      items: [{ value, unfit, unfit_in_trash: 0 }],
      next_cursor: next,
      has_more: next !== null,
      total_count: null,
    })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd !== 'list_distinct_unfit_property_values') return dispatch(cmd, args)
      const { cursor } = args as { cursor: string | null }
      return cursor === null ? page('later', 1, 'after-later') : page('soon', 2, null)
    })
    render(<PropertyDefinitionsList />)
    const dialog = await openConvert('when')
    await findRow(dialog, 'later')
    expect(within(dialog).queryByText('soon')).not.toBeInTheDocument()
    await typeDate(user, replacement(dialog, 'later'), '2026-04-01')

    await user.click(within(dialog).getByRole('button', { name: t('action.loadMore') }))
    await findRow(dialog, 'soon')
    expect(replacement(dialog, 'later')).toHaveTextContent(formatCompactDate('2026-04-01'))
    expect(within(dialog).queryByRole('button', { name: t('action.loadMore') })).toBeNull()
    await typeDate(user, replacement(dialog, 'soon'), '2026-03-01')
    await user.click(convertButton(dialog, 3))

    await waitFor(() => {
      expect(dateOf(MTG_2, 'when')).toBe('2026-04-01')
    })
    expect(dateOf(MTG_1, 'when')).toBe('2026-03-01')
    expect(dateOf(PROJ_1, 'when')).toBe('2026-03-01')
    expect(sentReplacements()).toEqual([
      {
        value: 'later',
        replacement: '2026-04-01',
        acknowledged: { unfit: 1, unfit_in_trash: 0 },
      },
      {
        value: 'soon',
        replacement: '2026-03-01',
        acknowledged: { unfit: 2, unfit_in_trash: 0 },
      },
    ])
  })

  it('says so when the values cannot be loaded', async () => {
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'list_distinct_unfit_property_values') {
        return Promise.reject({ kind: 'database', message: 'disk I/O error' })
      }
      return dispatch(cmd, args)
    })
    await whenHoldsWords()
    render(<PropertyDefinitionsList />)
    const dialog = await openConvert('when')
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(t('spaceMove.valuesFailed'))
  })

  it('has no a11y violations', async () => {
    await whenHoldsWords()
    await declare('flag', 'boolean')
    holds(MTG_1, 'flag', { value_text: 'maybe' })
    render(<PropertyDefinitionsList />)
    let dialog = await openConvert('when')
    await findRow(dialog, 'soon')
    await waitFor(async () => {
      expect(await axe(dialog)).toHaveNoViolations()
    })
    await userEvent.setup().keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    dialog = await openConvert('flag')
    await findRow(dialog, 'maybe')
    await waitFor(async () => {
      expect(await axe(dialog)).toHaveNoViolations()
    })
  })
})
