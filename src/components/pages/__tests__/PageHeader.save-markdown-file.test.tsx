/**
 * The page kebab's *Save as Markdown file*: it saves the Markdown
 * *Copy as Markdown* copies as `<title>.md` through `saveBlob`: the
 * webview's download, or on macOS and Android a file the backend writes to
 * Downloads. Its *Print…*, absent on Android, and its *Share…*, only there.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'
import type { StoreApi } from 'zustand'

import { makeBlockRow } from '@/__tests__/fixtures'
import { deferred, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { PageHeader } from '@/components/pages/PageHeader'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ResolvedBlock } from '@/lib/bindings'
import { pageMarkdownForCopy } from '@/lib/export-graph'
import { t } from '@/lib/i18n'
import { __resetPlatformCacheForTests } from '@/lib/platform'
import { isPrintFilling, printWaitsFor } from '@/lib/print-fill'
import { useNavigationStore } from '@/stores/navigation'
import { createPageBlockStore, PageBlockContext, type PageBlockState } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

const PAGE_ID = '01HZY3V9Q8K2M4N6P7R8S9T0VW'
const ATTACHMENT_ID = '01HZX9P3QABCDEF0123456789'
// A namespace separator and characters no Windows file name may hold.
const TITLE = 'Work/Plans: Q3?'
const SPACE_ID = 'SPACE_PERSONAL'
const EMPTY_PAGE = { items: [], next_cursor: null, has_more: false, total_count: null }
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36'

let pageStore: StoreApi<PageBlockState>
let exportPageMarkdown: () => string
let saveToDownloads: (args: unknown) => string
let blocksSource: (args: unknown) => string

// The anchor `saveBlob` clicks, read at click time: what the webview saves.
let saved: { blob: Blob | undefined; download: string }[]
let createObjectURL: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.clearAllMocks()
  pageStore = createPageBlockStore(PAGE_ID)
  useNavigationStore.setState({ currentView: 'page-editor', selectedBlockId: null })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [{ pageId: PAGE_ID, title: TITLE }], label: TITLE }],
    activeTabIndex: 0,
  })
  useSpaceStore.setState({
    currentSpaceId: SPACE_ID,
    availableSpaces: [{ id: SPACE_ID, name: 'Personal', accent_color: null }],
    isReady: true,
  })
  // An attachment ref, so the copy's rewrite shows in what is saved.
  saveToDownloads = () => 'Work_Plans_ Q3_.md'
  exportPageMarkdown = () => `# ${TITLE}\n\n- see ![shot](attachment:${ATTACHMENT_ID})\n`
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({
      list_tags_for_block: () => [],
      list_inherited_tags_for_block: () => [],
      list_all_tags_in_space: () => [],
      get_properties: () => [],
      list_suggested_properties: () => [],
      list_property_defs: () => EMPTY_PAGE,
      list_property_keys: () => [],
      get_page_aliases: () => [],
      query_by_property: () => EMPTY_PAGE,
      get_block: () => makeBlockRow({ id: PAGE_ID, block_type: 'page', content: TITLE }),
      record_page_open: () => null,
      batch_resolve: (): ResolvedBlock[] => [
        { id: PAGE_ID, title: TITLE, block_type: 'page', deleted: false },
      ],
      export_page_markdown: () => exportPageMarkdown(),
      get_blocks_source: (args) => blocksSource(args),
      save_to_downloads: (args) => saveToDownloads(args),
      read_attachment_meta: () => ({
        id: ATTACHMENT_ID,
        block_id: 'B1',
        filename: 'shot.png',
        mime_type: 'image/png',
        size_bytes: 3,
        fs_path: 'x',
        created_at: 0,
        content_hash: null,
      }),
    }),
  )
  saved = []
  let lastBlob: Blob | undefined
  createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    lastBlob = blob as Blob
    return 'blob:saved'
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    if (this.getAttribute('href') === 'blob:saved') {
      saved.push({ blob: lastBlob, download: this.getAttribute('download') ?? '' })
    }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

function renderHeader(title = TITLE) {
  return render(
    <TooltipProvider>
      <PageBlockContext.Provider value={pageStore}>
        <PageHeader pageId={PAGE_ID} title={title} />
      </PageBlockContext.Provider>
    </TooltipProvider>,
  )
}

/** Open the page menu and its Export submenu, where these rows live. */
async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: t('pageHeader.pageActions') }))
  const menu = await screen.findByRole('menu', { name: t('pageHeader.pageActions') })
  await user.click(within(menu).getByRole('menuitem', { name: t('pageHeader.exportMenu') }))
  return menu
}

