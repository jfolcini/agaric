/**
 * The issue or pull-request state drawn beside an external link in the editor,
 * on a real TipTap editor built from `contentExtensions` (block mode's and the
 * canvas's list; page mode's is in `page-mode-issue-status.test.ts`): the icon
 * follows the status cache and the integrations list, never enters the
 * document, its history or a save, and leaves the Markdown revealed around the
 * caret, and the caret's side of it, as they were.
 */

import { invoke } from '@tauri-apps/api/core'
import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import { undoDepth } from '@tiptap/pm/history'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { MarkdownReveal } from '@/editor/extensions/markdown-reveal'
import { parse, serialize } from '@/editor/markdown-serializer'
import type { DocNode } from '@/editor/types'
import { contentExtensions } from '@/editor/use-roving-editor'
import { integrationsQueryKey, _resetIssueStatusBatchForTest } from '@/hooks/useIssueStatus'
import type { Integration, IssueState, IssueStatus } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { PREFERENCES, writePreference } from '@/lib/preferences'
import { queryClient } from '@/lib/query-client'

const mockedInvoke = vi.mocked(invoke)

const GITHUB: Integration = {
  host: 'github.com',
  provider: 'github',
  has_token: true,
  account: 'me',
}
const PR = 'https://github.com/o/r/pull/7'
const ISSUE = 'https://github.com/o/r/issues/3'
// `see [label](PR) end`: `label` is 5..10, ` end` 10..14.
const LINK = `see [label](${PR}) end`

const noItems = () => Promise.resolve([])
const editors: Array<{ editor: Editor; host: HTMLElement }> = []
const onUpdate = vi.fn()

/** The states the provider answers with, by URL; a URL it does not know has none. */
function answerStatuses(states: Record<string, IssueState>): void {
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      fetch_issue_statuses: ({ urls }) =>
        (urls as string[])
          .filter((url) => states[url] !== undefined)
          .map((url): IssueStatus => ({ url, state: states[url] as IssueState, title: null })),
    }),
  )
}

function createEditor(source: string): Editor {
  const host = document.createElement('div')
  document.body.append(host)
  const content = contentExtensions({
    resolveTagName: (id) => id,
    resolveBlockTitle: (id) => id,
    resolveBlockStatus: () => 'active',
    resolveTagStatus: () => 'active',
    onNavigate: () => {},
    onTagClick: () => {},
    searchTags: noItems,
    onCreateTag: () => Promise.resolve(''),
    searchPages: noItems,
    onCreatePage: () => Promise.resolve(''),
    searchBlockRefs: noItems,
    listInputRules: true,
  })
  const editor = new Editor({
    element: host,
    extensions: [
      Document,
      ...content.text,
      MarkdownReveal,
      ...content.lists,
      ...content.blocks,
      ...content.inline,
      ...content.chips,
    ],
    content: parse(source) as unknown as Record<string, unknown>,
    onUpdate,
  })
  editors.push({ editor, host })
  editor.view.focus()
  return editor
}

/** Let the batched status request go out and its answer land. */
async function statusesArrive(): Promise<void> {
  await vi.advanceTimersByTimeAsync(100)
}

/** Each icon drawn, as `state:text it follows`. */
function icons(ed: Editor): string[] {
  return [...ed.view.dom.querySelectorAll('a.external-link [data-issue-state]')].map(
    (el) => `${el.getAttribute('data-issue-state')}:${el.textContent}`,
  )
}

function markdown(ed: Editor): string {
  return serialize(ed.getJSON() as DocNode)
}

function pressKey(ed: Editor, key: string): boolean {
  const event = new KeyboardEvent('keydown', { key })
  return ed.view.someProp('handleKeyDown', (f) => f(ed.view, event)) ?? false
}

function type(ed: Editor, text: string): void {
  ed.view.dispatch(ed.state.tr.insertText(text))
}

function statusCalls(): unknown[][] {
  return mockedInvoke.mock.calls.filter(([command]) => command === 'fetch_issue_statuses')
}

beforeEach(() => {
  vi.clearAllMocks()
  _resetIssueStatusBatchForTest()
  vi.useFakeTimers()
  localStorage.clear()
  queryClient.setQueryData(integrationsQueryKey, [GITHUB])
  answerStatuses({ [PR]: 'pr_merged', [ISSUE]: 'issue_open' })
})

afterEach(() => {
  for (const { editor, host } of editors.splice(0)) {
    editor.destroy()
    host.remove()
  }
  vi.useRealTimers()
})

