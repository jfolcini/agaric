/** The fields of a page's tags under its title, against the mock backend. */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { answerInvokeFromMock } from '@/__tests__/helpers/invoke'
import { PageFieldChips } from '@/components/pages/PageFieldChips'
import type { TagEntry } from '@/hooks/useBlockTags'
import { queryClient } from '@/lib/query-client'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { properties, SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'

const PAGE = SEED_IDS.PAGE_QUICK_NOTES
const WORK: TagEntry = { id: SEED_IDS.TAG_WORK, name: 'work' }
const PARENT: TagEntry = { id: SEED_IDS.TAG_PERSONAL, name: 'personal' }

const set = (blockId: string, key: string, value: object) =>
  dispatch('set_property', { blockId, key, value })

beforeEach(async () => {
  vi.clearAllMocks()
  queryClient.clear()
  seedBlocks()
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  await answerInvokeFromMock(vi.mocked(invoke))
  await set(WORK.id, 'tag_properties', { value_list: ['context', 'project'] })
})

function renderChips(tags: TagEntry[] = [WORK], allTags = tags) {
  const onOpenProperties = vi.fn()
  const view = render(
    <PageFieldChips
      pageId={PAGE}
      tags={tags}
      allTags={allTags}
      onOpenProperties={onOpenProperties}
    />,
  )
  return { ...view, onOpenProperties }
}

const shownKeys = async (): Promise<string[]> =>
  within(await screen.findByTestId('page-field-chips'))
    .getAllByRole('group')
    .map((chip) => chip.getAttribute('aria-label') ?? '')

describe('PageFieldChips', () => {
  it("shows what the page holds under its tags' fields, in the tags' order, and opens the properties", async () => {
    await set(PAGE, 'project', { value_text: 'alpha' })
    await set(PAGE, 'context', { value_text: '@office' })
    await set(PAGE, 'reviewer', { value_text: 'Ana' })
    const user = userEvent.setup()
    const { container, onOpenProperties } = renderChips()

    expect(await shownKeys()).toEqual(['Context: @office', 'Project: alpha'])
    expect(await axe(container)).toHaveNoViolations()
    await user.click(screen.getByRole('button', { name: 'Project: alpha' }))
    expect(onOpenProperties).toHaveBeenCalledOnce()
  })

  it('takes the fields of the tag a tag nests under too, after its own', async () => {
    await set(PARENT.id, 'tag_properties', { value_list: ['reviewer', 'context'] })
    await set(PAGE, 'context', { value_text: '@office' })
    await set(PAGE, 'reviewer', { value_text: 'Ana' })
    const nested = { ...WORK, name: 'Personal/work' }
    renderChips([nested], [PARENT, nested])

    expect(await shownKeys()).toEqual(['Context: @office', 'Reviewer: Ana'])
  })

  it('shows nothing for a page without a value of those fields', async () => {
    await set(PAGE, 'reviewer', { value_text: 'Ana' })
    const { container } = renderChips()

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('get_batch_properties', expect.anything()),
    )
    await act(async () => {})
    expect(container).toBeEmptyDOMElement()
  })

  it('ticks a yes or no', async () => {
    await dispatch('create_property_def', {
      spaceId: SEED_IDS.SPACE_PERSONAL,
      key: 'billable',
      valueType: 'boolean',
      options: null,
      multiple: null,
      description: null,
    })
    await set(WORK.id, 'tag_properties', { value_list: ['billable'] })
    await set(PAGE, 'billable', { value_bool: false })
    const user = userEvent.setup()
    renderChips()

    await user.click(await screen.findByRole('checkbox', { name: /^Billable/ }))

    await waitFor(() => expect(properties.get(PAGE)?.get('billable')?.['value_bool']).toBeTruthy())
  })
})