describe('PageHeader Save as Markdown file', () => {
  it('saves the Markdown the copy item copies, named after the sanitised title', async () => {
    const user = userEvent.setup()
    renderHeader()
    await openMenu(user)

    await user.click(screen.getByRole('menuitem', { name: t('pageHeader.saveMarkdownFile') }))

    await waitFor(() => {
      expect(saved).toHaveLength(1)
    })
    expect(saved[0]?.download).toBe('Work_Plans_ Q3_.md')
    const text = await saved[0]?.blob?.text()
    expect(text).toBe(await pageMarkdownForCopy(PAGE_ID))
    expect(text).toBe(`# ${TITLE}\n\n- see ![shot](shot.png)\n`)
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
      t('pageHeader.markdownFileSaved', { fileName: 'Work_Plans_ Q3_.md' }),
    )
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(screen.queryByRole('menu', { name: t('pageHeader.pageActions') })).toBeNull()
    })
  })

  it('cuts a long title to 200 bytes on a character boundary', async () => {
    const user = userEvent.setup()
    // Three bytes a character: 66 of them fit in 200 bytes, the 67th would not.
    renderHeader('日'.repeat(100))
    await openMenu(user)

    await user.click(screen.getByRole('menuitem', { name: t('pageHeader.saveMarkdownFile') }))

    await waitFor(() => {
      expect(saved).toHaveLength(1)
    })
    expect(saved[0]?.download).toBe(`${'日'.repeat(66)}.md`)
  })

  it('shows an error toast and saves nothing when the export rejects', async () => {
    const user = userEvent.setup()
    exportPageMarkdown = () => {
      throw new Error('export failed')
    }
    renderHeader()
    await openMenu(user)

    await user.click(screen.getByRole('menuitem', { name: t('pageHeader.saveMarkdownFile') }))

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('pageHeader.markdownFileSaveFailed'))
    })
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(saved).toEqual([])
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled()
  })

  describe('on macOS (#6652)', () => {
    beforeEach(() => {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
      __resetPlatformCacheForTests()
    })
    afterEach(() => {
      __resetPlatformCacheForTests()
    })

    it('saves through the backend, then shows the success toast', async () => {
      const calls: unknown[] = []
      saveToDownloads = (args) => {
        calls.push(args)
        return 'Work_Plans_ Q3_.md'
      }
      const user = userEvent.setup()
      renderHeader()
      await openMenu(user)

      await user.click(screen.getByRole('menuitem', { name: t('pageHeader.saveMarkdownFile') }))

      await waitFor(() => {
        expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
          t('pageHeader.markdownFileSaved', { fileName: 'Work_Plans_ Q3_.md' }),
        )
      })
      const bytes = new TextEncoder().encode(`# ${TITLE}\n\n- see ![shot](shot.png)\n`)
      expect(calls).toEqual([
        { fileName: 'Work_Plans_ Q3_.md', bytes: btoa(String.fromCodePoint(...bytes)) },
      ])
      expect(saved).toEqual([])
    })

    it('names the file as the backend saved it when the name was taken', async () => {
      saveToDownloads = () => 'Work_Plans_ Q3_ (1).md'
      const user = userEvent.setup()
      renderHeader()
      await openMenu(user)

      await user.click(screen.getByRole('menuitem', { name: t('pageHeader.saveMarkdownFile') }))

      await waitFor(() => {
        expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
          t('pageHeader.markdownFileSaved', { fileName: 'Work_Plans_ Q3_ (1).md' }),
        )
      })
    })

    it('shows the error toast and no success toast when the backend cannot save', async () => {
      saveToDownloads = () => {
        throw new Error('disk full')
      }
      const user = userEvent.setup()
      renderHeader()
      await openMenu(user)

      await user.click(screen.getByRole('menuitem', { name: t('pageHeader.saveMarkdownFile') }))

      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('pageHeader.markdownFileSaveFailed'))
      })
      expect(saved).toEqual([])
      expect(vi.mocked(toast.success)).not.toHaveBeenCalled()
    })
  })

  it('is reached by ArrowDown from Copy as Markdown and runs on Enter', async () => {
    const user = userEvent.setup()
    renderHeader()
    await openMenu(user)
    const exportItem = screen.getByRole('menuitem', { name: /Copy as Markdown/ })
    exportItem.focus()

    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('menuitem', { name: t('pageHeader.saveMarkdownFile') })).toHaveFocus()
    await user.keyboard('{Enter}')

    await waitFor(() => {
      expect(saved).toHaveLength(1)
    })
  })

  it('has no a11y violations with the menu open', async () => {
    const user = userEvent.setup()
    renderHeader()
    const menu = await openMenu(user)
    screen.getByRole('menuitem', { name: t('pageHeader.saveMarkdownFile') })

    // The menu is portalled out of the render container, so audit it directly.
    await waitFor(async () => {
      expect(await axe(menu)).toHaveNoViolations()
    })
  })

  describe('on Android', () => {
    beforeEach(() => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ANDROID_UA)
      __resetPlatformCacheForTests()
    })

    afterEach(() => {
      __resetPlatformCacheForTests()
    })

    // Android's save says where the file went, under the name the OS
    // gave it, so the header adds no second toast.
    it('saves through the backend and names the file once, as the OS saved it', async () => {
      const calls: unknown[] = []
      saveToDownloads = (args) => {
        calls.push(args)
        // The OS renames a file whose name is taken.
        return 'Work_Plans_ Q3_ (1).md'
      }
      const user = userEvent.setup()
      renderHeader()
      await openMenu(user)

      await user.click(screen.getByRole('menuitem', { name: t('pageHeader.saveMarkdownFile') }))

      await waitFor(() => {
        expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
          t('data.savedToDownloads', { fileName: 'Work_Plans_ Q3_ (1).md' }),
        )
      })
      const bytes = new TextEncoder().encode(`# ${TITLE}\n\n- see ![shot](shot.png)\n`)
      expect(calls).toEqual([
        { fileName: 'Work_Plans_ Q3_.md', bytes: btoa(String.fromCodePoint(...bytes)) },
      ])
      expect(saved).toEqual([])
      // Let the handler run past the save before counting its toasts.
      await act(async () => {})
      expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1)
      expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
    })

    it('leaves Print… out of the menu', async () => {
      const user = userEvent.setup()
      renderHeader()
      await openMenu(user)

      expect(screen.getByRole('menuitem', { name: /Copy as Markdown/ })).toBeInTheDocument()
      expect(
        screen.queryByRole('menuitem', { name: t('pageHeader.print') }),
      ).not.toBeInTheDocument()
    })
  })
})

