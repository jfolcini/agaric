/**
 * usePageIcons — a page's icon as the synced `icon` page property.
 *
 * `invoke` is routed through the tauri mock, so every
 * assertion re-reads the stored property, not the call that wrote it.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import {
  answerInvokeFromMock,
  holdInvoke,
  mockInvokeCommands,
  refuseInvoke,
} from '@/__tests__/helpers/invoke'
import { invalidateDerivedCaches } from '@/hooks/derived-caches'
import { setPageIcon, usePageIcon } from '@/hooks/usePageIcons'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { invalidateNameCaches, notifyPageRenamed } from '@/lib/name-change-bus'
import { invalidatePageIcons } from '@/lib/page-icons'
import { queryClient } from '@/lib/query-client'
import { validationRejection } from '@/lib/tauri-mock/handlers/shared'
import { blocks, makeBlock, properties, SEED_IDS } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

type InvokeFallback = (command: string, args?: unknown) => Promise<unknown>

const QN = SEED_IDS.PAGE_QUICK_NOTES
const PROJ = SEED_IDS.PAGE_PROJECTS

/** Store `icon` on `id` the way a synced peer's write lands. */
function seedIcon(id: string, icon: string): void {
  const held = properties.get(id) ?? new Map<string, Record<string, unknown>>()
  held.set('icon', {
    block_id: id,
    key: 'icon',
    value_text: icon,
    value_num: null,
    value_date: null,
    value_ref: null,
    value_bool: null,
  })
  properties.set(id, held)
}

const storedIcon = (id: string): unknown => properties.get(id)?.get('icon')?.['value_text']
const reads = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'query_by_property')

/** The icons of Quick Notes and Projects, once the space's have been read. */
async function mountIcons() {
  const view = renderHook(() => [usePageIcon(QN), usePageIcon(PROJ)])
  await waitFor(() => expect(reads()).toHaveLength(1))
  await act(async () => {})
  return view.result
}

beforeEach(async () => {
  vi.clearAllMocks()
  queryClient.setQueryDefaults(['pageIcons'], {})
  await answerInvokeFromMock(vi.mocked(invoke))
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  useUndoStore.setState({ pages: new Map() })
})

describe('usePageIcon', () => {
  it('reads the icons of the space once, however many pages ask', async () => {
    seedIcon(QN, '🌱')
    const icons = await mountIcons()

    await waitFor(() => expect(icons.current).toEqual(['🌱', undefined]))
    expect(reads()).toHaveLength(1)
  })

  it('shows no icon for a stored text that is not one emoji, and leaves it stored', async () => {
    seedIcon(QN, 'LiHome')
    seedIcon(PROJ, '🚀')
    const icons = await mountIcons()

    await waitFor(() => expect(icons.current).toEqual([undefined, '🚀']))
    expect(storedIcon(QN)).toBe('LiHome')
  })

  it('shows an icon another device, an import or an undo changed', async () => {
    seedIcon(QN, '🌱')
    const icons = await mountIcons()
    await waitFor(() => expect(icons.current[0]).toBe('🌱'))

    seedIcon(QN, '🌳')
    act(() => invalidateNameCaches())
    await waitFor(() => expect(icons.current[0]).toBe('🌳'))

    properties.get(QN)?.delete('icon')
    act(() => invalidateDerivedCaches())
    await waitFor(() => expect(icons.current[0]).toBeUndefined())
  })

  it('reads nothing again for a rename, which leaves the icons alone', async () => {
    await mountIcons()

    act(() => notifyPageRenamed(QN, 'Notes', SEED_IDS.SPACE_PERSONAL))

    expect(queryClient.isFetching()).toBe(0)
    expect(reads()).toHaveLength(1)
  })

  it('shows the icons of the space the app is in', async () => {
    const WORK_PAGE = '00000000000000000WORKPAGE1'
    blocks.set(SEED_IDS.SPACE_WORK, makeBlock(SEED_IDS.SPACE_WORK, 'page', 'Work', null, 1))
    blocks.set(WORK_PAGE, {
      ...makeBlock(WORK_PAGE, 'page', 'Plans', null, 2),
      space_id: SEED_IDS.SPACE_WORK,
    })
    seedIcon(WORK_PAGE, '💼')
    const { result } = renderHook(() => usePageIcon(WORK_PAGE))
    await waitFor(() => expect(reads()).toHaveLength(1))
    expect(result.current).toBeUndefined()

    act(() => {
      useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_WORK })
    })

    await waitFor(() => expect(result.current).toBe('💼'))
  })

  it('tries no read before a space is known', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())
    useSpaceStore.setState({ currentSpaceId: null })
    const { result } = renderHook(() => usePageIcon(QN))
    await act(async () => {})

    expect(result.current).toBeUndefined()
    expect(reads()).toEqual([])
    expect(warn).not.toHaveBeenCalled()
  })

  it('logs a read that failed and shows no icon', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    refuseInvoke(vi.mocked(invoke), ['query_by_property'])
    const { result } = renderHook(() => usePageIcon(QN))

    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        'usePageIcons',
        'reading the page icons failed',
        { spaceId: SEED_IDS.SPACE_PERSONAL },
        expect.anything(),
      ),
    )
    expect(result.current).toBeUndefined()
    warn.mockRestore()
  })
})

