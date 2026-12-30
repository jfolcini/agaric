/**
 * Template slash command — the dispatch table is one entry (`/template`)
 * that delegates to `ctx.openTemplatePicker`. The bulk of the picker logic
 * lives in `useTemplateSelection` (already covered by its own tests + the
 * top-level hook tests).
 */

import { act, renderHook } from '@testing-library/react'
import type { TFunction } from 'i18next'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeSyntheticCtx } from '@/components/block-tree/use-block-slash-commands/__tests__/test-utils'
import { useSlashCommandTemplate } from '@/components/block-tree/use-block-slash-commands/useSlashCommandTemplate'
import { notify } from '@/lib/notify'
import { loadTemplatePagesWithPreview } from '@/lib/template-utils'
import { useNavigationStore } from '@/stores/navigation'
import { createPageBlockStore } from '@/stores/page-blocks'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/notify', () => ({
  notify: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}))
vi.mock('@/lib/template-utils', () => ({
  insertTemplateBlocks: vi.fn(async () => ['NEW_1']),
  loadTemplatePagesWithPreview: vi.fn(async () => []),
}))

const defaultParams = () => ({
  focusedBlockId: 'BLOCK_1' as string | null,
  rootParentId: 'PAGE_1' as string | null,
  pageStore: createPageBlockStore('PAGE_1'),
  load: vi.fn(async () => {}),
  t: vi.fn((k: string) => k) as unknown as TFunction,
})

describe('useSlashCommandTemplate', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('exposes a single /template handler that delegates to ctx.openTemplatePicker', async () => {
    const { result } = renderHook(() => useSlashCommandTemplate(defaultParams()))
    const { ctx, openTemplatePicker } = makeSyntheticCtx()
    await result.current.tables.exact['template']?.(ctx, { id: 'template', label: 'TEMPLATE' })
    expect(openTemplatePicker).toHaveBeenCalledTimes(1)
  })

  it('exposes no prefix entries', () => {
    const { result } = renderHook(() => useSlashCommandTemplate(defaultParams()))
    expect(result.current.tables.prefix).toEqual([])
    expect(Object.keys(result.current.tables.exact)).toEqual(['template'])
  })

  it('passes through useTemplateSelection state + handlers', () => {
    const { result } = renderHook(() => useSlashCommandTemplate(defaultParams()))
    expect(typeof result.current.handleTemplateSelect).toBe('function')
    expect(typeof result.current.openTemplatePicker).toBe('function')
    expect(typeof result.current.setTemplatePickerOpen).toBe('function')
    expect(result.current.templatePickerOpen).toBe(false)
    expect(result.current.templatePages).toEqual([])
  })

  it('hands over the loaded picker while it is open', async () => {
    vi.mocked(loadTemplatePagesWithPreview).mockResolvedValueOnce([
      { id: 'TPL', content: 'Weekly review', preview: null },
    ])
    const { result } = renderHook(() => useSlashCommandTemplate(defaultParams()))
    expect(result.current.TemplatePicker).toBeNull()
    await act(() => result.current.openTemplatePicker())
    expect(result.current.TemplatePicker).not.toBeNull()
    act(() => result.current.setTemplatePickerOpen(false))
    expect(result.current.TemplatePicker).toBeNull()
  })

  it('with no templates says how to make one, as a hint with a way to Templates', async () => {
    useNavigationStore.setState({ currentView: 'page-editor' })
    const { result } = renderHook(() => useSlashCommandTemplate(defaultParams()))
    await act(() => result.current.openTemplatePicker())
    expect(notify.error).not.toHaveBeenCalled()
    const [message, options] = vi.mocked(notify).mock.lastCall ?? []
    expect(message).toBe('slash.noTemplates')
    const action = options?.action as { label: string; onClick: () => void }
    expect(action.label).toBe('templates.openView')
    action.onClick()
    expect(useNavigationStore.getState().currentView).toBe('templates')
  })

  it('says so when the picker does not load', async () => {
    vi.doMock('@/components/block-tree/TemplatePicker', () => {
      throw new Error('chunk gone')
    })
    vi.resetModules()
    try {
      const { result } = renderHook(() => useSlashCommandTemplate(defaultParams()))
      await act(() => result.current.openTemplatePicker())
      expect(notify.error).toHaveBeenCalledWith('slash.templateLoadFailed')
      expect(result.current.TemplatePicker).toBeNull()
    } finally {
      vi.doUnmock('@/components/block-tree/TemplatePicker')
    }
  })

  it('keeps the dispatch table identity stable across rerenders', () => {
    const { result, rerender } = renderHook(
      ({ params }: { params: ReturnType<typeof defaultParams> }) => useSlashCommandTemplate(params),
      { initialProps: { params: defaultParams() } },
    )
    const firstTable = result.current.tables
    rerender({ params: defaultParams() })
    expect(result.current.tables).toBe(firstTable)
  })
})
