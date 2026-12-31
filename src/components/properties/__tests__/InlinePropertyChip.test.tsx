import type { InvokeArgs } from '@tauri-apps/api/core'
import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { InlinePropertyChip } from '@/components/properties/InlinePropertyChip'
import type { InlineProperty } from '@/hooks/useExtraBlockProperties'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { unresolvedBlockLabel } from '@/lib/block-title'
import { formatFullDate } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { pageLinkIdAt } from '@/lib/link-chip'
import { logger } from '@/lib/logger'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { seedBlocks } from '@/lib/tauri-mock/seed'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { keyFor, useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const TARGET = '00000000000000000000PAGE02'

function cacheTitle(title: string) {
  useResolveStore.setState({
    cache: new Map([[keyFor(null, TARGET), { title, deleted: false, resolved: true }]]),
    version: useResolveStore.getState().version + 1,
  })
}

function renderChip(
  property: InlineProperty,
  handlers: Partial<{
    onEditProp: (prop: { key: string; value: string }) => void
    onNavigate: (id: string) => void
    onShowProperties: (blockId: string) => void
    valueType: string
    onWritten: () => void
  }> = {},
) {
  return render(
    <InlinePropertyChip
      blockId="BLOCK_1"
      property={property}
      onEditProp={handlers.onEditProp ?? vi.fn()}
      onEditKey={vi.fn()}
      onNavigate={handlers.onNavigate}
      onShowProperties={handlers.onShowProperties}
      valueType={handlers.valueType}
      onWritten={handlers.onWritten}
    />,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 12, 9) })
  useResolveStore.setState({ cache: new Map(), version: 0 })
  useSpaceStore.setState({ currentSpaceId: null })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('InlinePropertyChip', () => {
  it('opens the chip editor from a text value', async () => {
    const user = userEvent.setup()
    const onEditProp = vi.fn()
    renderChip({ key: 'effort', value: '2h' }, { onEditProp })

    await user.click(screen.getByRole('button', { name: 'Effort: 2h' }))

    expect(onEditProp).toHaveBeenCalledExactlyOnceWith({ key: 'effort', value: '2h' })
  })

  // #8050 J6-21: said as a due date is, in full for the reader and the tooltip.
  it('says a date near today in a word, and in full by name', () => {
    const { rerender } = renderChip({ key: 'deadline', value: '2026-11-13', kind: 'date' })
    expect(
      screen.getByRole('button', { name: 'Deadline: Tomorrow, Friday, November 13, 2026' }),
    ).toHaveTextContent('Tomorrow')

    const items = ['2026-11-12', '2027-03-01']
    rerender(
      <InlinePropertyChip
        blockId="BLOCK_1"
        property={{ key: 'visits', value: items.join(', '), kind: 'list', items }}
        onEditProp={vi.fn()}
        valueType="date"
      />,
    )
    expect(screen.getByRole('group')).toHaveTextContent('Visits:Today, Mar 1, 2027')
  })

  // A datetime's chip shows its local date and time; the editor gets the stored value.
  it('shows a datetime as its local date and time', async () => {
    vi.stubEnv('TZ', 'Europe/Berlin')
    try {
      // A worker that ignores `TZ` (Stryker's threads) skips.
      if (new Date(Date.UTC(2026, 10, 14, 8, 30)).getHours() !== 9) return
      const user = userEvent.setup()
      const onEditProp = vi.fn()
      renderChip({ key: 'meeting', value: '2026-11-14T08:30Z', kind: 'date' }, { onEditProp })

      await user.click(
        screen.getByRole('button', {
          name: `Meeting: Saturday 09:30, ${formatFullDate(new Date(2026, 10, 14, 12))} 09:30`,
        }),
      )

      expect(onEditProp).toHaveBeenCalledExactlyOnceWith({
        key: 'meeting',
        value: '2026-11-14T08:30Z',
      })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('shows a datetime list as its items in local time', () => {
    vi.stubEnv('TZ', 'Europe/Berlin')
    try {
      if (new Date(Date.UTC(2026, 10, 14, 8, 30)).getHours() !== 9) return
      const items = ['2026-11-14T08:30Z', '2026-11-15T23:00Z']
      renderChip(
        { key: 'slots', value: items.join(', '), kind: 'list', items },
        { onShowProperties: vi.fn(), valueType: 'datetime' },
      )

      expect(screen.getByRole('button', { name: /^Slots:/ })).toHaveTextContent(
        'Saturday 09:30, Monday 00:00',
      )
    } finally {
      vi.unstubAllEnvs()
    }
  })

  describe('ref value', () => {
    it("shows the target's title and follows a rename", () => {
      cacheTitle('Quick Notes')
      renderChip({ key: 'owner', value: TARGET, kind: 'ref' }, { onNavigate: vi.fn() })
      expect(
        screen.getByRole('button', { name: t('property.openRefTarget', { title: 'Quick Notes' }) }),
      ).toHaveTextContent('Quick Notes')

      act(() => cacheTitle('Inbox'))

      expect(
        screen.getByRole('button', { name: t('property.openRefTarget', { title: 'Inbox' }) }),
      ).toHaveTextContent('Inbox')
      expect(screen.queryByText('Quick Notes')).not.toBeInTheDocument()
    })

    it('opens its target on click', async () => {
      const user = userEvent.setup()
      const onNavigate = vi.fn()
      const onEditProp = vi.fn()
      cacheTitle('Quick Notes')
      renderChip({ key: 'owner', value: TARGET, kind: 'ref' }, { onNavigate, onEditProp })

      await user.click(
        screen.getByRole('button', { name: t('property.openRefTarget', { title: 'Quick Notes' }) }),
      )

      expect(onNavigate).toHaveBeenCalledExactlyOnceWith(TARGET)
      expect(onEditProp).not.toHaveBeenCalled()
      // What a Ctrl or middle click, and a link's preview, go by (#8050 J6-18).
      expect(pageLinkIdAt(screen.getByText('Quick Notes'))).toBe(TARGET)
      expect(pageLinkIdAt(screen.getByText('Owner:'))).toBeUndefined()
    })

    // The boot preload leaves out blocks, other spaces' pages and evicted entries.
    it('asks for the title of a target the resolve cache does not hold', async () => {
      seedBlocks()
      useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
      vi.mocked(invoke).mockImplementation(async (cmd: string, args?: InvokeArgs) =>
        dispatch(cmd, args),
      )
      renderChip({ key: 'owner', value: TARGET, kind: 'ref' }, { onNavigate: vi.fn() })

      expect(
        await screen.findByRole('button', {
          name: t('property.openRefTarget', { title: 'Quick Notes' }),
        }),
      ).toHaveTextContent('Quick Notes')
    })

    it('asks nothing for a target the resolve cache holds', () => {
      useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
      useResolveStore.setState({
        cache: new Map([
          [
            keyFor(SEED_IDS.SPACE_PERSONAL, TARGET),
            { title: 'Quick Notes', deleted: false, resolved: true },
          ],
        ]),
      })
      renderChip({ key: 'owner', value: TARGET, kind: 'ref' }, { onNavigate: vi.fn() })

      expect(invoke).not.toHaveBeenCalled()
    })

    it('keeps the id and logs when asking for the title fails', async () => {
      useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands({ batch_resolve: () => Promise.reject(new Error('resolve failed')) }),
      )
      const warn = vi.spyOn(logger, 'warn')
      renderChip({ key: 'owner', value: TARGET, kind: 'ref' }, { onNavigate: vi.fn() })

      await waitFor(() => {
        expect(warn).toHaveBeenCalledWith(
          'BlockTree',
          'Batch resolve failed for uncached block links',
          undefined,
          expect.any(Error),
        )
      })
      const label = unresolvedBlockLabel(TARGET)
      expect(
        screen.getByRole('button', { name: t('property.openRefTarget', { title: label }) }),
      ).toHaveTextContent(label)
    })

    it('has no a11y violations', async () => {
      cacheTitle('Quick Notes')
      const { container } = renderChip(
        { key: 'owner', value: TARGET, kind: 'ref' },
        { onNavigate: vi.fn() },
      )
      await waitFor(async () => {
        expect(await axe(container)).toHaveNoViolations()
      })
    })
  })

  describe('boolean value', () => {
    it.each([
      ['true', 'property.booleanTrue'],
      ['false', 'property.booleanFalse'],
    ])('says %s in words', (value, label) => {
      renderChip({ key: 'billable', value, kind: 'boolean' })
      expect(screen.getByRole('group', { name: `Billable: ${t(label)}` })).toHaveTextContent(
        `Billable:${t(label)}`,
      )
    })

    // #8050 J6-33
    it('is ticked by a click, which opens nothing', async () => {
      seedBlocks()
      vi.mocked(invoke).mockImplementation(async (cmd: string, args?: InvokeArgs) =>
        dispatch(cmd, args),
      )
      const user = userEvent.setup()
      const onShowProperties = vi.fn()
      const onWritten = vi.fn()
      render(
        <InlinePropertyChip
          blockId={SEED_IDS.BLOCK_GS_1}
          property={{ key: 'billable', value: 'false', kind: 'boolean' }}
          onEditProp={vi.fn()}
          onShowProperties={onShowProperties}
          onWritten={onWritten}
        />,
      )

      await user.click(
        screen.getByRole('checkbox', {
          name: `Billable: ${t('property.booleanFalse')}`,
          checked: false,
        }),
      )

      await waitFor(() => expect(onWritten).toHaveBeenCalledOnce())
      expect(onShowProperties).not.toHaveBeenCalled()
      const held = unwrap(await commands.getProperties(SEED_IDS.BLOCK_GS_1))
      expect(held.find((p) => p.key === 'billable')?.value_bool).toBe(1)
    })

    it('a second press, before the first is read back, takes the first back', async () => {
      seedBlocks()
      vi.mocked(invoke).mockImplementation(async (cmd: string, args?: InvokeArgs) =>
        dispatch(cmd, args),
      )
      const user = userEvent.setup()
      const onWritten = vi.fn()
      render(
        <InlinePropertyChip
          blockId={SEED_IDS.BLOCK_GS_1}
          property={{ key: 'billable', value: 'false', kind: 'boolean' }}
          onEditProp={vi.fn()}
          onWritten={onWritten}
        />,
      )

      await user.dblClick(screen.getByRole('checkbox'))

      await waitFor(() => expect(onWritten).toHaveBeenCalledTimes(2))
      const held = unwrap(await commands.getProperties(SEED_IDS.BLOCK_GS_1))
      expect(held.find((p) => p.key === 'billable')?.value_bool).toBe(0)
      expect(screen.getByRole('checkbox', { checked: false })).toBeInTheDocument()
    })

    it('a press that is refused is taken back', async () => {
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands({ set_property: () => Promise.reject(new Error('refused')) }),
      )
      const onWritten = vi.fn()
      renderChip({ key: 'billable', value: 'false', kind: 'boolean' }, { onWritten })
      await userEvent.click(screen.getByRole('checkbox'))
      await waitFor(() => expect(onWritten).toHaveBeenCalledOnce())
      expect(await screen.findByRole('checkbox', { checked: false })).toBeInTheDocument()
    })

    it('has no a11y violations (boolean)', async () => {
      const { container } = renderChip(
        { key: 'billable', value: 'false', kind: 'boolean' },
        { onShowProperties: vi.fn() },
      )
      await waitFor(async () => {
        expect(await axe(container)).toHaveNoViolations()
      })
    })
  })

  // A list shows its items joined, a ref list its targets' titles,
  // and opens the drawer, where its items are edited.
  describe('list value', () => {
    it("shows a ref list's targets by title", () => {
      useResolveStore.setState({
        cache: new Map([
          [keyFor(null, TARGET), { title: 'Roadmap', deleted: false, resolved: true }],
          [keyFor(null, 'PAGE_B'), { title: 'Budget', deleted: false, resolved: true }],
        ]),
        version: useResolveStore.getState().version + 1,
      })
      renderChip(
        { key: 'links', value: `${TARGET}, PAGE_B`, kind: 'list', items: [TARGET, 'PAGE_B'] },
        { valueType: 'ref' },
      )
      expect(screen.getByRole('group', { name: 'Links: Roadmap, Budget' })).toBeInTheDocument()
    })

    it("opens the block's property drawer on click, not the text editor", async () => {
      const user = userEvent.setup()
      const onShowProperties = vi.fn()
      const onEditProp = vi.fn()
      renderChip(
        { key: 'tags', value: 'a, b', kind: 'list', items: ['a', 'b'] },
        { onShowProperties, onEditProp },
      )

      await user.click(screen.getByRole('button', { name: 'Tags: a, b' }))

      expect(onShowProperties).toHaveBeenCalledExactlyOnceWith('BLOCK_1')
      expect(onEditProp).not.toHaveBeenCalled()
    })

    it('has no a11y violations (list)', async () => {
      const { container } = renderChip(
        { key: 'tags', value: 'a, b', kind: 'list', items: ['a', 'b'] },
        { onShowProperties: vi.fn() },
      )
      await waitFor(async () => {
        expect(await axe(container)).toHaveNoViolations()
      })
    })
  })
})
