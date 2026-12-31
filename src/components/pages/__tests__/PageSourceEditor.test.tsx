/**
 * PageSourceEditor + PageSourceConflictDialog — Edit as Markdown.
 *
 * The buffer is the real TipTap editor (`PageSourceBuffer`), its lines under
 * their block ids. Keys go through the keyboard; whole edits go through the
 * editor's own transactions, as typing does. The save paths that change the
 * page run against the REAL tauri-mock dispatch and re-read the page's buffer
 * afterwards; the paths that only decide what to show stub the IPCs.
 *
 * The toolbar above the buffer is stubbed out: no test here presses it, and
 * it renders its tooltip-wrapped buttons again on every keystroke.
 * `PageSourceToolbar.test.tsx` renders this editor with it.
 */

import type { InvokeArgs } from '@tauri-apps/api/core'
import { invoke } from '@tauri-apps/api/core'
import { writeText as pluginWriteText } from '@tauri-apps/plugin-clipboard-manager'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/core'
import type React from 'react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { type CommandReturns, deferred, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { PageSourceConflictDialog } from '@/components/pages/PageSourceConflictDialog'
import { PageSourceEditor, refusedLine } from '@/components/pages/PageSourceEditor'
import { readLines, type SourceLines } from '@/editor/source-buffer'
import { runBackChain } from '@/lib/back-chain'
import type { PageBuffer } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { diffLines } from '@/lib/line-diff'
import { logger } from '@/lib/logger'
import { PREFERENCES, writePreference } from '@/lib/preferences'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { opLog, pageAliases, SEED_IDS, seedBlocks } from '@/lib/tauri-mock/seed'
import { useNavigationStore } from '@/stores/navigation'
import { createPageBlockStore, PageBlockContext } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { selectPageStack, useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'
// The lazily imported buffer is loaded with the file, not inside the first
// test's wait for it (see `PageSourceToolbar.test.tsx`).
import '@/components/pages/PageSourceBuffer'

vi.mock('@/components/pages/PageSourceToolbar', () => ({ PageSourceToolbar: () => null }))

const mockUsePhoneLayout = vi.hoisted(() => vi.fn(() => false))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: mockUsePhoneLayout }))
const mockUseKeyboardHints = vi.hoisted(() => vi.fn(() => true))
vi.mock('@/hooks/useKeyboardHints', () => ({ useKeyboardHints: mockUseKeyboardHints }))

// The real diff, counted: the Changes view's laziness is how often it runs.
vi.mock('@/lib/line-diff', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/line-diff')>()
  return { ...actual, diffLines: vi.fn(actual.diffLines) }
})

const mockedInvoke = vi.mocked(invoke)

const PAGE_ID = '01J00000000000000000000PAG'
const A = '01J0000000000000000000000A'
const B = '01J0000000000000000000000B'
const C = '01J0000000000000000000000C'
const BUFFER: PageBuffer = {
  source: `- first ^${A}\n- second ^${B}\n`,
  text: '- first\n- second\n',
  line_ids: [A, B, null],
}
const draftKey = (pageId = PAGE_ID): string => `agaric-page-source-draft:${pageId}`
const WELCOME = 'Welcome to Agaric!'
const HELLO = 'Hello, Agaric!'

function report(
  overrides: Partial<CommandReturns['apply_page_source']> = {},
): CommandReturns['apply_page_source'] {
  return {
    op_refs: [{ device_id: 'dev1', seq: 1 }],
    created: 0,
    edited: 0,
    moved: 0,
    deleted: 0,
    properties_set: 0,
    properties_deleted: 0,
    names_created: [],
    warnings: [],
    ...overrides,
  }
}

/** `get_page_buffer` answers BUFFER; `apply_page_source` as given. */
function stubSource(applyPageSource: () => unknown = () => report()): void {
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      get_page_buffer: () => BUFFER,
      apply_page_source: applyPageSource as () => CommandReturns['apply_page_source'],
      load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
    }),
  )
}

/** Every IPC goes to the real tauri-mock; returns the seeded page's buffer. */
function routeToMockBackend(): PageBuffer {
  seedBlocks()
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  return pageBuffer(SEED_IDS.PAGE_GETTING_STARTED)
}

function pageBuffer(pageId: string): PageBuffer {
  return dispatch('get_page_buffer', { pageId }) as PageBuffer
}

function renderEditor(pageId = PAGE_ID) {
  const onClose = vi.fn()
  const store = createPageBlockStore(pageId)
  const utils = render(
    <PageBlockContext.Provider value={store}>
      <PageSourceEditor pageId={pageId} onClose={onClose} onSwitchToPage={vi.fn()} />
    </PageBlockContext.Provider>,
  )
  return { ...utils, onClose, store }
}

async function loadedEditor(): Promise<HTMLElement> {
  return screen.findByRole('textbox', { name: t('pageSource.editorLabel') })
}

/**
 * Runs `type` on a fake clock, then lets the typing pause go by at once: the
 * draft write and the diff wait for it, as does the ULID title lookup. The
 * clock also runs on its own, for `userEvent`'s zero-delay waits.
 */
async function typingPause(type: () => void | Promise<void>): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  try {
    await type()
    await act(() => vi.advanceTimersByTimeAsync(300))
  } finally {
    vi.useRealTimers()
  }
}

function editorOf(box: HTMLElement): Editor {
  return (box as HTMLElement & { editor: Editor }).editor
}

function bufferOf(box: HTMLElement): SourceLines {
  return readLines(editorOf(box).state.doc)
}

/** The first line holding `find`: its text and where that starts. */
function lineOf(ed: Editor, find: string): { text: string; start: number } {
  let found: { text: string; start: number } | null = null
  ed.state.doc.forEach((line, offset) => {
    if (found === null && line.textContent.includes(find)) {
      found = { text: line.textContent, start: offset + 1 }
    }
  })
  if (found === null) throw new Error(`no line holds ${find}`)
  return found
}

/** Replace `find`, within one line, with `replacement`, as typing over it does. */
function edit(box: HTMLElement, find: string, replacement: string): void {
  const ed = editorOf(box)
  const { start, text } = lineOf(ed, find)
  const from = start + text.indexOf(find)
  act(() => {
    ed.view.dispatch(ed.state.tr.insertText(replacement, from, from + find.length))
  })
}

/** Remove the line holding `find`, line break and all. */
function deleteLine(box: HTMLElement, find: string): void {
  const ed = editorOf(box)
  const { start, text } = lineOf(ed, find)
  act(() => {
    ed.view.dispatch(ed.state.tr.delete(start, start + text.length + 2))
  })
}

/** Put the caret at the end of the line holding `find`, or of the buffer. */
function caretAtEnd(box: HTMLElement, find?: string): void {
  const ed = editorOf(box)
  act(() => {
    if (find === undefined) ed.commands.focus('end')
    else {
      const { start, text } = lineOf(ed, find)
      ed.commands.focus(start + text.length)
    }
  })
}

/** Save, labelled with the count of changes once there are any. */
function saveButton(): HTMLElement {
  return screen.getByRole('button', { name: /^Save(?: \(\d+ changes?\))?$/ })
}

function applyCalls(): unknown[] {
  return mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'apply_page_source').map(([, a]) => a)
}

interface ReportOptions {
  description?: React.ReactNode
  duration?: number
  action?: { label: string; onClick: () => void }
}

/** The one save report shown, a success or (with warnings) a warning toast. */
function saveReport(): { message: string; options: ReportOptions } {
  const calls = [...vi.mocked(toast.success).mock.calls, ...vi.mocked(toast.warning).mock.calls]
  expect(calls).toHaveLength(1)
  const [message, options] = calls[0] as [string, ReportOptions]
  return { message, options }
}

/** The report's body, rendered on its own. */
function renderReportBody(options: ReportOptions): HTMLElement {
  const { container } = render(<div data-testid="report-body">{options.description}</div>)
  return container
}

