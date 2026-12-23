/**
 * The search "State" builder form and the backlink
 * "Status" rows MUST share ONE canonical task-state vocabulary so
 * the two surfaces can never re-diverge.
 *
 * This test renders both forms and asserts:
 *  - each offers exactly the canonical `STATE_FILTER_VALUES` value set, and
 *  - the two surfaces offer the SAME value set (a future edit that changes
 *    one without the other — or a re-introduced shortlist — fails here).
 *
 * `@/components/ui/select` is globally mocked as a native `<select>` (see
 * `src/test-setup.ts`), so options surface as `<option>` elements.
 */

import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { BacklinkFilterForm } from '@/components/backlink-filter/BacklinkFilterForm'
import { STATE_FILTER_VALUES } from '@/components/filters/forms/stateVocabulary'
import { SearchStateFilterForm } from '@/components/search/filter-forms/SearchStateFilterForm'
import { t } from '@/lib/i18n'
import { TASK_STATE_AUTOCOMPLETE_VALUES } from '@/lib/task-states'

function optionValuesOf(select: HTMLElement): string[] {
  return Array.from(select.querySelectorAll('option')).map((o) => (o as HTMLOptionElement).value)
}

describe('state/status vocabulary is a single shared source', () => {
  it('aliases the canonical autocomplete tuple instead of copying it', () => {
    expect(STATE_FILTER_VALUES).toBe(TASK_STATE_AUTOCOMPLETE_VALUES)
  })

  it('search State and backlink Status offer the identical canonical set', () => {
    const search = render(<SearchStateFilterForm onAddFilter={() => {}} />)
    const searchSelect = search.getByLabelText(t('search.filterHelper.stateValueLabel'))
    const searchValues = optionValuesOf(searchSelect)
    const searchLabels = [...searchSelect.querySelectorAll('option')].map((o) => o.textContent)
    search.unmount()

    const backlink = render(<BacklinkFilterForm kind="status" sourcePages={[]} onAdd={() => {}} />)
    const statusLabels = backlink.getAllByRole('button').map((row) => row.textContent)
    backlink.unmount()

    expect(searchValues).toEqual([...STATE_FILTER_VALUES])
    expect(statusLabels).toEqual(searchLabels)
  })
})