describe('IssueStatusIcon', () => {
  it('draws the state on the link once its status arrives', async () => {
    const ed = createEditor(LINK)
    expect(icons(ed)).toEqual([])
    await statusesArrive()
    expect(icons(ed)).toEqual(['pr_merged:label'])
    expect(statusCalls()).toEqual([['fetch_issue_statuses', { urls: [PR] }]])
  })

  it('changes neither the document, its history nor what is saved', async () => {
    const ed = createEditor(LINK)
    const before = ed.state.doc
    await statusesArrive()
    expect(icons(ed)).toEqual(['pr_merged:label'])
    expect(ed.state.doc).toBe(before)
    expect(markdown(ed)).toBe(LINK)
    expect(ed.view.dom.querySelector('p')?.textContent).toBe('see label end')
    expect(undoDepth(ed.state)).toBe(0)
    expect(onUpdate).not.toHaveBeenCalled()
    // The control: an edit is an update and an undo step.
    type(ed, 'X')
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(undoDepth(ed.state)).toBe(1)
  })

  it('asks for nothing and draws nothing while no integration is configured', async () => {
    queryClient.setQueryData(integrationsQueryKey, [])
    const ed = createEditor(LINK)
    await statusesArrive()
    expect(icons(ed)).toEqual([])
    expect(statusCalls()).toEqual([])
  })

  it('asks only about links on a configured host, once per address', async () => {
    const ed = createEditor(
      `[a](${PR}) [b](https://gitlab.com/g/p/-/issues/1) [c](${PR}) [d](#heading) plain`,
    )
    await statusesArrive()
    expect(statusCalls()).toEqual([['fetch_issue_statuses', { urls: [PR] }]])
    expect(icons(ed)).toEqual(['pr_merged:a', 'pr_merged:c'])
  })

  it('draws a link the provider knows nothing about as before', async () => {
    const ed = createEditor('[x](https://github.com/o/r/issues/404)')
    await statusesArrive()
    expect(statusCalls()).toHaveLength(1)
    expect(icons(ed)).toEqual([])
  })

  it('follows the integrations list: added, the icon appears; removed, it goes', async () => {
    queryClient.setQueryData(integrationsQueryKey, [])
    const ed = createEditor(LINK)
    await statusesArrive()
    expect(icons(ed)).toEqual([])
    queryClient.setQueryData(integrationsQueryKey, [GITHUB])
    await statusesArrive()
    expect(icons(ed)).toEqual(['pr_merged:label'])
    queryClient.setQueryData(integrationsQueryKey, [])
    await statusesArrive()
    expect(icons(ed)).toEqual([])
  })

  it('redraws when a status is read again after the integrations changed', async () => {
    const ed = createEditor(LINK)
    await statusesArrive()
    answerStatuses({ [PR]: 'pr_closed' })
    await queryClient.invalidateQueries({ queryKey: ['issue-status'] })
    await statusesArrive()
    expect(icons(ed)).toEqual(['pr_closed:label'])
  })

  it('keeps the icon through typing elsewhere, and on the label as it grows', async () => {
    const ed = createEditor(LINK)
    await statusesArrive()
    ed.commands.setTextSelection(1)
    type(ed, 'X')
    expect(icons(ed)).toEqual(['pr_merged:label'])
    ed.commands.setTextSelection(8)
    type(ed, 'Y')
    expect(icons(ed)).toEqual(['pr_merged:laYbel'])
    expect(statusCalls()).toHaveLength(1)
  })

  it('keeps the icon while a status the cache dropped is read again', async () => {
    const ed = createEditor(LINK)
    await statusesArrive()
    queryClient.removeQueries({ queryKey: ['issue-status'] })
    answerStatuses({ [PR]: 'pr_closed' })
    type(ed, 'X')
    expect(icons(ed)).toEqual(['pr_merged:label'])
    await statusesArrive()
    expect(icons(ed)).toEqual(['pr_closed:label'])
  })

  it('asks about a link typed in later', async () => {
    const ed = createEditor('see')
    await statusesArrive()
    expect(statusCalls()).toEqual([])
    ed.commands.setContent(parse(`[i](${ISSUE})`) as unknown as Record<string, unknown>)
    await statusesArrive()
    expect(icons(ed)).toEqual(['issue_open:i'])
  })

  it('draws one icon per link, after the last of its text', async () => {
    const ed = createEditor(`[one **two** three](${PR}) [*four*](${ISSUE})`)
    await statusesArrive()
    expect(icons(ed)).toEqual(['pr_merged: three', 'issue_open:four'])
  })

  it('draws an icon on each of two links with nothing between them', async () => {
    const ed = createEditor(`[a](${PR})[b](${ISSUE})`)
    await statusesArrive()
    expect(icons(ed)).toEqual(['pr_merged:a', 'issue_open:b'])
  })

  it('names the state for assistive tech, as the static link’s name does', async () => {
    const ed = createEditor(LINK)
    await statusesArrive()
    const icon = ed.view.dom.querySelector('a.external-link [data-issue-state]')
    expect(icon?.getAttribute('data-issue-label')).toBe(t('link.issueState.prMerged'))
  })

  it('draws every status of a batch in one redraw', async () => {
    const ed = createEditor(`[a](${PR}) [b](${ISSUE}) [c](https://github.com/o/r/pull/8)`)
    answerStatuses({
      [PR]: 'pr_merged',
      [ISSUE]: 'issue_open',
      'https://github.com/o/r/pull/8': 'pr_draft',
    })
    const transactions = vi.fn()
    ed.on('transaction', transactions)
    await statusesArrive()
    expect(icons(ed)).toEqual(['pr_merged:a', 'issue_open:b', 'pr_draft:c'])
    expect(statusCalls()).toHaveLength(1)
    expect(transactions).toHaveBeenCalledTimes(1)
  })

  it('shows nothing, and logs, when reading the statuses fails', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    mockedInvoke.mockImplementation(
      mockInvokeCommands({ fetch_issue_statuses: () => Promise.reject(new Error('offline')) }),
    )
    const ed = createEditor(LINK)
    await statusesArrive()
    expect(icons(ed)).toEqual([])
    expect(markdown(ed)).toBe(LINK)
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('stops listening once the editor is destroyed', async () => {
    const cache = queryClient.getQueryCache()
    expect(cache.hasListeners()).toBe(false)
    const ed = createEditor(LINK)
    expect(cache.hasListeners()).toBe(true)
    editors.pop()?.host.remove()
    ed.destroy()
    expect(cache.hasListeners()).toBe(false)
    // The answer to the request it had made lands on no view.
    await statusesArrive()
    expect(statusCalls()).toHaveLength(1)
  })

  it('draws a status that arrives mid-composition once the composition ends', async () => {
    const ed = createEditor(LINK)
    ed.view.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    const transactions = vi.fn()
    ed.on('transaction', transactions)
    await statusesArrive()
    // Not even an empty transaction: the view would touch the DOM the IME is composing in.
    expect(transactions).not.toHaveBeenCalled()
    type(ed, 'あ')
    expect(transactions).toHaveBeenCalledTimes(1)
    expect(icons(ed)).toEqual([])
    ed.view.dom.dispatchEvent(new Event('compositionend', { bubbles: true }))
    await statusesArrive()
    expect(icons(ed)).toEqual(['pr_merged:label'])
  })
})

describe('IssueStatusIcon with the Markdown syntax revealed', () => {
  beforeEach(() => {
    writePreference(PREFERENCES.revealMarkdownSyntax, true)
  })

  function markers(ed: Editor): string[] {
    return [...ed.view.dom.querySelectorAll('.md-reveal-marker')].map((el) => el.textContent ?? '')
  }

  it('draws the link’s brackets around the label and its icon', async () => {
    const ed = createEditor(LINK)
    await statusesArrive()
    ed.commands.setTextSelection(7)
    expect(markers(ed)).toEqual(['[', `](${PR})`])
    expect(icons(ed)).toEqual(['pr_merged:label'])
    expect(ed.view.dom.querySelector('p')?.textContent).toBe(LINK)
    ed.commands.setTextSelection(12)
    expect(markers(ed)).toEqual([])
    expect(icons(ed)).toEqual(['pr_merged:label'])
  })

  it('ArrowRight at the label’s end still steps past ](url)', async () => {
    const ed = createEditor(LINK)
    await statusesArrive()
    ed.commands.setTextSelection(10)
    expect(pressKey(ed, 'ArrowRight')).toBe(true)
    expect(ed.state.selection.from).toBe(10)
    type(ed, 'X')
    expect(markdown(ed)).toBe(`see [label](${PR})X end`)
    expect(icons(ed)).toEqual(['pr_merged:label'])
  })

  it('a status arriving leaves the caret on its side of ](url)', async () => {
    const ed = createEditor(LINK)
    ed.commands.setTextSelection(10)
    expect(pressKey(ed, 'ArrowRight')).toBe(true)
    await statusesArrive()
    expect(icons(ed)).toEqual(['pr_merged:label'])
    expect(markers(ed)).toEqual(['[', `](${PR})`])
    type(ed, 'X')
    expect(markdown(ed)).toBe(`see [label](${PR})X end`)
  })

  it('ArrowLeft past ](url) still steps back inside the link', async () => {
    const ed = createEditor(LINK)
    await statusesArrive()
    ed.commands.setTextSelection(11)
    pressKey(ed, 'ArrowLeft')
    expect(pressKey(ed, 'ArrowLeft')).toBe(true)
    type(ed, 'X')
    expect(markdown(ed)).toBe(`see [labelX](${PR}) end`)
    expect(icons(ed)).toEqual(['pr_merged:labelX'])
  })

  it('Backspace after ](url) still unlinks the label, and the icon goes with the link', async () => {
    const ed = createEditor(LINK)
    await statusesArrive()
    ed.commands.setTextSelection(11)
    pressKey(ed, 'ArrowLeft')
    expect(pressKey(ed, 'Backspace')).toBe(true)
    expect(markdown(ed)).toBe('see label end')
    expect(icons(ed)).toEqual([])
  })
})