/** Open the seeded page, edit the buffer and save it with Ctrl+S. */
async function saveSeededPage(change: (box: HTMLElement) => void) {
  const base = routeToMockBackend()
  const rendered = renderEditor(SEED_IDS.PAGE_GETTING_STARTED)
  const user = userEvent.setup()
  const box = await loadedEditor()
  change(box)
  await user.keyboard('{Control>}s{/Control}')
  await waitFor(() => {
    expect(rendered.onClose).toHaveBeenCalledOnce()
  })
  return { ...rendered, base, user }
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
  useUndoStore.setState({ pages: new Map() })
  useNavigationStore.setState({ currentView: 'page-editor', selectedBlockId: null })
  useTabsStore.setState({ tabs: [{ id: '0', pageStack: [], label: '' }], activeTabIndex: 0 })
  stubSource()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('PageSourceEditor loading', () => {
  it('shows the page’s text in a focused textbox, each block’s id on the line it starts on and none in the text', async () => {
    const buffer = routeToMockBackend()
    renderEditor(SEED_IDS.PAGE_GETTING_STARTED)

    const box = await loadedEditor()

    expect(bufferOf(box)).toEqual({ text: buffer.text, lineIds: buffer.line_ids })
    expect(box).toHaveTextContent(WELCOME)
    expect(box.textContent).not.toContain('^')
    expect(
      [...box.querySelectorAll('[data-block-id]')].map((line) =>
        line.getAttribute('data-block-id'),
      ),
    ).toEqual([
      SEED_IDS.BLOCK_GS_1,
      SEED_IDS.BLOCK_GS_2,
      SEED_IDS.BLOCK_GS_3,
      SEED_IDS.BLOCK_GS_4,
      SEED_IDS.BLOCK_GS_5,
    ])
    await waitFor(() => expect(box).toHaveFocus())
    expect(box).toHaveAttribute('aria-multiline', 'true')
    expect(box).toHaveAttribute('data-testid', 'page-source-editor')
  })

  it('leaves the caret in a field gone to before the text arrives', async () => {
    const title = document.createElement('input')
    document.body.append(title)
    onTestFinished(() => title.remove())
    renderEditor()
    title.focus()

    const box = await loadedEditor()

    expect(title).toHaveFocus()
    expect(box).not.toHaveFocus()
  })

  it('a rejected load shows the load-failed alert, logs, and Close closes', async () => {
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {})
    const failure = { kind: 'not_found', message: `page '${PAGE_ID}' not found` }
    mockedInvoke.mockImplementation(
      mockInvokeCommands({ get_page_buffer: () => Promise.reject(failure) }),
    )
    const user = userEvent.setup()
    const { onClose } = renderEditor()

    expect(await screen.findByRole('alert')).toHaveTextContent(t('pageSource.loadFailed'))
    expect(errorSpy).toHaveBeenCalledWith(
      'PageSourceEditor',
      'Failed to load page source',
      { pageId: PAGE_ID },
      failure,
    )
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: t('ui.close') }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('has no a11y violations once loaded', async () => {
    const { container } = renderEditor()
    await loadedEditor()

    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })

  it('where no keyboard has shown itself, the hint names no key of one', async () => {
    mockUseKeyboardHints.mockReturnValue(false)
    onTestFinished(() => void mockUseKeyboardHints.mockReturnValue(true))
    renderEditor()

    const box = await loadedEditor()
    expect(box).toHaveAccessibleDescription(t('pageSource.hintTouch'))
    expect(box).not.toHaveAccessibleDescription(/Shift|Escape/)
  })

  it('with no draft restored, is described by the hint alone', async () => {
    renderEditor()
    const box = await loadedEditor()

    expect(box).toHaveAccessibleDescription(t('pageSource.hint'))
  })
})

describe('PageSourceEditor saving', () => {
  it('Save writes the edited text with each line’s id, closes, and the page reads back as the buffer', async () => {
    const base = routeToMockBackend()
    const { BLOCK_GS_1, PAGE_GETTING_STARTED } = SEED_IDS
    const user = userEvent.setup()
    const { onClose, store } = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()

    edit(box, WELCOME, HELLO)
    await user.click(saveButton())

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    const text = base.text.replace(WELCOME, HELLO)
    expect(applyCalls()).toEqual([
      {
        pageId: PAGE_GETTING_STARTED,
        source: text,
        baseSource: base.source,
        merge: false,
        lineIds: base.line_ids,
      },
    ])
    expect(pageBuffer(PAGE_GETTING_STARTED)).toEqual({ ...base, text, source: expect.any(String) })
    expect(store.getState().blocksById.get(BLOCK_GS_1)?.content).toBe(
      'Hello, Agaric! This is your personal knowledge base.',
    )
    expect(useUndoStore.getState().pages.get(PAGE_GETTING_STARTED)?.undoStack).toHaveLength(1)
  })

  it('a line whose first word is cut and retyped saves as the same block, which a ((ref)) still finds', async () => {
    routeToMockBackend()
    const { BLOCK_GS_1, BLOCK_QN_2, PAGE_GETTING_STARTED } = SEED_IDS
    dispatch('edit_block', { blockId: BLOCK_QN_2, toText: `See ((${BLOCK_GS_1})).` })
    const user = userEvent.setup()
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()
    const ed = editorOf(box)
    const { start } = lineOf(ed, WELCOME)

    act(() => {
      ed.commands.setTextSelection({ from: start, to: start + 'Welcome'.length })
      box.dispatchEvent(
        new ClipboardEvent('cut', {
          clipboardData: new DataTransfer(),
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    act(() => {
      ed.view.dispatch(ed.state.tr.insertText('Hello, welcome', start))
    })
    await user.click(saveButton())

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    const referrer = dispatch('get_block', { blockId: BLOCK_QN_2 }) as { content: string }
    const target = /\(\(([0-9A-Z]{26})\)\)/.exec(referrer.content)?.[1]
    expect(dispatch('get_block', { blockId: target })).toMatchObject({
      content: 'Hello, welcome to Agaric! This is your personal knowledge base.',
      deleted_at: null,
    })
  })

  it('Enter at the end of a paragraph starts a block after a blank line, which saves as a new block after it', async () => {
    const base = routeToMockBackend()
    const { BLOCK_GS_1, BLOCK_GS_2, PAGE_GETTING_STARTED } = SEED_IDS
    const user = userEvent.setup()
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()

    caretAtEnd(box, WELCOME)
    await user.keyboard('{Enter}')
    await user.keyboard('Added by Enter')
    const at = base.line_ids.indexOf(BLOCK_GS_1)
    expect(
      bufferOf(box)
        .text.split('\n')
        .slice(at, at + 5),
    ).toEqual([
      expect.stringMatching(/^Welcome/),
      '',
      'Added by Enter',
      '',
      expect.stringMatching(/^Use the sidebar/),
    ])
    await user.keyboard('{Control>}s{/Control}')

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    const saved = pageBuffer(PAGE_GETTING_STARTED)
    expect(saved.text.split('\n')[at + 2]).toBe('Added by Enter')
    const added = saved.line_ids[at + 2] as string
    expect([saved.line_ids[at], saved.line_ids[at + 4]]).toEqual([BLOCK_GS_1, BLOCK_GS_2])
    expect(base.line_ids).not.toContain(added)
    expect(dispatch('get_block', { blockId: added })).toMatchObject({ content: 'Added by Enter' })
  })

  it('with the buffer unchanged Save is off, and Ctrl+S closes without any IPC', async () => {
    const user = userEvent.setup()
    const { onClose } = renderEditor()
    await loadedEditor()

    expect(saveButton()).toBeDisabled()
    expect(saveButton()).toHaveAccessibleName(t('action.save'))
    await user.keyboard('{Control>}s{/Control}')

    expect(onClose).toHaveBeenCalledOnce()
    expect(mockedInvoke.mock.calls.map(([cmd]) => cmd)).toEqual(['get_page_buffer'])
  })

  it.each([
    ['Ctrl+S', { ctrlKey: true }],
    ['Cmd+S', { metaKey: true }],
  ])('%s in the buffer saves, and the browser does not see it', async (_, modifier) => {
    const base = routeToMockBackend()
    const { PAGE_GETTING_STARTED } = SEED_IDS
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()
    edit(box, WELCOME, HELLO)

    const notPrevented = fireEvent.keyDown(box, { key: 's', ...modifier })

    expect(notPrevented).toBe(false)
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    expect(pageBuffer(PAGE_GETTING_STARTED).text).toBe(base.text.replace(WELCOME, HELLO))
  })

  it('a second Ctrl+S while the save is in flight does not save again', async () => {
    const base = routeToMockBackend()
    const gate = deferred<void>()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'apply_page_source') await gate.promise
      return dispatch(cmd, args)
    })
    const { PAGE_GETTING_STARTED } = SEED_IDS
    const user = userEvent.setup()
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    edit(await loadedEditor(), WELCOME, HELLO)

    await user.keyboard('{Control>}ss{/Control}')
    gate.resolve()

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(pageBuffer(PAGE_GETTING_STARTED).text).toBe(base.text.replace(WELCOME, HELLO))
    expect(useUndoStore.getState().pages.get(PAGE_GETTING_STARTED)?.undoStack).toHaveLength(1)
  })

  it('disables Save and makes the buffer read-only while the save is in flight', async () => {
    const pending = deferred<CommandReturns['apply_page_source']>()
    stubSource(() => pending.promise)
    const user = userEvent.setup()
    const { onClose } = renderEditor()
    const box = await loadedEditor()
    edit(box, 'first', 'first x')

    await user.click(saveButton())

    expect(saveButton()).toBeDisabled()
    await waitFor(() => expect(box).toHaveAttribute('contenteditable', 'false'))
    expect(box).toHaveAttribute('aria-readonly', 'true')
    pending.resolve(report())
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
  })

  it('lists the save warnings one per line in a warning report that stays until dismissed', async () => {
    const warnings = ['line 2: a copy of the block on line 1; saved as a new block', 'second']
    stubSource(() => report({ warnings }))
    const user = userEvent.setup()
    const { onClose } = renderEditor()
    edit(await loadedEditor(), 'first', 'first x')

    await user.click(saveButton())

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled()
    const { message, options } = saveReport()
    expect(message).toBe(t('pageSource.saved'))
    expect(options.duration).toBe(Number.POSITIVE_INFINITY)
    const body = renderReportBody(options)
    expect(within(body).getByText(t('pageSource.reportWarnings'))).toBeInTheDocument()
    expect(
      within(body)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(warnings)
    expect(within(body).queryByText(/deleted/)).not.toBeInTheDocument()
  })

  describe('a ULID that resolves to nothing (#5686)', () => {
    const GONE = '01J000000000000000000000GN'
    const KNOWN = '01J0000000000000000000HERE'
    /** ULID-shaped, but `O` is not Crockford: nothing can resolve it. */
    const MALFORMED = '01J000000000000000000000OO'

    beforeEach(() => {
      useResolveStore.setState({ cache: new Map(), version: 0 })
    })

    function stubResolving(rows: CommandReturns['batch_resolve']) {
      const batchResolve = vi.fn(() => rows)
      mockedInvoke.mockImplementation(
        mockInvokeCommands({
          get_page_buffer: () => BUFFER,
          apply_page_source: () => report(),
          load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
          batch_resolve: batchResolve,
        }),
      )
      return batchResolve
    }

    it('Save warns, naming each one once, and saves anyway', async () => {
      stubResolving([])
      const user = userEvent.setup()
      const { onClose } = renderEditor()
      edit(await loadedEditor(), 'first', `first ((${GONE})) [[${MALFORMED}]] ((${GONE}))`)

      await user.click(saveButton())

      await waitFor(() => {
        expect(onClose).toHaveBeenCalledOnce()
      })
      expect(applyCalls()).toHaveLength(1)
      await waitFor(() => {
        expect(vi.mocked(toast.warning)).toHaveBeenCalledWith(
          t('pageSource.unresolvedTokens', {
            count: 2,
            tokens: `((${GONE})), [[${MALFORMED}]]`,
          }),
        )
      })
    })

    it('tells assistive tech the title of the one the cursor touches', async () => {
      stubResolving([{ id: KNOWN, title: 'Known', block_type: 'content', deleted: false }])
      renderEditor()
      const box = await loadedEditor()
      await typingPause(() => edit(box, 'first', `first ((${KNOWN}))`))
      const status = screen.getByRole('status')

      caretAtEnd(box, 'first')
      await waitFor(() => {
        expect(status).toHaveTextContent(t('pageSource.ulidHint', { title: 'Known' }))
      })
      caretAtEnd(box, 'second')
      expect(status).toHaveTextContent(/^$/)
    })

    it('Save warns of nothing when every one resolves', async () => {
      const batchResolve = stubResolving([
        { id: KNOWN, title: 'Known', block_type: 'content', deleted: false },
      ])
      const user = userEvent.setup()
      const { onClose } = renderEditor()
      edit(await loadedEditor(), 'first', `first ((${KNOWN}))`)

      await user.click(saveButton())

      await waitFor(() => {
        expect(onClose).toHaveBeenCalledOnce()
      })
      await waitFor(() => {
        expect(batchResolve).toHaveBeenCalled()
      })
      expect(vi.mocked(toast.warning)).not.toHaveBeenCalled()
    })
  })

  it('a rejected save shows the backend message inline, logs, and keeps the buffer open', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const failure = { kind: 'validation', message: 'the save would nest a block too deep' }
    stubSource(() => Promise.reject(failure))
    const user = userEvent.setup()
    const { onClose } = renderEditor()
    const box = await loadedEditor()
    edit(box, 'second', 'second, edited')

    await user.click(saveButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(failure.message)
    expect(bufferOf(box)).toEqual({ text: '- first\n- second, edited\n', lineIds: [A, B, null] })
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(warnSpy).toHaveBeenCalledWith(
      'PageSourceEditor',
      'Failed to save page source',
      { pageId: PAGE_ID },
      failure,
    )
  })

  it('a refusal naming a line selects that line of the buffer (#5160 X3)', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const failure = { kind: 'validation', message: "line 2: 'due' takes a date" }
    stubSource(() => Promise.reject(failure))
    const user = userEvent.setup()
    renderEditor()
    const box = await loadedEditor()
    edit(box, 'first', 'first x')
    caretAtEnd(box, 'first x')

    await user.click(saveButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(failure.message)
    await waitFor(() => expect(box).toHaveFocus())
    const { from, to } = editorOf(box).state.selection
    expect(editorOf(box).state.doc.textBetween(from, to)).toBe('- second')
    expect(lineOf(editorOf(box), '- second').start).toBe(from)
  })

  it('a coded refusal naming a line shows its sentence and selects that line', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const failure = {
      kind: 'validation',
      code: 'InvalidRepeatRule',
      message: "line 2: repeat rule 'nope' is not valid: the unit must be one of d, w, m, y",
    }
    stubSource(() => Promise.reject(failure))
    const user = userEvent.setup()
    renderEditor()
    const box = await loadedEditor()
    edit(box, 'first', 'first x')
    caretAtEnd(box, 'first x')

    await user.click(saveButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(t('errorCode.invalidRepeatRule'))
    await waitFor(() => expect(box).toHaveFocus())
    const { from, to } = editorOf(box).state.selection
    expect(editorOf(box).state.doc.textBetween(from, to)).toBe('- second')
  })

  it('a refusal naming a line, saved from Changes, goes back to Edit with that line selected', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const failure = { kind: 'validation', message: "line 2: 'due' takes a date" }
    stubSource(() => Promise.reject(failure))
    const user = userEvent.setup()
    renderEditor()
    const box = await loadedEditor()
    edit(box, 'first', 'first x')
    await user.click(screen.getByRole('tab', { name: t('pageSource.changes') }))
    expect(box).not.toBeVisible()

    await user.click(saveButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(failure.message)
    expect(screen.getByRole('tab', { name: t('pageSource.modeEdit') })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(box).toBeVisible()
    await waitFor(() => expect(box).toHaveFocus())
    const { from, to } = editorOf(box).state.selection
    expect(editorOf(box).state.doc.textBetween(from, to)).toBe('- second')
  })
})

describe('PageSourceEditor front matter (#5160 S8)', () => {
  const FRONT_MATTER = ['---', 'aliases: [getting-started, gs]', '---', '']

  it('opens with the page’s front matter first, its lines carrying no id, and saving it unchanged writes nothing', async () => {
    const base = routeToMockBackend()
    const { BLOCK_GS_1, PAGE_GETTING_STARTED } = SEED_IDS
    const ops = opLog.length
    const user = userEvent.setup()
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()

    const { text, lineIds } = bufferOf(box)
    expect(text.split('\n').slice(0, FRONT_MATTER.length)).toEqual(FRONT_MATTER)
    expect(lineIds.slice(0, FRONT_MATTER.length + 1)).toEqual([null, null, null, null, BLOCK_GS_1])
    await user.keyboard('{Control>}s{/Control}')

    expect(onClose).toHaveBeenCalledOnce()
    expect(applyCalls()).toEqual([])
    expect(opLog).toHaveLength(ops)
    expect(pageBuffer(PAGE_GETTING_STARTED)).toEqual(base)
  })

  it('an alias typed into the front matter is saved, and the block edited under it is the save’s one block write', async () => {
    const base = routeToMockBackend()
    const { PAGE_GETTING_STARTED } = SEED_IDS
    const ops = opLog.length
    const user = userEvent.setup()
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()

    edit(box, 'aliases: [getting-started, gs]', 'aliases: [getting-started, gs, handbook]')
    edit(box, WELCOME, HELLO)
    await user.click(saveButton())

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    expect(pageAliases.get(PAGE_GETTING_STARTED)?.toSorted()).toEqual([
      'getting-started',
      'gs',
      'handbook',
    ])
    expect(pageBuffer(PAGE_GETTING_STARTED)).toEqual({
      ...base,
      text: base.text.replace('gs]', 'gs, handbook]').replace(WELCOME, HELLO),
      source: expect.any(String),
    })
    expect(opLog.slice(ops).map((op) => op.op_type)).toEqual(['edit_block', 'add_page_alias'])
  })
})

describe('refusedLine', () => {
  it('is the line, counted from 0, the message starts by naming', () => {
    expect(refusedLine('line 1: x')).toBe(0)
    expect(refusedLine('line 12: x')).toBe(11)
  })

  it('is null for a message that names no line first', () => {
    for (const message of ['x', 'block 2: x', 'see line 2: x', 'line two: x']) {
      expect(refusedLine(message)).toBeNull()
    }
  })
})

describe('PageSourceEditor emptying the page', () => {
  it('asks before deleting every block: Cancel keeps the buffer, Delete all saves it', async () => {
    const base = routeToMockBackend()
    const { PAGE_GETTING_STARTED } = SEED_IDS
    const user = userEvent.setup()
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()
    act(() => {
      editorOf(box).chain().selectAll().deleteSelection().insertContent('  ').run()
    })

    const save = saveButton()
    await user.click(save)
    const confirm = await screen.findByRole('alertdialog', {
      name: t('pageSource.deleteAllTitle'),
    })
    await user.click(within(confirm).getByRole('button', { name: t('dialog.cancel') }))

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
    await waitFor(() => expect(save).toHaveFocus())
    expect(pageBuffer(PAGE_GETTING_STARTED)).toEqual(base)
    expect(bufferOf(box).text).toBe('  ')
    expect(onClose).not.toHaveBeenCalled()

    await user.click(saveButton())
    const deleteAll = within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: t('pageSource.deleteAll'),
    })
    expect(deleteAll).not.toHaveClass('bg-destructive')
    await user.click(deleteAll)

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    expect(pageBuffer(PAGE_GETTING_STARTED).text).toBe('')
  })
})

describe('PageSourceEditor when the page changed elsewhere', () => {
  const ELSEWHERE = 'Edited on another device'

  /** Opens the seeded page, edits the buffer, changes a block behind its back, and saves. */
  async function saveOverAChange(
    change: (box: HTMLElement) => void = (box) => edit(box, WELCOME, HELLO),
  ) {
    const base = routeToMockBackend()
    const { BLOCK_GS_3, PAGE_GETTING_STARTED } = SEED_IDS
    const user = userEvent.setup()
    const rendered = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()
    await typingPause(() => change(box))
    const edited = bufferOf(box)
    dispatch('edit_block', { blockId: BLOCK_GS_3, toText: ELSEWHERE })
    const current = pageBuffer(PAGE_GETTING_STARTED)

    await user.click(saveButton())
    const dialog = await screen.findByRole('dialog', { name: t('pageSource.conflictTitle') })
    return { ...rendered, base, box, current, dialog, edited, user }
  }

  it('opens the conflict dialog listing what changed since the buffer was loaded, without ids', async () => {
    const { dialog, onClose } = await saveOverAChange()

    const row = within(dialog).getByText(ELSEWHERE)
    expect(row.closest('li')).toHaveTextContent(t('pageSource.changeChanged'))
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(1)
    expect(within(dialog).getByRole('list')).not.toHaveTextContent('^')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Overwrite saves the buffer against the page as it is now, and the buffer wins', async () => {
    const { base, current, dialog, edited, onClose, user } = await saveOverAChange()
    const { PAGE_GETTING_STARTED } = SEED_IDS

    await user.click(within(dialog).getByRole('button', { name: t('pageSource.overwrite') }))

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    const save = {
      pageId: PAGE_GETTING_STARTED,
      source: edited.text,
      lineIds: edited.lineIds,
    }
    expect(applyCalls()).toEqual([
      { ...save, baseSource: base.source, merge: false },
      { ...save, baseSource: current.source, merge: false },
    ])
    expect(pageBuffer(PAGE_GETTING_STARTED).text).toBe(edited.text)
  })

  it('Merge saves the buffer against its own base with the change made elsewhere folded in, as one undo entry', async () => {
    const { current, dialog, onClose, user } = await saveOverAChange()
    const { PAGE_GETTING_STARTED } = SEED_IDS
    expect(localStorage.getItem(draftKey(PAGE_GETTING_STARTED))).not.toBeNull()

    await user.click(within(dialog).getByRole('button', { name: t('pageSource.merge') }))

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    expect(pageBuffer(PAGE_GETTING_STARTED)).toEqual({
      ...current,
      text: current.text.replace(WELCOME, HELLO),
      source: expect.any(String),
    })
    expect(useUndoStore.getState().pages.get(PAGE_GETTING_STARTED)?.undoStack).toHaveLength(1)
    expect(localStorage.getItem(draftKey(PAGE_GETTING_STARTED))).toBeNull()
    expect(vi.mocked(toast.warning)).not.toHaveBeenCalled()
  })

  it("Merge keeps both versions of a block changed on both sides, the buffer's first, and warns", async () => {
    const mine = 'Mine: new blocks by pressing Enter'
    const { current, dialog, onClose, user } = await saveOverAChange((box) =>
      edit(box, 'Create new blocks by pressing Enter', mine),
    )

    await user.click(within(dialog).getByRole('button', { name: t('pageSource.merge') }))

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    expect(pageBuffer(SEED_IDS.PAGE_GETTING_STARTED).text).toBe(
      current.text.replace(ELSEWHERE, `${mine} at the end of any block.\n\n${ELSEWHERE}`),
    )
    expect(vi.mocked(toast.warning)).toHaveBeenCalledOnce()
  })

  it('a refused Merge shows the backend message inline and keeps the buffer', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const failure = { kind: 'validation', message: 'the merge would nest a block too deep' }
    const replies = [{ kind: 'validation', code: 'RequiresRefresh', message: 'stale' }, failure]
    stubSource(() => Promise.reject(replies.shift()))
    const user = userEvent.setup()
    const { onClose } = renderEditor()
    const box = await loadedEditor()
    edit(box, 'first', 'first x')
    await user.click(saveButton())
    const dialog = await screen.findByRole('dialog', { name: t('pageSource.conflictTitle') })

    await user.click(within(dialog).getByRole('button', { name: t('pageSource.merge') }))

    expect(await screen.findByRole('alert')).toHaveTextContent(failure.message)
    expect(bufferOf(box).text).toBe('- first x\n- second\n')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Reload replaces the buffer and its base with the page as it is now and drops the draft', async () => {
    const { current, dialog, onClose, user } = await saveOverAChange()
    const { PAGE_GETTING_STARTED } = SEED_IDS
    expect(localStorage.getItem(draftKey(PAGE_GETTING_STARTED))).not.toBeNull()

    await user.click(within(dialog).getByRole('button', { name: t('action.reload') }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    const box = await loadedEditor()
    expect(bufferOf(box)).toEqual({ text: current.text, lineIds: current.line_ids })
    expect(localStorage.getItem(draftKey(PAGE_GETTING_STARTED))).toBeNull()
    // The new base is the page as it is now, so the reloaded buffer saves without a conflict.
    edit(box, WELCOME, HELLO)
    await user.click(saveButton())
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    expect(pageBuffer(PAGE_GETTING_STARTED).text).toBe(current.text.replace(WELCOME, HELLO))
  })

  it('Keep editing closes the dialog and keeps the buffer', async () => {
    const { box, dialog, edited, onClose, user } = await saveOverAChange()

    await user.click(within(dialog).getByRole('button', { name: t('pageSource.keepEditing') }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    await waitFor(() => {
      expect(box).toHaveFocus()
    })
    expect(bufferOf(box)).toEqual(edited)
    expect(applyCalls()).toHaveLength(1)
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('PageSourceEditor and Android’s Back', () => {
  const pressBack = () => act(() => expect(runBackChain()).toBe(true))

  it('closes the buffer with nothing typed', async () => {
    const { onClose, unmount } = renderEditor()
    await loadedEditor()
    pressBack()
    expect(onClose).toHaveBeenCalledOnce()
    unmount()
    expect(runBackChain()).toBe(false)
  })

  it('asks first about unsaved text', async () => {
    const { onClose } = renderEditor()
    edit(await loadedEditor(), 'second', 'second x')
    pressBack()
    expect(await screen.findByRole('button', { name: t('pageSource.discard') })).toBeVisible()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes a buffer that has not loaded, leaving a stored draft be', () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({ get_page_buffer: () => new Promise(() => {}) }),
    )
    localStorage.setItem(draftKey(), 'a draft')
    const { onClose } = renderEditor()
    pressBack()
    expect(onClose).toHaveBeenCalledOnce()
    expect(localStorage.getItem(draftKey())).toBe('a draft')
  })
})

describe('PageSourceEditor draft', () => {
  it('writes the buffer and its line ids as a draft while it differs from the page, and drops it when it matches again', async () => {
    const user = userEvent.setup()
    renderEditor()
    const box = await loadedEditor()
    caretAtEnd(box, '- second')

    await typingPause(() => user.keyboard('x'))
    expect(localStorage.getItem(draftKey())).toBe(
      JSON.stringify({
        dialect: 'document',
        base: BUFFER,
        text: '- first\n- secondx\n',
        lineIds: [A, B, null],
      }),
    )

    await typingPause(() => user.keyboard('{Backspace}'))
    expect(localStorage.getItem(draftKey())).toBeNull()
  })

  // The edit and what follows run in one task, so the 300 ms timer cannot fire between.
  it.each([
    ['leaving', (unmount: () => void) => unmount()],
    ['the end of the app', () => window.dispatchEvent(new Event('pagehide'))],
  ])('%s before the debounce fires still stores the last keystrokes', async (_how, end) => {
    const { unmount } = renderEditor()
    const box = await loadedEditor()

    edit(box, 'second', 'second x')
    end(unmount)

    expect(localStorage.getItem(draftKey())).toBe(
      JSON.stringify({
        dialect: 'document',
        base: BUFFER,
        text: '- first\n- second x\n',
        lineIds: [A, B, null],
      }),
    )
  })

  it('an editor that was left stores nothing more at the end of the app', async () => {
    const { unmount } = renderEditor()
    edit(await loadedEditor(), 'second', 'second x')
    unmount()
    // As when the page is opened again and its draft discarded.
    localStorage.removeItem(draftKey())
    window.dispatchEvent(new Event('pagehide'))
    expect(localStorage.getItem(draftKey())).toBeNull()
  })

  it('leaving after Cancel and Discard stores nothing', async () => {
    const user = userEvent.setup()
    const { unmount } = renderEditor()
    edit(await loadedEditor(), 'second', 'second x')

    await user.click(screen.getByRole('button', { name: t('action.cancel') }))
    await user.click(await screen.findByRole('button', { name: t('pageSource.discard') }))
    unmount()

    expect(localStorage.getItem(draftKey())).toBeNull()
  })

  it('restores a stored draft with its line ids over the page, says so, saves it and clears it', async () => {
    const base = routeToMockBackend()
    const { PAGE_GETTING_STARTED } = SEED_IDS
    const draft = {
      dialect: 'document',
      base,
      text: base.text.replace(WELCOME, HELLO),
      lineIds: base.line_ids,
    }
    localStorage.setItem(draftKey(PAGE_GETTING_STARTED), JSON.stringify(draft))
    const user = userEvent.setup()
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()

    expect(bufferOf(box)).toEqual({ text: draft.text, lineIds: draft.lineIds })
    expect(box).toHaveAccessibleDescription(
      `${t('pageSource.draftRestored')} ${t('pageSource.hint')}`,
    )

    await user.click(saveButton())

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    expect(pageBuffer(PAGE_GETTING_STARTED)).toEqual({
      ...base,
      text: draft.text,
      source: expect.any(String),
    })
    expect(localStorage.getItem(draftKey(PAGE_GETTING_STARTED))).toBeNull()
  })

  it('a line cut before leaving, pasted into the draft restored, still saves as a move', async () => {
    routeToMockBackend()
    const { BLOCK_GS_1, BLOCK_GS_2, BLOCK_GS_3, BLOCK_GS_4, BLOCK_GS_5, PAGE_GETTING_STARTED } =
      SEED_IDS
    const leaving = renderEditor(PAGE_GETTING_STARTED)
    const before = editorOf(await loadedEditor())
    const cut = new DataTransfer()
    act(() => {
      // The line and the blank line after it, which keeps its paragraph a block of its own.
      const line = lineOf(before, 'Create new blocks')
      before.commands.setTextSelection({ from: line.start, to: line.start + line.text.length + 4 })
      before.view.dom.dispatchEvent(
        new ClipboardEvent('cut', { clipboardData: cut, bubbles: true, cancelable: true }),
      )
    })
    leaving.unmount()

    const user = userEvent.setup()
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()
    expect(bufferOf(box).lineIds).not.toContain(BLOCK_GS_3)
    act(() => {
      editorOf(box).commands.setTextSelection(lineOf(editorOf(box), WELCOME).start)
      box.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: cut, bubbles: true, cancelable: true }),
      )
    })
    await user.click(saveButton())

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    expect(pageBuffer(PAGE_GETTING_STARTED).line_ids.filter((id) => id !== null)).toEqual([
      BLOCK_GS_3,
      BLOCK_GS_1,
      BLOCK_GS_2,
      BLOCK_GS_4,
      BLOCK_GS_5,
    ])
  })

  it('a restored draft the page has changed since saves nothing and opens the conflict dialog', async () => {
    const now = routeToMockBackend()
    const { BLOCK_GS_1, PAGE_GETTING_STARTED } = SEED_IDS
    const before = 'Welcome, before an edit elsewhere!'
    const draft = {
      dialect: 'document',
      base: {
        ...now,
        source: now.source.replace(WELCOME, before),
        text: now.text.replace(WELCOME, before),
      },
      text: `${now.text.replace(WELCOME, before)}- mine\n`,
      lineIds: [...now.line_ids, null],
    }
    localStorage.setItem(draftKey(PAGE_GETTING_STARTED), JSON.stringify(draft))
    const user = userEvent.setup()
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    await loadedEditor()

    await user.click(saveButton())

    const dialog = await screen.findByRole('dialog', { name: t('pageSource.conflictTitle') })
    const gs1Now = now.text.split('\n')[now.line_ids.indexOf(BLOCK_GS_1)] as string
    expect(within(dialog).getByText(gs1Now).closest('li')).toHaveTextContent(
      t('pageSource.changeChanged'),
    )
    expect(pageBuffer(PAGE_GETTING_STARTED)).toEqual(now)
    expect(onClose).not.toHaveBeenCalled()
    expect(localStorage.getItem(draftKey(PAGE_GETTING_STARTED))).toBe(JSON.stringify(draft))
  })

  it('Cancel on a restored draft asks, and Discard drops the draft and closes without saving', async () => {
    const draft = {
      dialect: 'document',
      base: BUFFER,
      text: '- first\n- second x\n',
      lineIds: [A, B, null],
    }
    localStorage.setItem(draftKey(), JSON.stringify(draft))
    const user = userEvent.setup()
    const { onClose } = renderEditor()
    await loadedEditor()

    await user.click(screen.getByRole('button', { name: t('action.cancel') }))
    expect(onClose).not.toHaveBeenCalled()
    await user.click(await screen.findByRole('button', { name: t('pageSource.discard') }))

    expect(onClose).toHaveBeenCalledOnce()
    expect(localStorage.getItem(draftKey())).toBeNull()
    expect(applyCalls()).toEqual([])
  })

  it.each([
    ['not JSON', '{not json'],
    ['missing its text', JSON.stringify({ dialect: 'document', base: BUFFER, lineIds: [A] })],
    [
      'with a base that is no buffer',
      JSON.stringify({ dialect: 'document', base: BUFFER.source, text: 'x', lineIds: [A] }),
    ],
    [
      'with line ids that are not ids',
      JSON.stringify({ dialect: 'document', base: BUFFER, text: 'x', lineIds: [1] }),
    ],
    [
      'of a dialect it does not know',
      JSON.stringify({ dialect: 'source', base: BUFFER, text: 'x', lineIds: [A] }),
    ],
  ])('ignores a draft that is %s and shows the page', async (_, stored) => {
    localStorage.setItem(draftKey(), stored)
    renderEditor()

    const box = await loadedEditor()

    expect(bufferOf(box)).toEqual({ text: BUFFER.text, lineIds: BUFFER.line_ids })
    expect(box).toHaveAccessibleDescription(t('pageSource.hint'))
    expect(screen.queryByText(t('pageSource.legacyDraft'))).not.toBeInTheDocument()
  })
})

describe('PageSourceEditor with a draft from before the line ids (#5160 D-f)', () => {
  const OLD = { base: BUFFER.source, text: `- first, edited earlier ^${A}\n- second ^${B}\n` }

  it('shows it read-only beside the page, keeps it stored, and Copy puts its text on the clipboard', async () => {
    localStorage.setItem(draftKey(), JSON.stringify(OLD))
    const user = userEvent.setup()
    const { container } = renderEditor()
    const box = await loadedEditor()

    expect(bufferOf(box)).toEqual({ text: BUFFER.text, lineIds: BUFFER.line_ids })
    expect(box).toHaveAccessibleDescription(t('pageSource.hint'))
    const earlier = screen.getByRole('textbox', { name: t('pageSource.legacyDraft') })
    expect(earlier).toHaveValue(OLD.text)
    expect(earlier).toHaveAttribute('readonly')
    expect(localStorage.getItem(draftKey())).toBe(JSON.stringify(OLD))
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })

    await user.click(screen.getByRole('button', { name: t('pageSource.copyLegacyDraft') }))

    await waitFor(() => {
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith(t('pageSource.legacyDraftCopied'))
    })
    expect(vi.mocked(pluginWriteText)).toHaveBeenCalledWith(OLD.text)
  })

  it('a draft the Source dialect wrote, its ids beside its lines, is shown read-only too, its blocks never restyled (#5691)', async () => {
    const source = { base: BUFFER, text: 'first, edited earlier\nsecond\n', lineIds: [A, B, null] }
    localStorage.setItem(draftKey(), JSON.stringify(source))
    renderEditor()
    const box = await loadedEditor()

    expect(bufferOf(box)).toEqual({ text: BUFFER.text, lineIds: BUFFER.line_ids })
    expect(screen.queryByText(t('pageSource.draftRestored'))).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: t('pageSource.legacyDraft') })).toHaveValue(
      source.text,
    )
    expect(localStorage.getItem(draftKey())).toBe(JSON.stringify(source))
  })

  it('a failed Copy says so and logs', async () => {
    // First: it puts a clipboard of its own in place.
    const user = userEvent.setup()
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const failure = new Error('clipboard denied')
    vi.mocked(pluginWriteText).mockRejectedValueOnce(failure)
    const fallback = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(failure)
    localStorage.setItem(draftKey(), JSON.stringify(OLD))
    renderEditor()
    await loadedEditor()

    try {
      await user.click(screen.getByRole('button', { name: t('pageSource.copyLegacyDraft') }))

      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('pageSource.copyFailed'))
      })
      expect(fallback).toHaveBeenCalledWith(OLD.text)
      expect(warnSpy).toHaveBeenCalledWith(
        'PageSourceEditor',
        'Failed to copy the earlier draft',
        { pageId: PAGE_ID },
        failure,
      )
    } finally {
      fallback.mockRestore()
    }
  })
})