describe('PageHeader Print… (#6558)', () => {
  it('opens the print dialog and closes the menu', async () => {
    const print = vi.fn()
    vi.stubGlobal('print', print)
    try {
      const user = userEvent.setup()
      renderHeader()
      await openMenu(user)

      await user.click(screen.getByRole('menuitem', { name: t('pageHeader.print') }))

      await waitFor(() => expect(print).toHaveBeenCalledTimes(1))
      await waitFor(() => {
        expect(screen.queryByRole('menu', { name: t('pageHeader.pageActions') })).toBeNull()
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('says it is getting ready, and a second choice meanwhile prints no second time', async () => {
    const print = vi.fn()
    vi.stubGlobal('print', print)
    const read = deferred<void>()
    void printWaitsFor(read.promise)
    vi.mocked(toast.loading).mockReturnValue('preparing')
    try {
      const user = userEvent.setup()
      renderHeader()
      for (let choice = 1; choice <= 2; choice++) {
        await openMenu(user)
        await user.click(screen.getByRole('menuitem', { name: t('pageHeader.print') }))
      }
      expect(vi.mocked(toast.loading).mock.calls).toEqual([[t('pageHeader.printPreparing')]])
      expect(toast.dismiss).not.toHaveBeenCalled()

      read.resolve()
      await waitFor(() => expect(print).toHaveBeenCalled())
      expect(toast.dismiss).toHaveBeenCalledWith('preparing')
      await waitFor(() => expect(isPrintFilling()).toBe(false))
      expect(print).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('prints nothing once the reader has left the page, and lets what stays open go', async () => {
    const print = vi.fn()
    vi.stubGlobal('print', print)
    const read = deferred<void>()
    void printWaitsFor(read.promise)
    const letGo = vi.fn()
    window.addEventListener('afterprint', letGo, { once: true })
    try {
      const user = userEvent.setup()
      const { unmount } = renderHeader()
      await openMenu(user)
      await user.click(screen.getByRole('menuitem', { name: t('pageHeader.print') }))
      expect(print).not.toHaveBeenCalled()

      unmount()
      read.resolve()
      await waitFor(() => expect(toast.dismiss).toHaveBeenCalled())
      expect(print).not.toHaveBeenCalled()
      expect(letGo).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each([
    ['is not told of, as when it is cancelled on Linux', () => {}, 1],
    ['is told of', () => void window.dispatchEvent(new Event('beforeprint')), 0],
    ['is on its way, as on macOS', () => Promise.resolve(), 0],
  ])('lets the filled-in page go itself only when a print %s', async (_case, print, times) => {
    const printed = vi.fn(print)
    vi.stubGlobal('print', printed)
    const letGo = vi.fn()
    window.addEventListener('afterprint', letGo)
    const watching = vi.spyOn(window, 'removeEventListener')
    try {
      const user = userEvent.setup()
      renderHeader()
      await openMenu(user)

      await user.click(screen.getByRole('menuitem', { name: t('pageHeader.print') }))

      await waitFor(() => {
        expect(watching).toHaveBeenCalledWith('beforeprint', expect.any(Function))
      })
      expect(printed).toHaveBeenCalledOnce()
      expect(letGo).toHaveBeenCalledTimes(times)
    } finally {
      watching.mockRestore()
      window.removeEventListener('afterprint', letGo)
      vi.unstubAllGlobals()
    }
  })

  it('says so and lets the filled-in page go when the print command rejects, as it can on macOS', async () => {
    vi.stubGlobal('print', () => Promise.reject(new Error('not allowed')))
    const letGo = vi.fn()
    window.addEventListener('afterprint', letGo, { once: true })
    try {
      const user = userEvent.setup()
      renderHeader()
      await openMenu(user)

      await user.click(screen.getByRole('menuitem', { name: t('pageHeader.print') }))

      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('pageHeader.printFailed'))
      })
      expect(letGo).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('PageHeader kebab — Share…', () => {
  it('gives the page’s text under its title to another app, or says why not', async () => {
    const user = userEvent.setup()
    const shareText = vi.fn()
    window.AgaricShareBridge = {
      readClipboard: () => '',
      readClipboardHtml: () => undefined,
      takePendingText: () => null,
      takePendingAction: () => null,
      setShortcutLabels: () => {},
      showKeyboard: () => {},
      shareText,
    }
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ANDROID_UA)
    __resetPlatformCacheForTests()
    onTestFinished(() => {
      delete window.AgaricShareBridge
      __resetPlatformCacheForTests()
    })
    let source = '**one**\n\n- two\n'
    const asked: unknown[] = []
    blocksSource = (args) => {
      asked.push(args)
      return source
    }
    const share = async () => {
      await openMenu(user)
      await user.click(screen.getByRole('menuitem', { name: t('pageHeader.share') }))
    }
    renderHeader()
    const row = (id: string, parent_id: string, depth: number) => ({
      ...makeBlockRow({ id, parent_id, page_id: PAGE_ID }),
      depth,
    })
    act(() => {
      pageStore.setState({ blocks: [row('B1', PAGE_ID, 0), row('B2', 'B1', 1)] as never })
    })

    await share()
    await waitFor(() => expect(shareText).toHaveBeenCalledWith(TITLE, `${TITLE}\n\none\n\n- two`))
    expect(asked).toEqual([{ blockIds: ['B1'], withChildren: true }])

    source = `${'x'.repeat(200_000)}\n`
    await share()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('pageHeader.shareTooLong')))
    expect(shareText).toHaveBeenCalledTimes(1)
  })
})