describe('setPageIcon', () => {
  it('sets, changes and removes the icon of the one page', async () => {
    seedIcon(PROJ, '🚀')
    const icons = await mountIcons()

    await act(async () => setPageIcon(QN, '🌱'))
    await waitFor(() => expect(icons.current).toEqual(['🌱', '🚀']))
    expect(storedIcon(QN)).toBe('🌱')

    await act(async () => setPageIcon(QN, '🌳'))
    await waitFor(() => expect(icons.current).toEqual(['🌳', '🚀']))
    expect(storedIcon(QN)).toBe('🌳')

    await act(async () => setPageIcon(QN, null))
    await waitFor(() => expect(icons.current).toEqual([undefined, '🚀']))
    expect(properties.get(QN)?.has('icon')).toBe(false)
    expect(storedIcon(PROJ)).toBe('🚀')
  })

  it('a sync reads the icons again, and nothing else the app holds', () => {
    queryClient.setQueryData(['another'], 1)
    queryClient.setQueryData(['pageIcons', 'SPACE_OTHER'], new Map())
    act(() => invalidatePageIcons())
    expect(queryClient.getQueryState(['pageIcons', 'SPACE_OTHER'])?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(['another'])?.isInvalidated).toBe(false)
  })

  it('has nothing but the icons read again', async () => {
    await mountIcons()
    queryClient.setQueryData(['another'], 1)
    await act(async () => setPageIcon(QN, '🌱'))
    expect(reads()).toHaveLength(2)
    expect(queryClient.getQueryState(['another'])?.isInvalidated).toBe(false)
  })

  it('shows the picked icon before the backend has answered', async () => {
    const icons = await mountIcons()
    const { held } = holdInvoke(vi.mocked(invoke), (command) => command === 'set_property')

    let written: Promise<void> | undefined
    act(() => {
      written = setPageIcon(QN, '🌱')
    })
    await waitFor(() => expect(icons.current[0]).toBe('🌱'))
    // A re-read that lands before the write has committed puts the old state back…
    act(() => invalidateNameCaches())
    await waitFor(() => expect(icons.current[0]).toBeUndefined())

    // …until the write goes through.
    await act(async () => {
      held[0]?.()
      await written
    })
    await waitFor(() => expect(icons.current[0]).toBe('🌱'))
  })

  it('takes the icon away before the backend has answered', async () => {
    seedIcon(QN, '🌱')
    const icons = await mountIcons()
    await waitFor(() => expect(icons.current[0]).toBe('🌱'))
    const { held } = holdInvoke(vi.mocked(invoke), (command) => command === 'delete_property')

    let written: Promise<void> | undefined
    act(() => {
      written = setPageIcon(QN, null)
    })
    await waitFor(() => expect(icons.current[0]).toBeUndefined())
    expect(storedIcon(QN)).toBe('🌱')

    await act(async () => {
      held[0]?.()
      await written
    })
    expect(properties.get(QN)?.has('icon')).toBe(false)
  })

  it('makes each write one step of the page undo', async () => {
    await mountIcons()
    await act(async () => setPageIcon(QN, '🌱'))
    await act(async () => setPageIcon(QN, null))

    const steps = useUndoStore.getState().pages.get(QN)?.undoStack
    expect(steps).toHaveLength(2)
  })

  it('says a write failed and shows what the backend holds', async () => {
    seedIcon(QN, '🌱')
    const icons = await mountIcons()
    await waitFor(() => expect(icons.current[0]).toBe('🌱'))
    refuseInvoke(vi.mocked(invoke), ['set_property', 'delete_property'])

    await act(async () => setPageIcon(QN, '🌳'))
    await waitFor(() => expect(icons.current[0]).toBe('🌱'))
    await act(async () => setPageIcon(QN, null))
    await waitFor(() => expect(icons.current[0]).toBe('🌱'))

    expect(vi.mocked(toast.error).mock.calls.map(([text]) => text)).toEqual([
      t('pageHeader.iconFailed'),
      t('pageHeader.iconFailed'),
    ])
    expect(useUndoStore.getState().pages.get(QN)?.undoStack ?? []).toEqual([])
  })

  it('says why the backend refused an icon, as for a space that declared `icon` a select', async () => {
    await mountIcons()
    const reason = "Property 'icon' value '🌱' is not in allowed options: home, work"
    const refuse = async (): Promise<never> => {
      throw validationRejection(reason)
    }
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands(
        { set_property: refuse },
        { fallback: vi.mocked(invoke).getMockImplementation() as InvokeFallback },
      ),
    )

    await act(async () => setPageIcon(QN, '🌱'))
    expect(vi.mocked(toast.error).mock.calls.map(([text]) => text)).toEqual([reason])
  })
})