describe('PageSourceEditor Edit, Preview and Changes', () => {
  function modeSwitch(): HTMLElement {
    return screen.getByRole('tablist', { name: t('pageSource.view') })
  }

  it('Save is off while the text is the page’s, then counts the hunks the text changed', async () => {
    renderEditor()
    const box = await loadedEditor()
    expect(saveButton()).toBeDisabled()
    expect(saveButton()).toHaveAccessibleName(t('action.save'))

    await typingPause(() => edit(box, 'first', 'first x'))
    expect(saveButton()).toHaveAccessibleName('Save (1 change)')
    expect(saveButton()).toBeEnabled()

    caretAtEnd(box)
    await typingPause(() => {
      act(() => {
        editorOf(box).commands.insertContent('- third')
      })
    })
    expect(saveButton()).toHaveAccessibleName('Save (2 changes)')

    await typingPause(() => {
      edit(box, 'first x', 'first')
      edit(box, '- third', '')
    })
    expect(saveButton()).toBeDisabled()
    expect(saveButton()).toHaveAccessibleName(t('action.save'))
  })

  it('Changes shows the changed word marked in place of the buffer, and Edit puts the caret back in it', async () => {
    const user = userEvent.setup()
    renderEditor()
    const box = await loadedEditor()
    edit(box, 'second', 'second edited')

    const tabs = within(modeSwitch()).getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Edit', 'Preview', 'Changes'])
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getByRole('tab', { name: t('pageSource.changes') }))

    expect(box).not.toBeVisible()
    const changes = screen.getByRole('region', { name: t('pageSource.changes') })
    expect([...changes.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual([
      'edited',
    ])
    expect(changes).toHaveTextContent(`${t('pageSource.changeAdded')} - second edited`)

    await user.click(screen.getByRole('tab', { name: t('pageSource.modeEdit') }))
    expect(box).toBeVisible()
    expect(box).toHaveFocus()
    expect(screen.queryByRole('region', { name: t('pageSource.changes') })).not.toBeInTheDocument()
  })

  it('Preview shows the buffer as the page will, and Save from there saves it', async () => {
    const base = routeToMockBackend()
    const { PAGE_GETTING_STARTED } = SEED_IDS
    const user = userEvent.setup()
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()
    edit(box, WELCOME, '- Welcome to **Agaric**!')

    await user.click(screen.getByRole('tab', { name: t('pageSource.preview') }))

    const preview = await screen.findByRole('region', { name: t('pageSource.preview') })
    expect(within(preview).getByText('Agaric').tagName).toBe('STRONG')
    expect(within(preview).getAllByTestId('block-link-chip')).toHaveLength(1)
    expect(within(preview).getAllByTestId('tag-ref-chip')).toHaveLength(2)
    await user.click(saveButton())

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(pageBuffer(PAGE_GETTING_STARTED).text).toBe(
      base.text.replace(WELCOME, '- Welcome to **Agaric**!'),
    )
  })

  it('diffs the text once typing pauses, not on each edit of the burst', async () => {
    renderEditor()
    const box = await loadedEditor()
    const diffed = vi.mocked(diffLines).mock.calls.length

    await typingPause(() => {
      edit(box, 'first', 'first x')
      edit(box, 'first x', 'first xy')
      edit(box, 'first xy', 'first xyz')
      expect(vi.mocked(diffLines)).toHaveBeenCalledTimes(diffed)
    })

    expect(saveButton()).toHaveAccessibleName('Save (1 change)')
    expect(vi.mocked(diffLines)).toHaveBeenCalledTimes(diffed + 1)
  })

  it('Changes opened before typing pauses shows the text as it is now', async () => {
    renderEditor()
    const box = await loadedEditor()
    edit(box, 'second', 'second edited')

    fireEvent.mouseDown(screen.getByRole('tab', { name: t('pageSource.changes') }))

    const changes = screen.getByRole('region', { name: t('pageSource.changes') })
    expect([...changes.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual([
      'edited',
    ])
  })

  it('a restored draft counts its hunks and shows them in Changes before anything is typed', async () => {
    const draft = {
      dialect: 'document',
      base: BUFFER,
      text: '- first\n- second edited\n',
      lineIds: BUFFER.line_ids,
    }
    localStorage.setItem(draftKey(), JSON.stringify(draft))
    renderEditor()
    await loadedEditor()

    expect(saveButton()).toHaveAccessibleName('Save (1 change)')
    fireEvent.mouseDown(screen.getByRole('tab', { name: t('pageSource.changes') }))
    expect(screen.getByRole('region', { name: t('pageSource.changes') })).toHaveTextContent(
      `${t('pageSource.changeAdded')} - second edited`,
    )
  })

  it('pressing the shown mode again keeps it', async () => {
    const user = userEvent.setup()
    renderEditor()
    await loadedEditor()

    await user.click(screen.getByRole('tab', { name: t('pageSource.changes') }))
    await user.click(screen.getByRole('tab', { name: t('pageSource.changes') }))

    expect(screen.getByRole('tab', { name: t('pageSource.changes') })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.getByText(t('pageSource.noChanges'))).toBeInTheDocument()
  })

  it.each([
    ['Preview', 'pageSource.preview'],
    ['Changes', 'pageSource.changes'],
  ] as const)('has no a11y violations showing %s', async (_, key) => {
    const user = userEvent.setup()
    const { container } = renderEditor()
    edit(await loadedEditor(), 'second', 'second edited')

    await user.click(screen.getByRole('tab', { name: t(key) }))
    await screen.findByRole('region', { name: t(key) })

    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})

describe('PageSourceEditor Cancel and Escape', () => {
  it('Cancel with the text changed asks: Keep editing keeps the buffer, Discard closes without saving', async () => {
    const base = routeToMockBackend()
    const { PAGE_GETTING_STARTED } = SEED_IDS
    const user = userEvent.setup()
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()
    caretAtEnd(box)
    await user.keyboard('- mine')
    const cancel = screen.getByRole('button', { name: t('action.cancel') })

    await user.click(cancel)
    const confirm = await screen.findByRole('alertdialog', { name: t('pageSource.discardTitle') })
    await user.click(within(confirm).getByRole('button', { name: t('pageSource.keepEditing') }))

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
    await waitFor(() => expect(cancel).toHaveFocus())
    expect(bufferOf(box).text).toBe(`${base.text}- mine`)
    expect(onClose).not.toHaveBeenCalled()

    await user.click(cancel)
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: t('pageSource.discard'),
      }),
    )

    expect(onClose).toHaveBeenCalledOnce()
    expect(pageBuffer(PAGE_GETTING_STARTED)).toEqual(base)
    expect(applyCalls()).toEqual([])
  })

  it('Cancel after lines that read the same swapped places, their ids with them, still asks', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        get_page_buffer: () => ({
          source: `- same ^${A}\n- same ^${B}\n`,
          text: '- same\n- same\n',
          line_ids: [A, B, null],
        }),
      }),
    )
    const user = userEvent.setup()
    const { onClose } = renderEditor()
    const box = await loadedEditor()
    const ed = editorOf(box)
    // The second line, from its start to the start of the line after it.
    const second = 1 + ed.state.doc.child(0).nodeSize
    act(() => {
      ed.commands.setTextSelection({ from: second, to: second + ed.state.doc.child(1).nodeSize })
    })
    const clipboard = new DataTransfer()
    act(() => {
      fireEvent(box, new ClipboardEvent('cut', { clipboardData: clipboard, bubbles: true }))
      ed.commands.setTextSelection(1)
      fireEvent(box, new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true }))
    })
    expect(bufferOf(box)).toEqual({ text: '- same\n- same\n', lineIds: [B, A, null] })

    await user.click(screen.getByRole('button', { name: t('action.cancel') }))

    expect(
      await screen.findByRole('alertdialog', { name: t('pageSource.discardTitle') }),
    ).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Discard leaves focus where the page puts it on close, not pulled back into the dialog', async () => {
    const store = createPageBlockStore(PAGE_ID)
    function Page(): React.ReactElement {
      const kebab = useRef<HTMLButtonElement>(null)
      const [open, setOpen] = useState(true)
      const close = (): void => {
        setOpen(false)
        kebab.current?.focus()
      }
      return (
        <PageBlockContext.Provider value={store}>
          <button ref={kebab} type="button">
            Page actions
          </button>
          {open && <PageSourceEditor pageId={PAGE_ID} onClose={close} onSwitchToPage={vi.fn()} />}
        </PageBlockContext.Provider>
      )
    }
    const user = userEvent.setup()
    render(<Page />)
    edit(await loadedEditor(), 'first', 'first x')

    await user.click(screen.getByRole('button', { name: t('action.cancel') }))
    await user.click(await screen.findByRole('button', { name: t('pageSource.discard') }))

    await waitFor(() => {
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Page actions' })).toHaveFocus())
  })

  it('Cancel with the text back as loaded closes without asking', async () => {
    const user = userEvent.setup()
    const { onClose } = renderEditor()
    caretAtEnd(await loadedEditor())
    await user.keyboard('x{Backspace}')

    await user.click(screen.getByRole('button', { name: t('action.cancel') }))

    expect(onClose).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('Escape with the text changed asks, reaches nothing outside the buffer, and Escape again keeps editing', async () => {
    const outside = vi.fn()
    window.addEventListener('keydown', outside)
    const user = userEvent.setup()
    const { onClose } = renderEditor()
    const box = await loadedEditor()
    caretAtEnd(box)
    await user.keyboard('x')
    outside.mockClear()

    await user.keyboard('{Escape}')

    expect(
      await screen.findByRole('alertdialog', { name: t('pageSource.discardTitle') }),
    ).toBeInTheDocument()
    expect(outside).not.toHaveBeenCalled()
    window.removeEventListener('keydown', outside)
    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
    await waitFor(() => expect(box).toHaveFocus())
    expect(bufferOf(box).text).toBe(`${BUFFER.text}x`)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Escape with the text as loaded closes without asking', async () => {
    const user = userEvent.setup()
    const { onClose } = renderEditor()
    const box = await loadedEditor()
    await waitFor(() => expect(box).toHaveFocus())

    await user.keyboard('{Escape}')

    expect(onClose).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('an Escape that ends an input-method composition leaves the buffer open', async () => {
    const { onClose } = renderEditor()
    const box = await loadedEditor()

    fireEvent.keyDown(box, { key: 'Escape', isComposing: true })

    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('the discard dialog has no a11y violations', async () => {
    const user = userEvent.setup()
    renderEditor()
    edit(await loadedEditor(), 'first', 'first x')

    await user.click(screen.getByRole('button', { name: t('action.cancel') }))

    const confirm = await screen.findByRole('alertdialog', { name: t('pageSource.discardTitle') })
    expect(confirm).toHaveAccessibleDescription(t('pageSource.discardBody'))
    await waitFor(async () => {
      expect(await axe(confirm)).toHaveNoViolations()
    })
  })
})

describe('PageSourceEditor save report', () => {
  const NEW_PAGE = 'Brand New Page'
  const NEW_TAG = 'fresh-tag'

  /** Drops the last bullet and links a page and a tag no name matches yet from the first. */
  const deleteAndName = (box: HTMLElement): void => {
    deleteLine(box, '**Use the search panel**')
    edit(box, 'knowledge base.', `knowledge base. See [[${NEW_PAGE}]] #${NEW_TAG}`)
  }

  /** What the mock backend answered the (one) save with. */
  async function applied(): Promise<CommandReturns['apply_page_source']> {
    const i = mockedInvoke.mock.calls.findIndex(([cmd]) => cmd === 'apply_page_source')
    return (await mockedInvoke.mock.results[i]?.value) as CommandReturns['apply_page_source']
  }

  it('a save that deletes blocks and creates names keeps a report until dismissed: counts, and the names as links', async () => {
    const { user } = await saveSeededPage(deleteAndName)

    const { message, options } = saveReport()
    expect(message).toBe(t('pageSource.saved'))
    expect(options.duration).toBe(Number.POSITIVE_INFINITY)
    const body = renderReportBody(options)
    expect(within(body).getByText('1 block deleted, 1 edited')).toBeInTheDocument()
    expect(within(body).getByText(t('pageSource.reportCreated'))).toBeInTheDocument()
    const links = within(body).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual([NEW_PAGE, `#${NEW_TAG}`])
    await waitFor(async () => {
      expect(await axe(body)).toHaveNoViolations()
    })

    await user.click(links[0] as HTMLElement)

    const opened = selectPageStack(useTabsStore.getState()).at(-1)
    expect(opened?.title).toBe(NEW_PAGE)
    const row = dispatch('get_block', { blockId: opened?.pageId }) as { content: string }
    expect(row.content).toBe(NEW_PAGE)
  })

  it('a save with nothing to report says Saved, with Undo for as long as every undo', async () => {
    await saveSeededPage((box) => edit(box, WELCOME, HELLO))

    const { message, options } = saveReport()
    expect(message).toBe(t('pageSource.saved'))
    expect(options.duration).toBe(8000)
    expect(options.description).toBeUndefined()
    expect(options.action?.label).toBe(t('action.undo'))
  })

  it('Undo in the report reverts the whole save, the page and tag it created included', async () => {
    const { base } = await saveSeededPage(deleteAndName)
    const created = (await applied()).names_created.map((row) => row.id)
    expect(created).toHaveLength(2)

    await act(async () => {
      saveReport().options.action?.onClick()
    })

    await waitFor(() => {
      expect(pageBuffer(SEED_IDS.PAGE_GETTING_STARTED)).toEqual(base)
    })
    for (const id of created) {
      expect(() => dispatch('get_block', { blockId: id })).toThrow('not found')
    }
    expect(useUndoStore.getState().pages.get(SEED_IDS.PAGE_GETTING_STARTED)?.undoStack).toEqual([])
  })

  it('a stale Undo reverts nothing and says why', async () => {
    const { store } = await saveSeededPage(deleteAndName)
    const later = 'Edited after the save'
    await act(() => store.getState().edit(SEED_IDS.BLOCK_GS_2, later))
    const afterEdit = pageBuffer(SEED_IDS.PAGE_GETTING_STARTED)
    expect(afterEdit.text).toContain(`${later}\n`)

    await act(async () => {
      saveReport().options.action?.onClick()
    })

    expect(vi.mocked(toast)).toHaveBeenLastCalledWith(t('pageSource.undoStale'))
    expect(pageBuffer(SEED_IDS.PAGE_GETTING_STARTED)).toEqual(afterEdit)
    expect(mockedInvoke.mock.calls.map(([cmd]) => cmd)).not.toContain('undo_ops')
  })

  it('a save that wrote nothing offers no Undo, so none can revert an earlier change', async () => {
    stubSource(() => report({ op_refs: [] }))
    useUndoStore.getState().onNewAction(PAGE_ID, [{ device_id: 'dev1', seq: 7 }])
    const user = userEvent.setup()
    const { onClose } = renderEditor()
    edit(await loadedEditor(), 'first', 'first x')

    await user.click(saveButton())

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    expect(saveReport().options.action).toBeUndefined()
  })

  it('lines pasted from another page’s buffer save as new blocks, with no warning, and that page is unchanged', async () => {
    const base = routeToMockBackend()
    const { BLOCK_QN_1, BLOCK_QN_2, PAGE_GETTING_STARTED, PAGE_QUICK_NOTES } = SEED_IDS
    const notes = pageBuffer(PAGE_QUICK_NOTES)
    const pasted = notes.text.split('\n').slice(0, 3)
    expect(notes.line_ids.slice(0, 3)).toEqual([BLOCK_QN_1, null, BLOCK_QN_2])
    const copying = renderEditor(PAGE_QUICK_NOTES)
    const notesEditor = editorOf(await loadedEditor())
    const copied = new DataTransfer()
    act(() => {
      const last = lineOf(notesEditor, pasted[2] as string)
      notesEditor.commands.setTextSelection({ from: 1, to: last.start + last.text.length })
      notesEditor.view.dom.dispatchEvent(
        new ClipboardEvent('copy', { clipboardData: copied, bubbles: true, cancelable: true }),
      )
    })
    expect(copied.getData('text/html')).toContain(BLOCK_QN_1)
    copying.unmount()

    const user = userEvent.setup()
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()
    caretAtEnd(box)
    // A blank line first: pasted right under the last paragraph, the lines would continue it.
    await user.keyboard('{Enter}')
    act(() => {
      box.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: copied, bubbles: true, cancelable: true }),
      )
    })
    await user.keyboard('{Control>}s{/Control}')

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    expect((await applied()).warnings).toEqual([])
    expect(vi.mocked(toast.warning)).not.toHaveBeenCalled()
    const saved = pageBuffer(PAGE_GETTING_STARTED)
    expect(saved.text).toBe(`${base.text}\n${pasted.join('\n')}\n`)
    const added = saved.line_ids.slice(base.line_ids.length).filter((id) => id !== null)
    expect(added).toHaveLength(2)
    for (const id of added) {
      expect(id).toEqual(expect.any(String))
      expect([BLOCK_QN_1, BLOCK_QN_2, ...base.line_ids]).not.toContain(id)
    }
    expect(pageBuffer(PAGE_QUICK_NOTES)).toEqual(notes)
  })
})

describe('PageSourceConflictDialog', () => {
  const base = { text: '- one\n- two\n', line_ids: [A, B, null] }

  afterEach(() => {
    mockUsePhoneLayout.mockReturnValue(false)
  })

  it('is a bottom sheet on a phone, its changes scrolling above its buttons', () => {
    mockUsePhoneLayout.mockReturnValue(true)
    render(
      <PageSourceConflictDialog
        base={base}
        current={{ text: '- two\n- one\n', line_ids: [B, A, null] }}
        onMerge={vi.fn()}
        onReload={vi.fn()}
        onOverwrite={vi.fn()}
        onKeepEditing={vi.fn()}
        onCloseAutoFocus={vi.fn()}
      />,
    )

    const sheet = screen.getByRole('dialog', { name: t('pageSource.conflictTitle') })
    expect(sheet).toHaveAttribute('data-slot', 'sheet-content')
    const body = sheet.querySelector('[data-slot="sheet-body"]')
    expect(body).toContainElement(screen.getByText(t('pageSource.onlyOrderChanged')))
    expect(body).not.toContainElement(screen.getByRole('button', { name: t('pageSource.merge') }))
  })

  it('says only the order changed when no block did', () => {
    render(
      <PageSourceConflictDialog
        base={base}
        current={{ text: '- two\n- one\n', line_ids: [B, A, null] }}
        onMerge={vi.fn()}
        onReload={vi.fn()}
        onOverwrite={vi.fn()}
        onKeepEditing={vi.fn()}
        onCloseAutoFocus={vi.fn()}
      />,
    )

    const dialog = screen.getByRole('dialog', { name: t('pageSource.conflictTitle') })
    expect(within(dialog).getByText(t('pageSource.onlyOrderChanged'))).toBeInTheDocument()
    expect(within(dialog).queryByRole('list')).not.toBeInTheDocument()
  })

  it('offers Merge as the primary action: last, focused on open, described by what it does', async () => {
    const onMerge = vi.fn()
    const user = userEvent.setup()
    render(
      <PageSourceConflictDialog
        base={base}
        current={{ text: '- one\n', line_ids: [A, null] }}
        onMerge={onMerge}
        onReload={vi.fn()}
        onOverwrite={vi.fn()}
        onKeepEditing={vi.fn()}
        onCloseAutoFocus={vi.fn()}
      />,
    )

    const dialog = screen.getByRole('dialog')
    const footer = dialog.querySelector('[data-slot="dialog-footer"]') as HTMLElement
    expect(
      within(footer)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([
      t('pageSource.overwrite'),
      t('action.reload'),
      t('pageSource.keepEditing'),
      t('pageSource.merge'),
    ])
    const merge = within(footer).getByRole('button', { name: t('pageSource.merge') })
    expect(merge).toHaveFocus()
    expect(merge).toHaveAccessibleDescription(t('pageSource.mergeHint'))
    // Beside the list they would take its room on a short screen.
    const body = dialog.querySelector('[data-slot="dialog-body"]') as HTMLElement
    const list = within(body).getByRole('list')
    for (const key of ['pageSource.mergeHint', 'pageSource.overwriteWarning']) {
      expect(list.compareDocumentPosition(within(body).getByText(t(key)))).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      )
    }
    await user.click(merge)
    expect(onMerge).toHaveBeenCalledOnce()
  })

  it('describes Overwrite with its warning and closing it keeps editing', async () => {
    const onKeepEditing = vi.fn()
    const user = userEvent.setup()
    render(
      <PageSourceConflictDialog
        base={base}
        current={{ text: '- one\n', line_ids: [A, null] }}
        onMerge={vi.fn()}
        onReload={vi.fn()}
        onOverwrite={vi.fn()}
        onKeepEditing={onKeepEditing}
        onCloseAutoFocus={vi.fn()}
      />,
    )

    expect(
      screen.getByRole('button', { name: t('pageSource.overwrite') }),
    ).toHaveAccessibleDescription(t('pageSource.overwriteWarning'))
    await user.keyboard('{Escape}')
    expect(onKeepEditing).toHaveBeenCalledOnce()
  })

  it('has no a11y violations listing changes', async () => {
    render(
      <PageSourceConflictDialog
        base={base}
        current={{ text: '- one, edited\n- three\n', line_ids: [A, C, null] }}
        onMerge={vi.fn()}
        onReload={vi.fn()}
        onOverwrite={vi.fn()}
        onKeepEditing={vi.fn()}
        onCloseAutoFocus={vi.fn()}
      />,
    )

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(3)
    await waitFor(async () => {
      expect(await axe(dialog)).toHaveNoViolations()
    })
  })
})

/** Insert `text` at the caret as one transaction, as the editor applies a typed run. */
function typeText(box: HTMLElement, text: string): void {
  const ed = editorOf(box)
  act(() => {
    ed.view.dispatch(ed.state.tr.insertText(text))
  })
}

describe('PageSourceEditor outline keys (#5160 phase 5)', () => {
  it('Tab indents the line at the caret and keeps focus in the buffer; Escape still takes it out', async () => {
    const user = userEvent.setup()
    const { onClose } = renderEditor()
    const box = await loadedEditor()
    await waitFor(() => expect(box).toHaveFocus())
    caretAtEnd(box, '- second')

    await user.keyboard('{Tab}')

    expect(bufferOf(box)).toEqual({ text: '- first\n  - second\n', lineIds: BUFFER.line_ids })
    expect(box).toHaveFocus()
    await user.keyboard('{Escape}')
    const confirm = await screen.findByRole('alertdialog', { name: t('pageSource.discardTitle') })
    await waitFor(() => expect(confirm).toContainElement(document.activeElement as HTMLElement))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(box).toHaveFocus())
    await user.keyboard('{Shift>}{Tab}{/Shift}{Escape}')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('with Tab indents blocks off, Tab moves focus on and leaves the text as it is', async () => {
    writePreference(PREFERENCES.tabIndentsBlocks, false)
    const user = userEvent.setup()
    renderEditor()
    const box = await loadedEditor()
    await waitFor(() => expect(box).toHaveFocus())

    await user.keyboard('{Tab}')

    expect(box).not.toHaveFocus()
    expect(bufferOf(box).text).toBe(BUFFER.text)
  })

  it('Ctrl+Shift+↑ moves a block above its sibling, and the save moves it: every block kept, in the new order', async () => {
    const base = routeToMockBackend()
    const { BLOCK_GS_1, BLOCK_GS_2, PAGE_GETTING_STARTED } = SEED_IDS
    const user = userEvent.setup()
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()
    caretAtEnd(box, 'Use the sidebar')

    await user.keyboard('{Control>}{Shift>}{ArrowUp}{/Shift}{/Control}')
    await user.keyboard('{Control>}s{/Control}')

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    // Each paragraph is its line and the blank line after it.
    const at = base.line_ids.indexOf(BLOCK_GS_1)
    const swapped = <T,>(list: T[]): T[] => [
      ...list.slice(0, at),
      list[at + 2] as T,
      list[at + 1] as T,
      list[at] as T,
      ...list.slice(at + 3),
    ]
    const saved = pageBuffer(PAGE_GETTING_STARTED)
    expect(saved.line_ids).toEqual(swapped(base.line_ids))
    expect(saved.line_ids[at]).toBe(BLOCK_GS_2)
    expect(saved.text.split('\n')).toEqual(swapped(base.text.split('\n')))
  })

  it('Ctrl+Enter steps the line’s task state instead of saving, and the save keeps it on the block', async () => {
    const base = routeToMockBackend()
    const { BLOCK_GS_1, PAGE_GETTING_STARTED } = SEED_IDS
    const user = userEvent.setup()
    const { onClose } = renderEditor(PAGE_GETTING_STARTED)
    const box = await loadedEditor()
    caretAtEnd(box, WELCOME)

    await user.keyboard('{Control>}{Enter}{Enter}{/Control}')

    expect(onClose).not.toHaveBeenCalled()
    await user.keyboard('{Control>}s{/Control}')
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    const saved = pageBuffer(PAGE_GETTING_STARTED)
    const at = base.line_ids.indexOf(BLOCK_GS_1)
    expect([saved.text.split('\n')[at], saved.line_ids[at]]).toEqual([
      '- [/] Welcome to Agaric! This is your personal knowledge base.',
      BLOCK_GS_1,
    ])
  })
})

describe('PageSourceEditor pickers (#5160 phase 5)', () => {
  /** The seeded page in the buffer, `text` typed at the end of the line holding `find`. */
  async function typeOnSeededPage(find: string, text: string) {
    routeToMockBackend()
    const user = userEvent.setup()
    const rendered = renderEditor(SEED_IDS.PAGE_GETTING_STARTED)
    const box = await loadedEditor()
    caretAtEnd(box, find)
    typeText(box, text)
    return { ...rendered, box, user }
  }

  async function pickAndSave(
    { box, user, onClose }: Awaited<ReturnType<typeof typeOnSeededPage>>,
    option: HTMLElement,
    find: string,
  ): Promise<string> {
    while (option.getAttribute('aria-selected') !== 'true') await user.keyboard('{ArrowDown}')
    await user.keyboard('{Enter}')
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })
    const line = lineOf(editorOf(box), find).text
    await user.keyboard('{Control>}s{/Control}')
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
    return line
  }

  it('[[ searches pages and writes the one picked as [[Title]], which saves as a link to it', async () => {
    const typed = await typeOnSeededPage(WELCOME, ' [[Quick')

    const line = await pickAndSave(
      typed,
      await screen.findByRole('option', { name: /Quick Notes/ }),
      'Welcome',
    )

    expect(line).toBe(`${WELCOME} This is your personal knowledge base. [[Quick Notes]]`)
    expect(dispatch('get_block', { blockId: SEED_IDS.BLOCK_GS_1 })).toMatchObject({
      content: `Welcome to Agaric! This is your personal knowledge base. [[${SEED_IDS.PAGE_QUICK_NOTES}]]`,
    })
  })

  it('# searches tags and writes the one picked as #name, which saves as the tag', async () => {
    const typed = await typeOnSeededPage('Create new blocks', ' #wor')

    const line = await pickAndSave(
      typed,
      await screen.findByRole('option', { name: 'work' }),
      'Create new blocks',
    )

    expect(line).toBe('Create new blocks by pressing Enter at the end of any block. #work')
    expect(dispatch('get_block', { blockId: SEED_IDS.BLOCK_GS_3 })).toMatchObject({
      content: `Create new blocks by pressing Enter at the end of any block. #[${SEED_IDS.TAG_WORK}]`,
    })
  })

  it('(( searches blocks and writes the one picked as ((ULID)), which saves as a reference to it', async () => {
    const typed = await typeOnSeededPage('Create new blocks', ' ((standup')
    const option = await screen.findByRole('option', { name: /Weekly standup notes/ })

    const line = await pickAndSave(typed, option, 'Create new blocks')

    const ref = `((${SEED_IDS.BLOCK_MTG_1}))`
    expect(line).toBe(`Create new blocks by pressing Enter at the end of any block. ${ref}`)
    expect(dispatch('get_block', { blockId: SEED_IDS.BLOCK_GS_3 })).toMatchObject({
      content: `Create new blocks by pressing Enter at the end of any block. ${ref}`,
    })
  })

  it('Escape closes an open picker and leaves the buffer open with what was typed', async () => {
    const { box, user, onClose } = await typeOnSeededPage(WELCOME, ' [[Quick')
    await screen.findByRole('option', { name: /Quick Notes/ })

    await user.keyboard('{Escape}')

    await waitFor(() => {
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(lineOf(editorOf(box), 'Welcome').text).toMatch(/knowledge base\. \[\[Quick$/)
  })

  it('has no a11y violations with a picker open, the buffer a combobox controlling its list', async () => {
    const { box, container } = await typeOnSeededPage(WELCOME, ' [[Quick')
    await screen.findByRole('option', { name: /Quick Notes/ })

    expect(box).toHaveAttribute('role', 'combobox')
    expect(box).toHaveAttribute('aria-controls', screen.getByRole('listbox').id)
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
    await waitFor(async () => {
      expect(await axe(screen.getByTestId('suggestion-popup'))).toHaveNoViolations()
    })
  })
})
