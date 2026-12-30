/**
 * Tests for DataTab component.
 *
 * Validates:
 *  - Renders import and export sections
 *  - Import button triggers file input click
 *  - File selection calls importMarkdown
 *  - Shows import result after success
 *  - Export button calls exportGraphAsZip
 * Export filename embeds the sanitized active space name
 *  - Shows error toast on export failure
 *  - Has no a11y violations (axe)
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { type TypedInvokeHandlers, stubInvoke } from '@/__tests__/helpers/invoke'
import { DataTab } from '@/components/settings/DataTab'
import { __resetImportRunnerForTests } from '@/components/settings/useImportRunner'
import type { SpaceRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { __resetPlatformCacheForTests } from '@/lib/platform'
import { useSpaceStore } from '@/stores/space'

const mockExportGraphAsZip = vi.fn()
const mockExportAllSpacesAsZip = vi.fn()
const mockDownloadBlob = vi.fn()

vi.mock('@/lib/export-graph', () => ({
  exportGraphAsZip: (...args: unknown[]) => mockExportGraphAsZip(...args),
  exportAllSpacesAsZip: (...args: unknown[]) => mockExportAllSpacesAsZip(...args),
}))
vi.mock('@/lib/attachment-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/attachment-utils')>()),
  saveBlob: (...args: unknown[]) => mockDownloadBlob(...args),
}))

const mockImportMarkdown = vi.fn()
const mockImportBibliography = vi.fn()
// Post-import navigation resolves the imported page's title to an
// id via `resolvePageTitle`, then calls `useTabsStore.navigateToPage`.
const mockResolvePageTitle = vi.fn()

vi.mock('@/lib/ipc-helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc-helpers')>()
  return { ...actual, importMarkdown: (...args: unknown[]) => mockImportMarkdown(...args) }
})

// `BibliographySection` calls `commands.importBibliography` from
// `@/lib/bindings` (unwrapped with the helper from `@/lib/app-error`). Wrap
// the spy's resolved value in the `Result` envelope `commands.*` returns; a
// rejection still bubbles as an `AppError`.
vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return {
    ...actual,
    commands: {
      ...actual.commands,
      importBibliography: async (...args: unknown[]) => ({
        status: 'ok',
        data: await mockImportBibliography(...args),
      }),
      resolvePageTitle: async (...args: unknown[]) => ({
        status: 'ok',
        data: await mockResolvePageTitle(...args),
      }),
    },
  }
})

// Mock the tabs store so we can assert post-import navigation
// without standing up the full multi-store navigation chain.
const mockNavigateToPage = vi.fn()
// Assert the per-file failure is logged at ERROR with a
// filename-distinct message (so the rate-limiter doesn't suppress repeats).
const mockLoggerError = vi.fn()
const mockLoggerWarn = vi.fn()
vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
    error: (...args: unknown[]) => mockLoggerError(...args),
  },
}))

import { toast } from 'sonner'

import { useTabsStore } from '@/stores/tabs'

// `import_markdown` now requires `space_id`. Seed a
// default active space in `beforeEach` so the existing tests exercise
// The happy path; per-test overrides (filename test, the new
// "disabled when no space" test below) override this fixture.
const DEFAULT_TEST_SPACE: SpaceRow = {
  id: 'SPACE_DEFAULT',
  name: 'Personal',
  accent_color: 'accent-blue',
}

/**
 * Pick `files`, two notes and a file that does not parse, in the `testId` input;
 * the second note fails. Checks what the user sees while it runs and after.
 */
async function importsInPart(opts: {
  testId: string
  files: File[]
  logged: { parse: string; note: string }
  failed: string[]
}): Promise<void> {
  let release: () => void = () => {}
  mockImportMarkdown
    .mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return {
        page_title: 'Alpha',
        blocks_created: 2,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      }
    })
    .mockRejectedValueOnce({ kind: 'validation', message: 'bad note' })
  render(<DataTab />)
  const input = screen.getByTestId(opts.testId) as HTMLInputElement
  Object.defineProperty(input, 'files', { value: opts.files })
  const pick = () =>
    act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
  await pick()
  await waitFor(() => expect(mockImportMarkdown).toHaveBeenCalledOnce())
  expect(screen.getByTestId('import-progress')).toHaveTextContent('Importing file 1 of 2')

  // One import at a time.
  await pick()
  expect(toast.error).toHaveBeenLastCalledWith(t('data.importAlreadyRunning'))
  expect(mockImportMarkdown).toHaveBeenCalledOnce()

  await act(async () => release())
  await screen.findByTestId('import-result')
  expect(screen.getByTestId('import-result')).toHaveTextContent(
    t('data.importResultPages', { count: 1 }),
  )
  expect(screen.getAllByTestId('import-failure-item').map((item) => item.textContent)).toEqual(
    opts.failed,
  )
  for (const message of Object.values(opts.logged)) {
    expect(mockLoggerError).toHaveBeenCalledWith(
      'DataSettingsTab',
      message,
      { fileName: message.slice(message.indexOf(': ') + 2) },
      expect.anything(),
    )
  }

  // Retry opens the picker the notes came from.
  const [message, options] = vi.mocked(toast.error).mock.lastCall as unknown as [
    string,
    { action: { onClick: () => void } },
  ]
  expect(message).toBe(t('data.importFailuresHeading', { count: 2 }))
  const opened = vi.spyOn(input, 'click')
  options.action.onClick()
  expect(opened).toHaveBeenCalledOnce()
}

beforeEach(() => {
  useTabsStore.setState({ navigateToPage: mockNavigateToPage })
  __resetImportRunnerForTests()
  vi.clearAllMocks()
  // `clearAllMocks` wipes call history but NOT queued `mockImplementationOnce`
  // / `mockResolvedValueOnce` impls. A test that leaves an unconsumed `once`
  // (e.g. the cancel test, whose 2nd file is never reached) would bleed it
  // into the next test — reset the implementation queue explicitly.
  mockDownloadBlob.mockResolvedValue('saved.zip')
  mockImportMarkdown.mockReset()
  mockImportBibliography.mockReset()
  mockResolvePageTitle.mockReset()
  useSpaceStore.setState({
    currentSpaceId: DEFAULT_TEST_SPACE.id,
    availableSpaces: [DEFAULT_TEST_SPACE],
    isReady: true,
  })
  // A run that imported a page refills the resolve store. The mirror
  // card loads its status on mount; unsupported keeps it out of these
  // tests, which `MirrorSection.test.tsx` covers.
  stubInvoke(vi.mocked(invoke), {
    batch_resolve: () => [],
    list_all_pages_in_space: () => [],
    list_all_tags_in_space: () => [],
    // A Markdown file's run first asks which existing pages it updates.
    list_import_merges: () => [],
    get_last_snapshot_ms: () => null,
    get_mirror_status: () => ({
      supported: false,
      folder: null,
      paused: null,
      diverged: [],
      failed: [],
      last_pass_ms: null,
      read_back: true,
      pending: [],
      copy_files: false,
      ask_mass_change: true,
      held: [],
      unmirrored_spaces: [],
      adopted_space: null,
    }),
  })
})

describe('DataTab', () => {
  it('renders import and export sections', () => {
    render(<DataTab />)

    expect(screen.getByText('Import')).toBeInTheDocument()
    expect(screen.getByText('Export all pages')).toBeInTheDocument()
    expect(screen.getByText('Choose files')).toBeInTheDocument()
    expect(screen.getByText('Export this space')).toBeInTheDocument()
  })

  it('data.importDesc is the card description in the header, like the other tabs', () => {
    render(<DataTab />)

    const description = screen.getByText(t('data.importDesc'))
    expect(description).toHaveAttribute('data-slot', 'card-description')
    expect(description.closest('[data-slot="card-header"]')).not.toBeNull()
  })

  // One action per row: each import kind and each export sits beside
  // the text that says what it does.
  it.each([
    ['data.importFilesLabel', 'data.importButton'],
    ['data.importFolderLabel', 'data.importFolderButton'],
    ['data.importObsidianLabel', 'data.importObsidianButton'],
    ['data.importEnexLabel', 'data.importEnexButton'],
    ['data.importJexLabel', 'data.importJexButton'],
    ['data.importBibliographyLabel', 'data.importBibliographyButton'],
    ['data.exportDesc', 'data.exportButton'],
    ['data.exportAllSpacesDesc', 'data.exportAllSpacesButton'],
  ] as const)('%s shares a row with the %s button', (textKey, buttonKey) => {
    render(<DataTab />)

    const row = screen.getByText(t(textKey)).closest('[data-slot="setting-row"]')
    expect(row).not.toBeNull()
    expect(row).toContainElement(screen.getByRole('button', { name: t(buttonKey) }))
    expect(row?.querySelectorAll('button')).toHaveLength(1)
  })

  it('import button triggers file input click', async () => {
    const user = userEvent.setup()
    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const clickSpy = vi.spyOn(fileInput, 'click')

    const importBtn = screen.getByRole('button', { name: /Choose files/i })
    await user.click(importBtn)

    expect(clickSpy).toHaveBeenCalled()
  })

  it('file selection calls importMarkdown with the active spaceId', async () => {
    const importResult = {
      page_title: 'Test Page',
      blocks_created: 5,
      properties_set: 2,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: [],
    }
    mockImportMarkdown.mockResolvedValueOnce(importResult)

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file = new File(['# Hello'], 'test.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    // `importMarkdown` takes `(content, filename,
    // spaceId, dialect, onProgress?)`. Assert the active space's ULID flows
    // through so the backend can stamp `space = ?spaceId` on the imported
    // page. #128 added the 4th `onProgress` callback arg — assert it is a
    // function so the per-block progress channel is always wired up.
    await waitFor(() => {
      expect(mockImportMarkdown).toHaveBeenCalledWith(
        '# Hello',
        'test.md',
        DEFAULT_TEST_SPACE.id,
        'Markdown',
        expect.any(Function),
        // A single-file (non-folder) import has no sibling assets, so
        // `vaultFiles` is null (documented limitation; only the folder picker
        // exposes siblings).
        null,
        // Nor notes for its links to name.
        null,
        // No earlier file of the run wrote a page.
        [],
      )
    })
  })

  it('disables the import button when no active space is selected', () => {
    // `import_markdown` rejects empty / unknown
    // ULIDs. Pre-bootstrap (no active space) the button must stay
    // disabled rather than firing a doomed IPC. Explicitly clear the
    // beforeEach seed for this test only.
    useSpaceStore.setState({
      currentSpaceId: null,
      availableSpaces: [],
      isReady: false,
    })

    render(<DataTab />)

    const importBtn = screen.getByRole('button', { name: /Choose files/i })
    expect(importBtn).toBeDisabled()
  })

  it('surfaces a visible + screen-reader-announced reason when import is gated', () => {
    // A disabled button with only a `title`
    // attribute is invisible on touch (`pointer:coarse`) and on
    // browsers that suppress tooltips for `disabled` controls
    // (Chromium drops the hover synth because the Button has
    // `disabled:pointer-events-none`). The visible inline hint plus
    // `aria-describedby` on the button covers desktop, mobile, and AT.
    useSpaceStore.setState({
      currentSpaceId: null,
      availableSpaces: [],
      isReady: false,
    })

    render(<DataTab />)

    const hint = screen.getByTestId('import-space-not-ready-hint')
    expect(hint).toHaveTextContent('Select a space before importing.')
    expect(screen.queryByTestId('import-target-space')).toBeNull()
    // Polite live-region so the announcement does not interrupt other
    // status messages (e.g. import progress in the same panel).
    expect(hint).toHaveAttribute('aria-live', 'polite')

    // The disabled button references the hint via `aria-describedby`,
    // so a screen reader reading the focused button also hears the
    // reason. This is the contract — without it the button is just
    // "Choose files, dimmed" with no explanation.
    const importBtn = screen.getByRole('button', { name: /Choose files/i })
    expect(importBtn).toHaveAttribute('aria-describedby', hint.id)
  })

  it('hides the import-not-ready hint once a space becomes active', () => {
    // Sanity check: when the SpaceStore eventually hydrates, the hint
    // disappears and `aria-describedby` is dropped — otherwise screen
    // readers would announce a stale "Select a space…" forever.
    render(<DataTab />)

    expect(screen.queryByTestId('import-space-not-ready-hint')).not.toBeInTheDocument()
    const importBtn = screen.getByRole('button', { name: /Choose files/i })
    expect(importBtn).not.toBeDisabled()
    expect(importBtn).not.toHaveAttribute('aria-describedby')
  })

  it('shows import result after success', async () => {
    const importResult = {
      page_title: 'Test Page',
      blocks_created: 5,
      properties_set: 2,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: [],
    }
    mockImportMarkdown.mockResolvedValueOnce(importResult)

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file = new File(['# Hello'], 'test.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await waitFor(() => {
      expect(screen.getByText(/5 blocks/)).toBeInTheDocument()
      expect(screen.getByText(/2 properties/)).toBeInTheDocument()
    })
  })

  it('renders streamed per-block progress from the import channel (#128)', async () => {
    // The 4th `onProgress` arg receives
    // `started` → `progress` → `complete` events over a Channel. Drive
    // them through the mock and assert the intra-file block bar + label
    // reflect the stream while the import is in flight.
    let resolveImport: (r: unknown) => void = () => {}
    mockImportMarkdown.mockImplementationOnce(
      (
        _content: string,
        _filename: string,
        _spaceId: string,
        _dialect: string,
        onProgress?: (u: {
          kind: string
          blocks_total?: number
          blocks_done?: number
          blocks_created?: number
          properties_set?: number
          page_title?: string
        }) => void,
      ) => {
        // Emit a started + two progress ticks synchronously so the UI
        // updates mid-import, then hold the promise open so the
        // in-flight progress UI stays mounted for the assertions.
        onProgress?.({ kind: 'started', page_title: 'Big', blocks_total: 3 })
        onProgress?.({ kind: 'progress', blocks_done: 1, blocks_total: 3 })
        onProgress?.({ kind: 'progress', blocks_done: 2, blocks_total: 3 })
        return new Promise((resolve) => {
          resolveImport = resolve
        })
      },
    )

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file = new File(['- a\n- b\n- c'], 'big.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    // The streamed `progress` events drive a determinate block bar.
    await waitFor(() => {
      const label = screen.getByTestId('import-block-progress')
      expect(label).toHaveTextContent('Block 2 of 3')
    })
    const bar = screen.getByTestId('import-block-progress-bar') as HTMLProgressElement
    expect(bar.value).toBe(2)
    expect(bar.max).toBe(3)

    // Resolve the import so the loop completes and unmounts the progress UI.
    await act(async () => {
      resolveImport({
        page_title: 'Big',
        blocks_created: 3,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })
    })

    await waitFor(() => {
      expect(screen.queryByTestId('import-block-progress')).not.toBeInTheDocument()
    })
  })

  it('export button calls exportGraphAsZip', async () => {
    const user = userEvent.setup()
    const mockBlob = new Blob(['zip'], { type: 'application/zip' })
    mockExportGraphAsZip.mockResolvedValueOnce({
      blob: mockBlob,
      exportedPages: 1,
      skippedPages: 0,
      skippedAttachments: 0,
    })

    render(<DataTab />)

    const exportBtn = screen.getByRole('button', { name: 'Export this space' })
    await user.click(exportBtn)

    await waitFor(() => {
      expect(mockExportGraphAsZip).toHaveBeenCalled()
      expect(mockDownloadBlob).toHaveBeenCalledWith(
        mockBlob,
        expect.stringMatching(/agaric-export-.+\.zip/),
      )
      expect(toast.success).toHaveBeenCalledWith('Exported as saved.zip')
    })
  })

  it('export filename includes the sanitized active space name', async () => {
    const user = userEvent.setup()
    const mockBlob = new Blob(['zip'], { type: 'application/zip' })
    mockExportGraphAsZip.mockResolvedValueOnce({
      blob: mockBlob,
      exportedPages: 1,
      skippedPages: 0,
      skippedAttachments: 0,
    })

    const STAR_SPACE: SpaceRow = {
      id: 'SPACE_STAR',
      name: '🌟 My Project',
      accent_color: 'accent-emerald',
    }
    useSpaceStore.setState({
      currentSpaceId: STAR_SPACE.id,
      availableSpaces: [STAR_SPACE],
      isReady: true,
    })

    render(<DataTab />)

    const exportBtn = screen.getByRole('button', { name: 'Export this space' })
    await user.click(exportBtn)

    await waitFor(() => {
      expect(mockDownloadBlob).toHaveBeenCalledWith(
        mockBlob,
        // Sanitized: lowercased, non-alphanumeric runs collapsed to `-`,
        // leading/trailing dashes trimmed. So "🌟 My Project" becomes
        // "my-project" in the filename.
        expect.stringMatching(/^agaric-export-my-project-\d{4}-\d{2}-\d{2}\.zip$/),
      )
    })
  })

  it('names the folder too on a Mac, where the backend saves to Downloads', async () => {
    const userAgent = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15')
    onTestFinished(() => {
      userAgent.mockRestore()
      __resetPlatformCacheForTests()
    })
    __resetPlatformCacheForTests()
    mockExportGraphAsZip.mockResolvedValueOnce({
      blob: new Blob(['zip']),
      exportedPages: 1,
      skippedPages: 0,
      skippedAttachments: 0,
    })
    render(<DataTab />)
    await userEvent.setup().click(screen.getByRole('button', { name: t('data.exportButton') }))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        t('data.savedToDownloads', { fileName: 'saved.zip' }),
      ),
    )
  })

  // Android saves through the backend, so the rows work there. The save
  // itself says where the file went, so the export adds no second toast.
  describe('on Android (#6546)', () => {
    let userAgent: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
      userAgent = vi
        .spyOn(navigator, 'userAgent', 'get')
        .mockReturnValue(
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
        )
      __resetPlatformCacheForTests()
    })

    afterEach(() => {
      userAgent.mockRestore()
      __resetPlatformCacheForTests()
    })

    it.each([
      [
        t('data.exportButton'),
        () =>
          mockExportGraphAsZip.mockResolvedValueOnce({
            blob: new Blob(['zip']),
            skippedPages: 0,
            skippedAttachments: 0,
          }),
      ],
      [
        t('data.exportAllSpacesButton'),
        () =>
          mockExportAllSpacesAsZip.mockResolvedValueOnce({
            blob: new Blob(['zip']),
            spaceCount: 2,
            skippedPages: 0,
            skippedAttachments: 0,
          }),
      ],
    ])('%s is enabled, saves, and leaves the success toast to the save', async (name, build) => {
      const user = userEvent.setup()
      build()
      render(<DataTab />)
      const button = screen.getByRole('button', { name })
      expect(button).toBeEnabled()

      await user.click(button)

      await waitFor(() => expect(mockDownloadBlob).toHaveBeenCalledTimes(1))
      // The button is enabled again once the handler, toast and all, has run.
      await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled())
      expect(toast.success).not.toHaveBeenCalled()
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('still warns when an export skipped pages', async () => {
      const user = userEvent.setup()
      mockExportGraphAsZip.mockResolvedValueOnce({
        blob: new Blob(['zip']),
        skippedPages: 2,
        skippedAttachments: 0,
      })
      render(<DataTab />)

      await user.click(screen.getByRole('button', { name: t('data.exportButton') }))

      await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
    })
  })

  it.each([
    ['an error of its own', new Error('export error')],
    ['a refusal of the backend', { kind: 'database', message: 'locked' }],
  ])('shows error toast on export failure: %s', async (_what, failure) => {
    const user = userEvent.setup()
    mockExportGraphAsZip.mockRejectedValueOnce(failure)

    render(<DataTab />)

    const exportBtn = screen.getByRole('button', { name: 'Export this space' })
    await user.click(exportBtn)

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Export failed')
    })
  })

  it.each(['Export this space', 'Export all spaces'])(
    '%s says so when the disk is full',
    async (name) => {
      const user = userEvent.setup()
      const full = { kind: 'storage_full', message: 'No space left on device' }
      mockExportGraphAsZip.mockRejectedValue(full)
      mockExportAllSpacesAsZip.mockRejectedValue(full)
      render(<DataTab />)

      await user.click(screen.getByRole('button', { name }))

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledExactlyOnceWith(t('data.exportNoSpace'))
      })
    },
  )

  // The success toast waits for the save, so a save that failed never shows it.
  it.each([
    ['Export this space', mockExportGraphAsZip],
    ['Export all spaces', mockExportAllSpacesAsZip],
  ])('%s shows the error toast and no success toast when the save fails', async (name, build) => {
    const user = userEvent.setup()
    build.mockResolvedValueOnce({
      blob: new Blob(['zip']),
      spaceCount: 1,
      skippedPages: 0,
      skippedAttachments: 0,
    })
    mockDownloadBlob.mockRejectedValueOnce(new Error('disk full'))

    render(<DataTab />)
    await user.click(screen.getByRole('button', { name }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Export failed')
    })
    expect(toast.success).not.toHaveBeenCalled()
  })

  // `exportGraphAsZip` no longer silently reports success when it
  // dropped pages/attachments: the caller must surface a warning toast (still
  // downloading the ZIP, which carries its own `export-report.txt`) instead
  // of the plain success toast.
  it('shows a warning toast (not the plain success toast) when pages/attachments were skipped (#2965)', async () => {
    const user = userEvent.setup()
    const mockBlob = new Blob(['zip'], { type: 'application/zip' })
    mockExportGraphAsZip.mockResolvedValueOnce({
      blob: mockBlob,
      exportedPages: 2,
      skippedPages: 2,
      skippedAttachments: 1,
    })

    render(<DataTab />)

    const exportBtn = screen.getByRole('button', { name: 'Export this space' })
    await user.click(exportBtn)

    await waitFor(() => {
      // Still downloads the (partial) ZIP.
      expect(mockDownloadBlob).toHaveBeenCalledWith(
        mockBlob,
        expect.stringMatching(/agaric-export-.+\.zip/),
      )
      expect(toast.warning).toHaveBeenCalledWith(
        'Export finished with some items skipped: 2 pages skipped; 1 attachment skipped',
      )
    })
    expect(toast.success).not.toHaveBeenCalled()
  })

  // The zero-skipped (happy) path must be unchanged: plain success
  // toast, no warning.
  it('shows the plain success toast and no warning when nothing was skipped (#2965)', async () => {
    const user = userEvent.setup()
    const mockBlob = new Blob(['zip'], { type: 'application/zip' })
    mockExportGraphAsZip.mockResolvedValueOnce({
      blob: mockBlob,
      exportedPages: 3,
      skippedPages: 0,
      skippedAttachments: 0,
    })

    render(<DataTab />)

    const exportBtn = screen.getByRole('button', { name: 'Export this space' })
    await user.click(exportBtn)

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('Exported as saved.zip')
    })
    expect(toast.warning).not.toHaveBeenCalled()
  })

  // Whole-vault "Export all spaces" action, a sibling of the
  // single active-space "Export this space" button above (which
  // `exportAllSpacesAsZip` never touches, and vice versa).
  describe('export all spaces (#2964)', () => {
    it('the new button triggers exportAllSpacesAsZip and downloads the ZIP, leaving the single-space button untouched', async () => {
      const user = userEvent.setup()
      const mockBlob = new Blob(['zip'], { type: 'application/zip' })
      mockExportAllSpacesAsZip.mockResolvedValueOnce({
        blob: mockBlob,
        spaceCount: 2,
        exportedPages: 5,
        skippedPages: 0,
        skippedAttachments: 0,
      })

      render(<DataTab />)

      const exportAllSpacesBtn = screen.getByRole('button', { name: 'Export all spaces' })
      await user.click(exportAllSpacesBtn)

      await waitFor(() => {
        expect(mockExportAllSpacesAsZip).toHaveBeenCalled()
        expect(mockDownloadBlob).toHaveBeenCalledWith(
          mockBlob,
          expect.stringMatching(/agaric-export-all-spaces-\d{4}-\d{2}-\d{2}\.zip/),
        )
        expect(toast.success).toHaveBeenCalledWith('Exported as saved.zip')
      })
      // The single-space exporter is a fully separate action — clicking the
      // all-spaces button must never invoke it.
      expect(mockExportGraphAsZip).not.toHaveBeenCalled()
    })

    it('the single-space "Export this space" button still triggers exportGraphAsZip only', async () => {
      const user = userEvent.setup()
      const mockBlob = new Blob(['zip'], { type: 'application/zip' })
      mockExportGraphAsZip.mockResolvedValueOnce({
        blob: mockBlob,
        exportedPages: 1,
        skippedPages: 0,
        skippedAttachments: 0,
      })

      render(<DataTab />)

      const exportBtn = screen.getByRole('button', { name: 'Export this space' })
      await user.click(exportBtn)

      await waitFor(() => {
        expect(mockExportGraphAsZip).toHaveBeenCalled()
      })
      expect(mockExportAllSpacesAsZip).not.toHaveBeenCalled()
    })

    it('shows a distinct "no spaces" warning and does not download when the vault has zero spaces', async () => {
      const user = userEvent.setup()
      mockExportAllSpacesAsZip.mockResolvedValueOnce({
        blob: new Blob(['zip'], { type: 'application/zip' }),
        spaceCount: 0,
        exportedPages: 0,
        skippedPages: 0,
        skippedAttachments: 0,
      })

      render(<DataTab />)

      const exportAllSpacesBtn = screen.getByRole('button', { name: 'Export all spaces' })
      await user.click(exportAllSpacesBtn)

      await waitFor(() => {
        expect(toast.warning).toHaveBeenCalledWith('No spaces to export')
      })
      expect(mockDownloadBlob).not.toHaveBeenCalled()
      expect(toast.success).not.toHaveBeenCalled()
      // Regression guard: the zero-spaces branch must re-enable the button
      // (not strand it disabled/loading forever) — a prior version of this
      // handler `return`ed from inside the `try` before its trailing
      // `setExportingAllSpaces(false)`, which is not in a `finally`.
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Export all spaces' })).not.toBeDisabled()
      })
    })

    it('shows a warning toast (not plain success) when the all-spaces export skipped items', async () => {
      const user = userEvent.setup()
      const mockBlob = new Blob(['zip'], { type: 'application/zip' })
      mockExportAllSpacesAsZip.mockResolvedValueOnce({
        blob: mockBlob,
        spaceCount: 2,
        exportedPages: 3,
        skippedPages: 1,
        skippedAttachments: 2,
      })

      render(<DataTab />)

      const exportAllSpacesBtn = screen.getByRole('button', { name: 'Export all spaces' })
      await user.click(exportAllSpacesBtn)

      await waitFor(() => {
        expect(mockDownloadBlob).toHaveBeenCalledWith(mockBlob, expect.any(String))
        expect(toast.warning).toHaveBeenCalledWith(
          'Export finished with some items skipped: 1 page skipped; 2 attachments skipped',
        )
      })
      expect(toast.success).not.toHaveBeenCalled()
    })

    it('shows an error toast on export-all-spaces failure', async () => {
      const user = userEvent.setup()
      mockExportAllSpacesAsZip.mockRejectedValueOnce(new Error('export all failed'))

      render(<DataTab />)

      const exportAllSpacesBtn = screen.getByRole('button', { name: 'Export all spaces' })
      await user.click(exportAllSpacesBtn)

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith('Export failed')
      })
      expect(mockDownloadBlob).not.toHaveBeenCalled()
    })

    it('has no a11y violations in the export card with the new button present', async () => {
      const { container } = render(<DataTab />)

      expect(screen.getByRole('button', { name: 'Export all spaces' })).toBeInTheDocument()

      await waitFor(async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      })
    })
  })

  it('shows per-file progress text during multi-file import', async () => {
    let resolveFirst: (v: unknown) => void = () => {}
    let resolveSecond: (v: unknown) => void = () => {}
    mockImportMarkdown
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveFirst = r
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveSecond = r
          }),
      )

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file1 = new File(['# A'], 'one.md', { type: 'text/markdown' })
    const file2 = new File(['# B'], 'two.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file1, file2] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await waitFor(() => {
      expect(screen.getByText('Importing file 1 of 2: one.md')).toBeInTheDocument()
    })

    await act(async () => {
      resolveFirst({
        page_title: 'one',
        blocks_created: 1,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })
    })

    await waitFor(() => {
      expect(screen.getByText('Importing file 2 of 2: two.md')).toBeInTheDocument()
    })

    await act(async () => {
      resolveSecond({
        page_title: 'two',
        blocks_created: 1,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })
    })

    await waitFor(() => {
      expect(screen.queryByText(/Importing file/)).not.toBeInTheDocument()
    })
  })

  it('shows cumulative blocks + bytes secondary line after first file completes', async () => {
    let resolveFirst: (v: unknown) => void = () => {}
    let resolveSecond: (v: unknown) => void = () => {}
    mockImportMarkdown
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveFirst = r
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveSecond = r
          }),
      )

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    // 2048-byte payload so formatBytes promotes to "2.0 KB" and the
    // assertion below isn't sensitive to platform-specific quirks of
    // a sub-1KB byte count rendering.
    const file1 = new File(['x'.repeat(2048)], 'one.md', { type: 'text/markdown' })
    const file2 = new File(['# B'], 'two.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file1, file2] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    // Before any file has finished, the secondary line is hidden — we
    // don't want to show "0 blocks · 0 B" while the first IPC is in
    // flight.
    expect(screen.queryByTestId('import-progress-detail')).not.toBeInTheDocument()

    await act(async () => {
      resolveFirst({
        page_title: 'one',
        blocks_created: 7,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })
    })

    // After file 1 resolves, the secondary line appears with
    // cumulative blocks (7) and bytes (2048 = 2.0 KB).
    await waitFor(() => {
      const detail = screen.getByTestId('import-progress-detail')
      expect(detail).toHaveTextContent('7 blocks')
      expect(detail).toHaveTextContent('2.0 KB')
    })

    await act(async () => {
      resolveSecond({
        page_title: 'two',
        blocks_created: 3,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })
    })

    // Once the import finishes, the secondary line disappears along
    // with the rest of the progress UI.
    await waitFor(() => {
      expect(screen.queryByTestId('import-progress-detail')).not.toBeInTheDocument()
    })
  })

  it('hides secondary progress line when no blocks/bytes are reported yet', async () => {
    let resolveFirst: (v: unknown) => void = () => {}
    mockImportMarkdown.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveFirst = r
        }),
    )

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file1 = new File(['# A'], 'one.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file1] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    // Primary "Importing file 1 of 1" line is visible while the IPC is
    // pending, but the secondary detail line stays hidden until at
    // least one file has resolved.
    await waitFor(() => {
      expect(screen.getByTestId('import-progress')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('import-progress-detail')).not.toBeInTheDocument()

    await act(async () => {
      resolveFirst({
        page_title: 'one',
        blocks_created: 1,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })
    })
  })

  it('renders a <progress> bar alongside the text during multi-file import', async () => {
    let resolveFirst: (v: unknown) => void = () => {}
    let resolveSecond: (v: unknown) => void = () => {}
    mockImportMarkdown
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveFirst = r
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveSecond = r
          }),
      )

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file1 = new File(['# A'], 'one.md', { type: 'text/markdown' })
    const file2 = new File(['# B'], 'two.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file1, file2] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    // Progress bar tracks the current file index against the total.
    const progressBar = (await screen.findByTestId('import-progress-bar')) as HTMLProgressElement
    expect(progressBar.tagName).toBe('PROGRESS')
    // The first of two files is under way, and none is done.
    expect(progressBar.value).toBe(0)
    expect(progressBar.max).toBe(2)

    await act(async () => {
      resolveFirst({
        page_title: 'one',
        blocks_created: 1,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })
    })

    await waitFor(() => {
      const updated = screen.getByTestId('import-progress-bar') as HTMLProgressElement
      expect(updated.value).toBe(1)
    })

    await act(async () => {
      resolveSecond({
        page_title: 'two',
        blocks_created: 1,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })
    })

    // Once the import finishes, the progress bar disappears.
    await waitFor(() => {
      expect(screen.queryByTestId('import-progress-bar')).not.toBeInTheDocument()
    })
  })

  it('has no a11y violations', async () => {
    const { container } = render(<DataTab />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // Soft parse warnings are surfaced as their actual strings in an
  // expandable list, not just an opaque count.
  it('renders warning strings in an expandable details list (#1928)', async () => {
    mockImportMarkdown.mockResolvedValueOnce({
      page_title: 'Doc',
      blocks_created: 4,
      properties_set: 0,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: ['Dropped malformed YAML on line 2', 'Unrecognized property "foo"'],
    })

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file = new File(['# Hello'], 'doc.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    // The collapsible summary shows the warning count…
    await waitFor(() => {
      expect(screen.getByTestId('import-warnings-heading')).toHaveTextContent('2 warnings')
    })
    // …and so few are listed without a press.
    expect(screen.getByTestId('import-result-details')).toHaveAttribute('open')
    expect(screen.getByText('Dropped malformed YAML on line 2')).toBeInTheDocument()
    expect(screen.getByText('Unrecognized property "foo"')).toBeInTheDocument()
  })

  it('opens a result of three details, and folds one of four', async () => {
    mockImportMarkdown.mockRejectedValue(new Error('boom'))
    render(<DataTab />)
    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const fail = async (count: number) => {
      const files = Array.from({ length: count }, (_, i) => new File(['x'], `f${i}.md`))
      Object.defineProperty(fileInput, 'files', { value: files, configurable: true })
      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await waitFor(() => {
        expect(screen.getAllByTestId('import-failure-item')).toHaveLength(count)
      })
    }

    await fail(3)
    expect(screen.getByTestId('import-result-details')).toHaveAttribute('open')
    await fail(4)
    expect(screen.getByTestId('import-result-details')).not.toHaveAttribute('open')
  })

  // When many files fail, only the first N are shown until the user
  // expands the list.
  it('caps the failure list and reveals the rest on "Show all" (#1928)', async () => {
    const user = userEvent.setup()
    // 7 files, all fail → 7 failure rows, capped at 5 until expanded.
    mockImportMarkdown.mockRejectedValue(new Error('boom'))

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const files = Array.from(
      { length: 7 },
      (_, i) => new File(['x'], `f${i}.md`, { type: 'text/markdown' }),
    )
    Object.defineProperty(fileInput, 'files', { value: files })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await waitFor(() => {
      expect(screen.getByTestId('import-result-details')).toBeInTheDocument()
    })
    expect(screen.getByTestId('import-result-details')).not.toHaveAttribute('open')
    // At rest: only the first 5 failure rows are rendered.
    expect(screen.getAllByTestId('import-failure-item')).toHaveLength(5)

    await user.click(screen.getByTestId('import-details-toggle'))
    expect(screen.getAllByTestId('import-failure-item')).toHaveLength(7)
    // The marker strings are the actual failure messages, not an opaque count.
    // Each row now appends the failure reason, so match on a
    // substring (`<name>: <reason>`) rather than the reason-less string.
    expect(screen.getByText(/Failed to import f6\.md: boom/)).toBeInTheDocument()
  })

  // When every file fails, show an error-toned state and fire NO
  // success toast.
  it('shows an error state and no success toast when every file fails (#1928)', async () => {
    mockImportMarkdown.mockRejectedValue(new Error('boom'))

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file1 = new File(['x'], 'a.md', { type: 'text/markdown' })
    const file2 = new File(['y'], 'b.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file1, file2] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await waitFor(() => {
      expect(screen.getByTestId('import-result-error')).toHaveTextContent(
        'All 2 files failed to import.',
      )
    })
    // No green success toast for a total failure.
    expect(toast.success).not.toHaveBeenCalled()
    // An error toast is surfaced instead.
    expect(toast.error).toHaveBeenCalledWith('All 2 files failed to import.')
  })

  // Partial failure suppresses the success toast and offers a retry.
  it('does not fire a success toast on partial failure (#1928)', async () => {
    mockImportMarkdown
      .mockResolvedValueOnce({
        page_title: 'ok',
        blocks_created: 3,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })
      .mockRejectedValueOnce(new Error('boom'))

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file1 = new File(['x'], 'ok.md', { type: 'text/markdown' })
    const file2 = new File(['y'], 'bad.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file1, file2] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await waitFor(() => {
      expect(screen.getByTestId('import-failures-heading')).toHaveTextContent(
        '1 file failed to import',
      )
      // The durable summary counts successful imports, not selected files.
      expect(screen.getByText('Imported 1 page, 3 blocks')).toBeInTheDocument()
    })
    expect(toast.success).not.toHaveBeenCalled()
    // notify.retry routes through toast.error with a retry action.
    expect(toast.error).toHaveBeenCalled()
    // The failure row now appends the underlying reason.
    expect(screen.getByText(/Failed to import bad\.md: boom/)).toBeInTheDocument()
  })

  // The result region is a polite live region so the outcome is
  // announced when the progress region clears.
  it('wraps the import result in a polite status live region (#1929)', async () => {
    mockImportMarkdown.mockResolvedValueOnce({
      page_title: 'Doc',
      blocks_created: 1,
      properties_set: 0,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: [],
    })

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file = new File(['# Hello'], 'doc.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await waitFor(() => {
      const region = screen.getByTestId('import-result')
      expect(region).toHaveAttribute('role', 'status')
      expect(region).toHaveAttribute('aria-live', 'polite')
      expect(region).toHaveAttribute('aria-atomic', 'true')
    })
  })

  // Both progress bars carry distinguishing accessible names.
  it('gives both progress bars accessible names (#1929)', async () => {
    let resolveImport: (v: unknown) => void = () => {}
    mockImportMarkdown.mockImplementationOnce(
      (
        _c: string,
        _f: string,
        _s: string,
        _d: string,
        onProgress?: (u: { kind: string; blocks_total?: number; blocks_done?: number }) => void,
      ) => {
        onProgress?.({ kind: 'started', blocks_total: 3 })
        onProgress?.({ kind: 'progress', blocks_done: 1, blocks_total: 3 })
        return new Promise((resolve) => {
          resolveImport = resolve
        })
      },
    )

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file = new File(['- a\n- b\n- c'], 'big.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await waitFor(() => {
      const fileBar = screen.getByTestId('import-progress-bar')
      const blockBar = screen.getByTestId('import-block-progress-bar')
      expect(fileBar).toHaveAccessibleName('File import progress')
      expect(blockBar).toHaveAccessibleName('Block import progress')
      // Distinct names so AT can tell the two bars apart.
      expect(fileBar.getAttribute('aria-label')).not.toBe(blockBar.getAttribute('aria-label'))
    })

    await act(async () => {
      resolveImport({
        page_title: 'Big',
        blocks_created: 3,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })
    })
  })

  // Axe audit of the rendered result panel (with failures + warnings).
  it('has no a11y violations with a populated result panel (#1929)', async () => {
    mockImportMarkdown
      .mockResolvedValueOnce({
        page_title: 'ok',
        blocks_created: 2,
        properties_set: 1,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: ['a warning'],
      })
      .mockRejectedValueOnce(new Error('boom'))

    const { container } = render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file1 = new File(['x'], 'ok.md', { type: 'text/markdown' })
    const file2 = new File(['y'], 'bad.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file1, file2] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await waitFor(() => {
      expect(screen.getByTestId('import-result-details')).toBeInTheDocument()
    })

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // The folder/vault input must carry `webkitdirectory`; without
  // it `file.webkitRelativePath` is always empty and the #1446
  // folder→namespace mapping can never fire.
  it('exposes a folder input carrying webkitdirectory (#1927)', () => {
    render(<DataTab />)

    const folderInput = screen.getByTestId('import-folder-input') as HTMLInputElement
    // jsdom lowercases the attribute; assert presence (value is empty string).
    expect(folderInput.hasAttribute('webkitdirectory')).toBe(true)

    // A dedicated button drives it, distinct from "Choose files".
    expect(screen.getByTestId('import-folder-button')).toBeInTheDocument()
  })

  // The dedicated "Import Obsidian vault" affordance is a discoverable,
  // explicitly-named entry point. Like the generic folder button its input must
  // carry `webkitdirectory` (a vault is a folder pick), and a distinct,
  // Obsidian-labelled button must drive it so vault support is not hidden behind
  // the generic "Import folder" label.
  it('exposes a dedicated Obsidian vault affordance carrying webkitdirectory (#2510)', () => {
    render(<DataTab />)

    const vaultInput = screen.getByTestId('import-obsidian-input') as HTMLInputElement
    // jsdom lowercases the attribute; assert presence (value is empty string).
    expect(vaultInput.hasAttribute('webkitdirectory')).toBe(true)

    // A distinct, discoverable button, labelled for Obsidian and separate from
    // the generic "Import folder" / "Choose files" affordances.
    const vaultBtn = screen.getByTestId('import-obsidian-button')
    expect(vaultBtn).toBeInTheDocument()
    expect(vaultBtn).toHaveTextContent('Import Obsidian vault')
    expect(screen.getByRole('button', { name: /Import Obsidian vault/i })).toBeInTheDocument()
  })

  // A vault import lands in a space, so the affordance is gated on an
  // active space exactly like the other import buttons (no doomed IPC).
  it('disables the Obsidian vault button when no active space is selected (#2510)', () => {
    useSpaceStore.setState({
      currentSpaceId: null,
      availableSpaces: [],
      isReady: false,
    })

    render(<DataTab />)

    expect(screen.getByTestId('import-obsidian-button')).toBeDisabled()
  })

  // A folder pick made through the Obsidian button flows through the
  // SAME `handleFileImport` path, so a vault-relative `.md` file is imported
  // with its folder-relative path (the folder→namespace mapping), proving
  // the affordance is wired to the real import pipeline and not a dead button.
  it('imports a picked vault file through the Obsidian affordance (#2510)', async () => {
    mockImportMarkdown.mockResolvedValueOnce({
      page_title: 'Note',
      blocks_created: 3,
      properties_set: 0,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: [],
    })

    render(<DataTab />)

    const vaultInput = screen.getByTestId('import-obsidian-input') as HTMLInputElement
    const file = new File(['# Note'], 'Note.md', { type: 'text/markdown' })
    // Emulate a folder pick: the browser prefixes the chosen vault folder name.
    Object.defineProperty(file, 'webkitRelativePath', { value: 'MyVault/Note.md' })
    Object.defineProperty(vaultInput, 'files', { value: [file] })

    await act(async () => {
      vaultInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await waitFor(() => {
      expect(mockImportMarkdown).toHaveBeenCalledWith(
        '# Note',
        // The path below the picked folder drives the namespace
        // mapping; the folder's own name is no part of it.
        'Note.md',
        DEFAULT_TEST_SPACE.id,
        'Markdown',
        expect.any(Function),
        // No attachment refs in the content ⇒ null vaultFiles payload.
        null,
        // No `[[Name]]` links ⇒ no vault notes, which still marks a folder's note.
        [],
        // No earlier file of the run wrote a page.
        [],
      )
    })
  })

  // The import target space must be visible so the destination is
  // not silent.
  it('shows the import target space name (#1927)', () => {
    render(<DataTab />)

    const label = screen.getByTestId('import-target-space')
    expect(label).toHaveTextContent('Importing into: Personal')
  })

  // A failed file surfaces its actual error reason, not just the
  // generic "Failed to import <name>".
  it('renders the failure reason for a failed file (#1935)', async () => {
    mockImportMarkdown.mockRejectedValueOnce(
      // The IPC AppError wire shape: { kind, message }. Validation errors
      // carry real text the user should see.
      { kind: 'validation', message: 'space_id does not refer to a live space block' },
    )

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file = new File(['# Hello'], 'bad.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await waitFor(() => {
      expect(
        screen.getByText('Failed to import bad.md: space_id does not refer to a live space block'),
      ).toBeInTheDocument()
    })
  })

  // The per-file failure is logged at ERROR with a
  // filename-distinct message so the logger's rate-limiter (keyed on
  // module:message) doesn't suppress repeats across a multi-file import.
  it('logs each file failure at error with a filename-distinct message (#1935)', async () => {
    mockImportMarkdown
      .mockRejectedValueOnce(new Error('boom-a'))
      .mockRejectedValueOnce(new Error('boom-b'))

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file1 = new File(['x'], 'a.md', { type: 'text/markdown' })
    const file2 = new File(['y'], 'b.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file1, file2] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await waitFor(() => {
      expect(mockLoggerError).toHaveBeenCalledTimes(2)
    })
    // logger.error(module, message, data, cause) — message MUST include the
    // filename so the two calls have DISTINCT keys.
    const messages = mockLoggerError.mock.calls.map((c) => c[1] as string)
    expect(messages).toContain('file import failed: a.md')
    expect(messages).toContain('file import failed: b.md')
    expect(new Set(messages).size).toBe(2)
    // It is an ERROR, never demoted to WARN for this code path.
    expect(mockLoggerWarn).not.toHaveBeenCalled()
  })

  // After a successful import the result panel offers a navigation
  // action that resolves the imported page and calls navigateToPage.
  it('navigates to the imported page from the View action (#1927)', async () => {
    const user = userEvent.setup()
    mockImportMarkdown.mockResolvedValueOnce({
      page_title: 'My Imported Page',
      blocks_created: 4,
      properties_set: 0,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: [],
    })
    mockResolvePageTitle.mockResolvedValueOnce({ title: 'My Imported Page', page_id: 'PAGE_ULID' })

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file = new File(['# Hello'], 'page.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    const viewBtn = await screen.findByTestId('import-view-button')
    // The user went to another space meanwhile.
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'ELSEWHERE' })
    })
    await user.click(viewBtn)

    await waitFor(() => {
      // Resolves the title → id, scoped to the target space …
      expect(mockResolvePageTitle).toHaveBeenCalledWith('My Imported Page', {
        kind: 'active',
        space_id: DEFAULT_TEST_SPACE.id,
      })
      // … then reuses the app's navigation action.
      expect(mockNavigateToPage).toHaveBeenCalledWith('PAGE_ULID', 'My Imported Page')
    })
    expect(useSpaceStore.getState().currentSpaceId).toBe(DEFAULT_TEST_SPACE.id)
  })

  // Cancel stops the loop between files and reports how many were
  // imported before the abort.
  it('cancels a multi-file import and reports partial progress (#1927)', async () => {
    const user = userEvent.setup()
    let resolveFirst: (v: unknown) => void = () => {}
    mockImportMarkdown
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveFirst = r
          }),
      )
      // Second file should NEVER be reached once cancel is set before it.
      .mockImplementationOnce(() => {
        throw new Error('second file should not start after cancel')
      })

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file1 = new File(['# A'], 'one.md', { type: 'text/markdown' })
    const file2 = new File(['# B'], 'two.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file1, file2] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    // First file is in flight — the Cancel affordance is visible. Click it
    // so the abort flag is set before the loop advances to file two.
    const cancelBtn = await screen.findByTestId('import-cancel-button')
    await user.click(cancelBtn)
    // The file under way is finished first, which the button says.
    expect(cancelBtn).toHaveTextContent(t('data.importStopping'))
    expect(cancelBtn).toBeDisabled()

    // Now let the first file complete; the loop then sees the abort flag
    // and breaks before starting the second file.
    await act(async () => {
      resolveFirst({
        page_title: 'one',
        blocks_created: 1,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })
    })

    // Only the first file ran.
    expect(mockImportMarkdown).toHaveBeenCalledTimes(1)
    // The cancellation toast reports how many imported before the abort.
    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith('Import cancelled — 1 file imported.')
      expect(screen.getByTestId('import-result-cancelled')).toHaveTextContent(
        'Import cancelled — 1 file imported.',
      )
    })
    // Cancellation keeps the action for the page that did finish importing.
    expect(screen.getByTestId('import-view-button')).toBeInTheDocument()
  })

  it('shows cancellation before all-failed while preserving failure details', async () => {
    const user = userEvent.setup()
    let rejectFirst: (reason?: unknown) => void = () => {}
    mockImportMarkdown
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirst = reject
          }),
      )
      .mockImplementationOnce(() => {
        throw new Error('second file should not start after cancel')
      })

    render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file1 = new File(['# A'], 'one.md', { type: 'text/markdown' })
    const file2 = new File(['# B'], 'two.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file1, file2] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await user.click(await screen.findByTestId('import-cancel-button'))
    await act(async () => {
      rejectFirst(new Error('boom'))
    })

    await waitFor(() => {
      expect(screen.getByTestId('import-result-cancelled')).toHaveTextContent(
        'Import cancelled — 0 files imported.',
      )
    })
    expect(screen.queryByTestId('import-result-error')).not.toBeInTheDocument()
    expect(screen.getByText('Failed to import one.md: boom')).toBeInTheDocument()
    expect(mockImportMarkdown).toHaveBeenCalledTimes(1)
  })

  // Axe audit including the new folder button, target label, and
  // Cancel control during an in-flight import.
  it('has no a11y violations with the new import controls (#1927)', async () => {
    let resolveImport: (v: unknown) => void = () => {}
    mockImportMarkdown.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveImport = r
        }),
    )

    const { container } = render(<DataTab />)

    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
    const file = new File(['# A'], 'one.md', { type: 'text/markdown' })
    Object.defineProperty(fileInput, 'files', { value: [file] })

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })

    // Cancel control is mounted while importing — audit this state.
    await screen.findByTestId('import-cancel-button')
    const results = await axe(container)
    expect(results).toHaveNoViolations()

    await act(async () => {
      resolveImport({
        page_title: 'one',
        blocks_created: 1,
        properties_set: 0,
        page_id: 'PAGE',
        collapsed: [],
        anchors: [],
        deferred: [],
        warnings: [],
      })
    })
  })

  // Vault attachment import (PR 2). The folder picker's FileList holds
  // markdown AND sibling assets; the FE pre-scans each markdown for refs and
  // ships only the matched files' bytes as `vaultFiles`.
  describe('vault attachment import (#1925)', () => {
    /** Make a `File` carrying a `webkitRelativePath` (the folder-pick shape). */
    const folderFile = (
      bytes: BlobPart[],
      name: string,
      relativePath: string,
      type = 'text/markdown',
    ): File => {
      const f = new File(bytes, name, { type })
      Object.defineProperty(f, 'webkitRelativePath', { value: relativePath })
      return f
    }

    const okResult = {
      page_title: 'note',
      blocks_created: 1,
      properties_set: 0,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: [],
    }

    it('ships a referenced sibling file as vaultFiles { path, bytes }', async () => {
      mockImportMarkdown.mockResolvedValueOnce(okResult)

      render(<DataTab />)
      const folderInput = screen.getByTestId('import-folder-input') as HTMLInputElement

      const md = folderFile(['![](assets/diagram.png)'], 'note.md', 'MyVault/note.md')
      const png = folderFile(
        [new Uint8Array([1, 2, 3, 4])],
        'diagram.png',
        'MyVault/assets/diagram.png',
        'image/png',
      )
      Object.defineProperty(folderInput, 'files', { value: [md, png] })

      await act(async () => {
        folderInput.dispatchEvent(new Event('change', { bubbles: true }))
      })

      await waitFor(() => expect(mockImportMarkdown).toHaveBeenCalled())
      const vaultFiles = mockImportMarkdown.mock.calls[0]?.[5] as Array<{
        path: string
        bytes: string
      }> | null
      expect(vaultFiles).toHaveLength(1)
      // Path is vault-root-relative (top folder stripped).
      expect(vaultFiles?.[0]?.path).toBe('assets/diagram.png')
      // Bytes are the read file contents, as base64.
      expect(vaultFiles?.[0]?.bytes).toBe('AQIDBA==')
    })

    it('omits a referenced-but-absent file from vaultFiles', async () => {
      mockImportMarkdown.mockResolvedValueOnce(okResult)

      render(<DataTab />)
      const folderInput = screen.getByTestId('import-folder-input') as HTMLInputElement

      // Markdown references a file that is NOT in the FileList.
      const md = folderFile(['![](assets/missing.png)'], 'note.md', 'MyVault/note.md')
      Object.defineProperty(folderInput, 'files', { value: [md] })

      await act(async () => {
        folderInput.dispatchEvent(new Event('change', { bubbles: true }))
      })

      await waitFor(() => expect(mockImportMarkdown).toHaveBeenCalled())
      // No refs resolved ⇒ null payload (backend warns about the missing file).
      expect(mockImportMarkdown.mock.calls[0]?.[5]).toBeNull()
    })

    // A folder pick's other files were dropped with no word.
    it('says how many files the pick skipped, and a Notion export its database tables', async () => {
      mockImportMarkdown.mockResolvedValue(okResult)

      render(<DataTab />)
      const folderInput = screen.getByTestId('import-folder-input') as HTMLInputElement
      const id = '0123456789abcdef0123456789abcdef'
      Object.defineProperty(folderInput, 'files', {
        value: [
          folderFile(['# Plan'], `Plan ${id}.md`, `Export/Plan ${id}.md`),
          folderFile(['a,b'], `Tasks ${id}.csv`, `Export/Tasks ${id}.csv`, 'text/csv'),
          folderFile(['x'], 'deck.pptx', 'Export/deck.pptx', ''),
          folderFile(['x'], 'song.mp3', 'Export/song.mp3', 'audio/mpeg'),
        ],
      })

      await act(async () => {
        folderInput.dispatchEvent(new Event('change', { bubbles: true }))
      })

      await waitFor(() => {
        expect(screen.getByTestId('import-warnings-heading')).toHaveTextContent('2 warnings')
      })
      expect(screen.getByText(t('data.importFolderSkipped', { count: 2 }))).toBeInTheDocument()
      expect(screen.getByText(t('data.importNotionDatabases', { count: 1 }))).toBeInTheDocument()
    })

    it('does not count as skipped a file an imported note embedded, and lists the skipped files first', async () => {
      mockImportMarkdown.mockResolvedValue({ ...okResult, warnings: ['a note warning'] })

      render(<DataTab />)
      const folderInput = screen.getByTestId('import-folder-input') as HTMLInputElement
      Object.defineProperty(folderInput, 'files', {
        value: [
          folderFile(['![[data.csv]]'], 'note.md', 'Vault/note.md'),
          folderFile(['a,b'], 'data.csv', 'Vault/data.csv', 'text/csv'),
          folderFile(['x'], 'deck.pptx', 'Vault/deck.pptx', ''),
        ],
      })

      await act(async () => {
        folderInput.dispatchEvent(new Event('change', { bubbles: true }))
      })

      await waitFor(() => {
        expect(screen.getByTestId('import-warnings-heading')).toHaveTextContent('2 warnings')
      })
      expect(mockImportMarkdown.mock.calls[0]?.[5]).toEqual([{ path: 'data.csv', bytes: 'YSxi' }])
      expect(screen.getAllByTestId('import-warning-item').map((item) => item.textContent)).toEqual([
        t('data.importFolderSkipped', { count: 1 }),
        'a note warning',
      ])
    })

    // #6277 decision 8 — an unzipped export carries what its files cannot.
    describe("an export's space file", () => {
      const space = {
        propertyDefinitions: [
          { key: 'effort', value_type: 'number', options: null },
          { key: 'context', value_type: 'text', options: null },
        ],
        titles: { 'a_b.md': 'a:b' },
      }
      const exportFiles = (): File[] => [
        folderFile(['- body'], 'a_b.md', 'Export/a_b.md'),
        folderFile(
          ['report'],
          'export-report.txt',
          'Export/.agaric/export-report.txt',
          'text/plain',
        ),
        folderFile(['- other'], 'Plain.md', 'Export/Plain.md'),
        folderFile([JSON.stringify(space)], 'space.json', 'Export/.agaric/space.json', ''),
      ]
      const stubDefs = (create: NonNullable<TypedInvokeHandlers['create_property_def']>) => {
        stubInvoke(vi.mocked(invoke), {
          batch_resolve: () => [],
          list_all_pages_in_space: () => [],
          list_all_tags_in_space: () => [],
          list_import_merges: () => [],
          list_property_defs: () => ({
            items: [
              {
                key: 'context',
                value_type: 'text',
                options: null,
                created_at: '2026-01-01T00:00:00.000Z',
                builtin: false,
              },
            ],
            next_cursor: null,
            has_more: false,
            total_count: null,
          }),
          create_property_def: create,
          get_last_snapshot_ms: () => null,
          get_mirror_status: () => ({
            supported: false,
            folder: null,
            paused: null,
            diverged: [],
            failed: [],
            last_pass_ms: null,
            read_back: true,
            pending: [],
            copy_files: false,
            ask_mass_change: true,
            held: [],
            unmirrored_spaces: [],
            adopted_space: null,
          }),
        })
      }

      it('creates the definitions the space lacks before the first note, titles as recorded, and imports no `.agaric/` note', async () => {
        const order: string[] = []
        stubDefs((args) => {
          order.push(`define ${String(args['key'])} as ${String(args['valueType'])}`)
          return {
            key: args['key'] as string,
            value_type: args['valueType'] as string,
            options: null,
            created_at: '2026-01-01T00:00:00.000Z',
            builtin: false,
            op_refs: [],
          }
        })
        mockImportMarkdown.mockImplementation((_content: string, path: string) => {
          order.push(`import ${path}`)
          return Promise.resolve(okResult)
        })

        render(<DataTab />)
        const folderInput = screen.getByTestId('import-folder-input') as HTMLInputElement
        Object.defineProperty(folderInput, 'files', { value: exportFiles() })
        await act(async () => {
          folderInput.dispatchEvent(new Event('change', { bubbles: true }))
        })

        await waitFor(() => expect(screen.getByTestId('import-result')).toBeInTheDocument())
        expect(order).toEqual(['define effort as number', 'import a:b.md', 'import Plain.md'])
        expect(screen.queryByTestId('import-warnings-heading')).toBeNull()
      })

      it('says which definition it could not restore, logs it, and still imports the notes', async () => {
        stubDefs(() => Promise.reject(new Error('unknown value_type')))
        mockImportMarkdown.mockResolvedValue(okResult)

        render(<DataTab />)
        const folderInput = screen.getByTestId('import-folder-input') as HTMLInputElement
        Object.defineProperty(folderInput, 'files', { value: exportFiles() })
        await act(async () => {
          folderInput.dispatchEvent(new Event('change', { bubbles: true }))
        })

        await waitFor(() => expect(mockImportMarkdown).toHaveBeenCalledTimes(2))
        expect(
          await screen.findByText(
            t('data.importPropertyDefFailed', { key: 'effort', reason: 'unknown value_type' }),
          ),
        ).toBeInTheDocument()
        expect(mockLoggerWarn).toHaveBeenCalledWith(
          'vault-import',
          'property definition restore failed',
          { key: 'effort' },
          new Error('unknown value_type'),
        )
      })
    })

    it('sends LogseqOrg for a Logseq graph and an Org file, Markdown otherwise (#6277 E1)', async () => {
      mockImportMarkdown.mockResolvedValue(okResult)

      render(<DataTab />)
      const folderInput = screen.getByTestId('import-folder-input') as HTMLInputElement
      const graph = [
        folderFile(['{}'], 'config.edn', 'Graph/logseq/config.edn', 'text/plain'),
        folderFile(['- a'], 'a.md', 'Graph/pages/a.md'),
      ]
      Object.defineProperty(folderInput, 'files', { value: graph })
      await act(async () => {
        folderInput.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await waitFor(() => expect(mockImportMarkdown).toHaveBeenCalledTimes(1))

      const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
      const files = [
        new File(['* Task'], 'tasks.org', { type: 'text/plain' }),
        new File(['- b'], 'plain.md', { type: 'text/markdown' }),
      ]
      Object.defineProperty(fileInput, 'files', { value: files })
      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await waitFor(() => expect(mockImportMarkdown).toHaveBeenCalledTimes(3))

      expect(mockImportMarkdown.mock.calls.map((call) => [call[1], call[3]])).toEqual([
        ['a.md', 'LogseqOrg'],
        ['tasks.md', 'LogseqOrg'],
        ['plain.md', 'Markdown'],
      ])
    })

    it('lets the files picker choose every note format a folder imports', () => {
      render(<DataTab />)
      expect(screen.getByTestId('import-file-input')).toHaveAttribute(
        'accept',
        '.md,.markdown,.mdx,.txt,.org',
      )
    })

    it('passes null vaultFiles for a single-file (non-folder) import', async () => {
      mockImportMarkdown.mockResolvedValueOnce(okResult)

      render(<DataTab />)
      const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement
      // A plain `.md` pick: webkitRelativePath is empty ⇒ no sibling assets.
      const file = new File(['![](assets/diagram.png)'], 'note.md', { type: 'text/markdown' })
      Object.defineProperty(fileInput, 'files', { value: [file] })

      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      })

      await waitFor(() => expect(mockImportMarkdown).toHaveBeenCalled())
      expect(mockImportMarkdown.mock.calls[0]?.[5]).toBeNull()
    })
  })

  // Evernote `.enex` import. Each note in the picked file is parsed in
  // the browser and handed to the shared `importMarkdown` IPC as one page.
  describe('Evernote .enex import (#1282)', () => {
    const okResult = (title = 'note') => ({
      page_title: title,
      blocks_created: 2,
      properties_set: 0,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: [],
    })

    /** A minimal two-note ENEX document. */
    const twoNoteEnex = () => {
      const content = (enml: string) => `<![CDATA[<en-note>${enml}</en-note>]]>`
      return (
        `<?xml version="1.0" encoding="UTF-8"?><en-export>` +
        `<note><title>Alpha</title><content>${content('<h1>A</h1><p>body</p>')}</content>` +
        `<created>20210102T030405Z</created><tag>Multi Word</tag></note>` +
        `<note><title>Beta</title><content>${content('<p>b</p>')}</content></note>` +
        `</en-export>`
      )
    }

    it('renders the enex input and button', () => {
      render(<DataTab />)
      expect(screen.getByTestId('import-enex-input')).toBeInTheDocument()
      const btn = screen.getByTestId('import-enex-button')
      expect(btn).toBeInTheDocument()
      expect(btn).toHaveTextContent('Import Evernote (.enex)')
      // The input only accepts `.enex`.
      expect(screen.getByTestId('import-enex-input')).toHaveAttribute('accept', '.enex')
    })

    it('clicking the enex button opens the enex input', async () => {
      const user = userEvent.setup()
      render(<DataTab />)
      const input = screen.getByTestId('import-enex-input') as HTMLInputElement
      const clickSpy = vi.spyOn(input, 'click')
      await user.click(screen.getByTestId('import-enex-button'))
      expect(clickSpy).toHaveBeenCalled()
    })

    it('calls importMarkdown once per note with the converted markdown', async () => {
      mockImportMarkdown.mockResolvedValue(okResult())

      render(<DataTab />)
      const input = screen.getByTestId('import-enex-input') as HTMLInputElement
      const file = new File([twoNoteEnex()], 'export.enex', { type: 'application/xml' })
      Object.defineProperty(input, 'files', { value: [file] })

      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })

      // Two notes → two importMarkdown calls (one page each).
      await waitFor(() => expect(mockImportMarkdown).toHaveBeenCalledTimes(2))

      // First call: filename derived from the note title, converted markdown,
      // active space, a progress callback, and no vault files (undefined).
      const [content0, filename0, spaceId0, , onProgress0, vaultFiles0] = mockImportMarkdown.mock
        .calls[0] as [string, string, string, string, unknown, unknown]
      expect(filename0).toBe('export/Alpha.md')
      expect(spaceId0).toBe(DEFAULT_TEST_SPACE.id)
      expect(typeof onProgress0).toBe('function')
      // A note with no `<en-media>` attachments ships null vaultFiles
      // (consistent with the single-file `.md` path).
      expect(vaultFiles0).toBeNull()
      // Frontmatter + tag item + converted body all present.
      expect(content0).toContain('source: evernote')
      expect(content0).toContain('  - "Multi Word"')
      expect(content0).toContain('# A')

      expect(mockImportMarkdown.mock.calls[1]?.[1]).toBe('export/Beta.md')
    })

    it('aggregates block counts across notes and shows a success result', async () => {
      mockImportMarkdown
        .mockResolvedValueOnce({ ...okResult('Alpha'), blocks_created: 3 })
        .mockResolvedValueOnce({ ...okResult('Beta'), blocks_created: 4 })

      render(<DataTab />)
      const input = screen.getByTestId('import-enex-input') as HTMLInputElement
      const file = new File([twoNoteEnex()], 'export.enex', { type: 'application/xml' })
      Object.defineProperty(input, 'files', { value: [file] })

      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })

      // 3 + 4 = 7 blocks aggregated across the two notes. The aggregate
      // toast now labels the units "notes" (one page per note), not "files".
      await waitFor(() => {
        expect(toast.success).toHaveBeenCalledWith(
          'Imported 7 blocks from 2 notes',
          expect.anything(),
        )
      })
    })

    it('surfaces an error notify when a file fails to parse', async () => {
      render(<DataTab />)
      const input = screen.getByTestId('import-enex-input') as HTMLInputElement
      // Malformed XML → parseEnex throws.
      const bad = new File(['<en-export><note><title>oops</note>'], 'broken.enex', {
        type: 'application/xml',
      })
      Object.defineProperty(input, 'files', { value: [bad] })

      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(
          'Could not read broken.enex: not a valid Evernote export.',
        )
      })
      // No note ever reached the IPC.
      expect(mockImportMarkdown).not.toHaveBeenCalled()
      // The parse failure is logged at ERROR with a filename-distinct message.
      expect(mockLoggerError).toHaveBeenCalled()
    })

    // When the ONLY picked file fails to parse, the per-file
    // parse toast is the ONLY error toast: the summary fallback must NOT also
    // fire (previously it double-toasted), matching the `.md` path.
    it('fires a single error toast (no double) when the only file fails to parse (#2513)', async () => {
      render(<DataTab />)
      const input = screen.getByTestId('import-enex-input') as HTMLInputElement
      const bad = new File(['<en-export><note><title>oops</note>'], 'broken.enex', {
        type: 'application/xml',
      })
      Object.defineProperty(input, 'files', { value: [bad] })

      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(
          'Could not read broken.enex: not a valid Evernote export.',
        )
      })
      // The generic summary ("All 1 file failed to import.") must NOT fire on
      // top of the per-file toast, and exactly one error toast is shown.
      expect(toast.error).not.toHaveBeenCalledWith('All 1 file failed to import.')
      expect(toast.error).toHaveBeenCalledTimes(1)
    })

    // A note with an embedded `<resource>` referenced by
    // `<en-media>` ships the decoded bytes as `vaultFiles`, reusing the same
    // vault-attachment plumbing the folder import uses, and the note's markdown
    // carries the rewritten `![](path)` ref the backend matches to those bytes.
    it('ships decoded en-media attachment bytes as vaultFiles (#2513)', async () => {
      mockImportMarkdown.mockResolvedValue(okResult())

      // "hello" (base64 aGVsbG8=) has MD5 5d41402abc4b2a76b9719d911017c592,
      // which is the en-media hash referencing the resource.
      const md5 = '5d41402abc4b2a76b9719d911017c592'
      const cdata = (enml: string) => `<![CDATA[<en-note>${enml}</en-note>]]>`
      const enexXml =
        `<?xml version="1.0" encoding="UTF-8"?><en-export><note><title>Img</title>` +
        `<content>${cdata(`<div><en-media hash="${md5}" type="image/png"/></div>`)}</content>` +
        `<resource><data encoding="base64">aGVsbG8=</data><mime>image/png</mime>` +
        `<resource-attributes><file-name>pic.png</file-name></resource-attributes>` +
        `</resource></note></en-export>`

      render(<DataTab />)
      const input = screen.getByTestId('import-enex-input') as HTMLInputElement
      const file = new File([enexXml], 'withmedia.enex', { type: 'application/xml' })
      Object.defineProperty(input, 'files', { value: [file] })

      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })

      await waitFor(() => expect(mockImportMarkdown).toHaveBeenCalled())
      const [content0, , , , , vaultFiles0] = mockImportMarkdown.mock.calls[0] as [
        string,
        string,
        string,
        string,
        unknown,
        Array<{ path: string; bytes: string }> | null,
      ]
      // The markdown embeds the rewritten attachment ref.
      expect(content0).toContain('![](pic.png)')
      // The decoded resource bytes ("hello") ship as a VaultFile at that path.
      expect(vaultFiles0).toHaveLength(1)
      expect(vaultFiles0?.[0]?.path).toBe('pic.png')
      expect(vaultFiles0?.[0]?.bytes).toBe('aGVsbG8=')
    })

    it('#6032 — warns once for every Evernote note link across the files that names no note of its file', async () => {
      mockImportMarkdown.mockResolvedValue(okResult())
      const link = (text: string) => `<a href="evernote:///view/1/s1/g/g/">${text}</a>`
      const enexOf = (title: string, enml: string) =>
        `<?xml version="1.0" encoding="UTF-8"?><en-export>` +
        `<note><title>${title}</title><content><![CDATA[<en-note>${enml}</en-note>]]></content></note>` +
        `</en-export>`

      render(<DataTab />)
      const input = screen.getByTestId('import-enex-input') as HTMLInputElement
      const files = [
        new File([enexOf('Plan', `<p>${link('Plan')} ${link('Gone')}</p>`)], 'Work.enex'),
        new File([enexOf('Home', `<p>${link('Plan')}</p>`)], 'Home.enex'),
      ]
      Object.defineProperty(input, 'files', { value: files })

      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })

      await waitFor(() => {
        expect(screen.getByTestId('import-warnings-heading')).toHaveTextContent('1 warning')
      })
      expect(screen.getAllByTestId('import-warning-item').map((item) => item.textContent)).toEqual([
        t('data.importEnexNoteLinks', { count: 2 }),
      ])
      expect(mockImportMarkdown.mock.calls[0]?.[0]).toContain('[[Work/Plan|Plan]]')
    })

    it('names what failed, and refuses a second import meanwhile', async () => {
      await importsInPart({
        testId: 'import-enex-input',
        files: [
          new File([twoNoteEnex()], 'export.enex'),
          new File(['<en-export><note><title>oops</note>'], 'broken.enex'),
        ],
        logged: {
          parse: 'enex parse failed: broken.enex',
          note: 'enex note failed: export/Beta.md',
        },
        failed: [
          expect.stringMatching(/^Failed to import broken\.enex: ./),
          'Failed to import export/Beta.md: bad note',
        ] as string[],
      })
      expect(screen.queryByTestId('import-warning-item')).toBeNull()
    })

    it('has no a11y violations with the enex control present', async () => {
      const { container } = render(<DataTab />)
      await waitFor(async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      })
    })
  })

  // Joplin `.jex` import. The picked tar archive is unpacked in
  // the browser and each note handed to the shared `importMarkdown` IPC as one
  // page, reusing the `.enex` attachment (`vaultFiles`) plumbing.
  describe('Joplin .jex import (#2513)', () => {
    const okResult = (title = 'note') => ({
      page_title: title,
      blocks_created: 2,
      properties_set: 0,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: [],
    })

    const textEnc = new TextEncoder()

    /** Encode a NUL-terminated octal tar header field of `len` bytes. */
    const octalField = (n: number, len: number): string =>
      `${n.toString(8).padStart(len - 1, '0')}\0`

    /** Build a minimal USTAR archive from `{ name, data }` members. */
    const buildTar = (members: { name: string; data: Uint8Array }[]): Uint8Array => {
      const blocks: Uint8Array[] = []
      for (const { name, data } of members) {
        const header = new Uint8Array(512)
        header.set(textEnc.encode(name).subarray(0, 100), 0)
        header.set(textEnc.encode(octalField(data.length, 12)), 124)
        header[156] = 0x30
        header.set(textEnc.encode('ustar\0'), 257)
        for (let i = 148; i < 156; i++) header[i] = 0x20
        let sum = 0
        for (let i = 0; i < 512; i++) sum += header[i] ?? 0
        header.set(textEnc.encode(`${sum.toString(8).padStart(6, '0')}\0 `), 148)
        blocks.push(header)
        const padded = new Uint8Array(Math.ceil(data.length / 512) * 512)
        padded.set(data)
        blocks.push(padded)
      }
      blocks.push(new Uint8Array(512), new Uint8Array(512))
      const total = blocks.reduce((n, b) => n + b.length, 0)
      const out = new Uint8Array(total)
      let off = 0
      for (const b of blocks) {
        out.set(b, off)
        off += b.length
      }
      return out
    }

    const joplinItem = (content: string, props: Record<string, string>): string => {
      const meta = Object.entries(props)
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n')
      return `${content}\n\n${meta}\n`
    }

    const NOTE_ID = 'b'.repeat(32)
    const RES_ID = 'd'.repeat(32)

    /** A one-note archive whose note embeds a resource by `:/id`. */
    const noteWithResourceJex = (): Uint8Array => {
      const note = joplinItem(`Picture Note\n\nSee ![pic](:/${RES_ID}).`, {
        id: NOTE_ID,
        parent_id: '',
        type_: '1',
      })
      const resMeta = joplinItem('pic.png', {
        id: RES_ID,
        mime: 'image/png',
        file_extension: 'png',
        type_: '4',
      })
      return buildTar([
        { name: `${NOTE_ID}.md`, data: textEnc.encode(note) },
        { name: `${RES_ID}.md`, data: textEnc.encode(resMeta) },
        { name: `resources/${RES_ID}.png`, data: new Uint8Array([104, 101, 108, 108, 111]) },
      ])
    }

    /** Dispatch a change on the jex input for `bytes` under `filename`. */
    const importJex = async (bytes: Uint8Array, filename: string) => {
      const input = screen.getByTestId('import-jex-input') as HTMLInputElement
      const file = new File([bytes as BlobPart], filename, { type: 'application/octet-stream' })
      Object.defineProperty(input, 'files', { value: [file] })
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })
    }

    it('renders the jex input and button', () => {
      render(<DataTab />)
      const btn = screen.getByTestId('import-jex-button')
      expect(btn).toHaveTextContent('Import Joplin (.jex)')
      expect(screen.getByTestId('import-jex-input')).toHaveAttribute('accept', '.jex')
    })

    it('imports each note as a page and ships resource bytes as vaultFiles', async () => {
      mockImportMarkdown.mockResolvedValue(okResult('Picture Note'))

      render(<DataTab />)
      await importJex(noteWithResourceJex(), 'notes.jex')

      await waitFor(() => expect(mockImportMarkdown).toHaveBeenCalledTimes(1))
      const [content0, filename0, spaceId0, , onProgress0, vaultFiles0] = mockImportMarkdown.mock
        .calls[0] as [
        string,
        string,
        string,
        string,
        unknown,
        Array<{ path: string; bytes: string }>,
      ]
      expect(filename0).toBe('Picture Note.md')
      expect(spaceId0).toBe(DEFAULT_TEST_SPACE.id)
      expect(typeof onProgress0).toBe('function')
      // Joplin body is already markdown; the resource embed is rewritten and the
      // frontmatter stamps the joplin source.
      expect(content0).toContain('source: joplin')
      expect(content0).toContain('![pic](pic.png)')
      // The decoded resource bytes ("hello") ship via the vault-attachment path.
      expect(vaultFiles0).toHaveLength(1)
      expect(vaultFiles0[0]?.path).toBe('pic.png')
      expect(vaultFiles0[0]?.bytes).toBe('aGVsbG8=')
    })

    it('labels the aggregate success toast "notes"', async () => {
      mockImportMarkdown.mockResolvedValue({ ...okResult(), blocks_created: 5 })
      render(<DataTab />)
      await importJex(noteWithResourceJex(), 'notes.jex')
      await waitFor(() => {
        expect(toast.success).toHaveBeenCalledWith(
          'Imported 5 blocks from 1 note',
          expect.anything(),
        )
      })
    })

    it('ships the bytes of a linked, not embedded, file and warns of nothing', async () => {
      mockImportMarkdown.mockResolvedValue(okResult('File Note'))
      const pdfId = 'e'.repeat(32)
      const note = joplinItem(`File Note\n\nSee [report.pdf](:/${pdfId}).`, {
        id: NOTE_ID,
        parent_id: '',
        type_: '1',
      })
      const pdfMeta = joplinItem('report.pdf', {
        id: pdfId,
        mime: 'application/pdf',
        file_extension: 'pdf',
        type_: '4',
      })
      const jex = buildTar([
        { name: `${NOTE_ID}.md`, data: textEnc.encode(note) },
        { name: `${pdfId}.md`, data: textEnc.encode(pdfMeta) },
        { name: `resources/${pdfId}.pdf`, data: new Uint8Array([37, 80, 68, 70]) },
      ])

      render(<DataTab />)
      await importJex(jex, 'files.jex')

      await waitFor(() => expect(mockImportMarkdown).toHaveBeenCalledTimes(1))
      const [content0, , , , , vaultFiles0] = mockImportMarkdown.mock.calls[0] as [
        string,
        string,
        string,
        string,
        unknown,
        Array<{ path: string; bytes: string }>,
      ]
      expect(content0).toContain('See [report.pdf](report.pdf).')
      expect(vaultFiles0).toEqual([{ path: 'report.pdf', bytes: 'JVBERg==' }])
      expect(screen.queryByTestId('import-warnings-heading')).not.toBeInTheDocument()
    })

    it('names what failed and what it skipped, and refuses a second import meanwhile', async () => {
      const item = (id: string, title: string, props: Record<string, string> = {}) => ({
        name: `${id}.md`,
        data: textEnc.encode(
          joplinItem(`${title}\n\nbody`, { id, parent_id: '', type_: '1', ...props }),
        ),
      })
      const notes = buildTar([
        item('1'.repeat(32), 'Alpha'),
        item('2'.repeat(32), 'Beta'),
        item('3'.repeat(32), 'Secret', { encryption_applied: '1' }),
      ])
      const empty = buildTar([{ name: 'readme.txt', data: textEnc.encode('hi') }])
      await importsInPart({
        testId: 'import-jex-input',
        files: [new File([notes as BlobPart], 'n.jex'), new File([empty as BlobPart], 'empty.jex')],
        logged: { parse: 'jex parse failed: empty.jex', note: 'jex note import failed: Beta.md' },
        failed: [
          'Failed to import empty.jex: no importable notes found in archive',
          'Failed to import Beta.md: bad note',
        ],
      })
      expect(screen.getByTestId('import-warning-item')).toHaveTextContent(
        t('data.importJexSkipped', { count: 1 }),
      )
    })

    it('fires a single error toast (no double) when the archive has no notes', async () => {
      render(<DataTab />)
      // A tar with no `.md` items yields zero notes → one parse-failure toast.
      const empty = buildTar([{ name: 'readme.txt', data: textEnc.encode('hi') }])
      await importJex(empty, 'empty.jex')

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(
          'Could not read empty.jex: not a valid Joplin export.',
        )
      })
      // The generic summary must NOT also fire, and exactly one error toast shows.
      expect(toast.error).not.toHaveBeenCalledWith('All 1 file failed to import.')
      expect(toast.error).toHaveBeenCalledTimes(1)
      expect(mockImportMarkdown).not.toHaveBeenCalled()
    })
  })

  // Bibliography import (.bib BibTeX / .json CSL-JSON). A single
  // file maps to a single `import_bibliography` IPC; format is inferred from
  // the picked file's extension.
  describe('bibliography import (#1454)', () => {
    const okResult = {
      pages_created: 3,
      entries_skipped: 1,
      properties_set: 12,
      page_id: 'PAGE',
      collapsed: [],
      anchors: [],
      deferred: [],
      warnings: [],
    }

    /** Dispatch a change event on the bib input carrying `file`. */
    const pickBibFile = async (file: File): Promise<void> => {
      const input = screen.getByTestId('import-bib-input') as HTMLInputElement
      Object.defineProperty(input, 'files', { value: [file] })
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })
    }

    it('renders the bibliography input and button', () => {
      render(<DataTab />)

      const input = screen.getByTestId('import-bib-input')
      expect(input).toBeInTheDocument()
      // The picker filters to exactly the two supported extensions.
      expect(input).toHaveAttribute('accept', '.bib,.json')

      const btn = screen.getByTestId('import-bib-button')
      expect(btn).toBeInTheDocument()
      expect(btn).toHaveTextContent('Import bibliography (.bib/.json)')
    })

    it('clicking the bibliography button opens the file input', async () => {
      const user = userEvent.setup()
      render(<DataTab />)

      const input = screen.getByTestId('import-bib-input') as HTMLInputElement
      const clickSpy = vi.spyOn(input, 'click')
      await user.click(screen.getByTestId('import-bib-button'))
      expect(clickSpy).toHaveBeenCalled()
    })

    it('is disabled until a space is ready, with the shared not-ready hint', () => {
      useSpaceStore.setState({
        currentSpaceId: null,
        availableSpaces: [],
        isReady: false,
      })

      render(<DataTab />)

      const btn = screen.getByTestId('import-bib-button')
      expect(btn).toBeDisabled()
      // Same aria-describedby wiring as the markdown import button — the
      // visible hint explains WHY the control is unactionable.
      const hint = screen.getByTestId('import-space-not-ready-hint')
      expect(btn).toHaveAttribute('aria-describedby', hint.id)
    })

    it('imports a .bib file as bibtex and shows the created/skipped toast', async () => {
      mockImportBibliography.mockResolvedValueOnce(okResult)

      render(<DataTab />)
      await pickBibFile(
        new File(['@article{knuth1984, title={Literate Programming}}'], 'refs.bib', {
          type: 'text/plain',
        }),
      )

      await waitFor(() => {
        // Extension → format inference: `.bib` → 'bibtex'; content and the
        // active space's ULID flow through unchanged.
        expect(mockImportBibliography).toHaveBeenCalledWith(
          '@article{knuth1984, title={Literate Programming}}',
          'bibtex',
          DEFAULT_TEST_SPACE.id,
        )
      })
      await waitFor(() => {
        expect(toast.success).toHaveBeenCalledWith('Imported 3 reference pages (1 skipped)')
      })
      // The result panel mirrors the toast summary.
      expect(screen.getByTestId('bib-import-summary')).toHaveTextContent(
        'Imported 3 reference pages (1 skipped)',
      )
    })

    it('imports a .json file as csl-json', async () => {
      mockImportBibliography.mockResolvedValueOnce({ ...okResult, pages_created: 1 })

      render(<DataTab />)
      const csl = '[{"id":"a","type":"book","title":"A"}]'
      await pickBibFile(new File([csl], 'library.json', { type: 'application/json' }))

      await waitFor(() => {
        expect(mockImportBibliography).toHaveBeenCalledWith(csl, 'csl-json', DEFAULT_TEST_SPACE.id)
      })
    })

    it('rejects an unsupported extension without firing the IPC', async () => {
      render(<DataTab />)
      // The `accept` filter should prevent this from the picker, but
      // drag-drop / OS quirks can still hand over an arbitrary file.
      await pickBibFile(new File(['@misc{x}'], 'refs.txt', { type: 'text/plain' }))

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(
          'Cannot import refs.txt: only .bib and .json bibliography files are supported.',
        )
      })
      expect(mockImportBibliography).not.toHaveBeenCalled()
    })

    it('rejects an empty file without firing the IPC', async () => {
      render(<DataTab />)
      await pickBibFile(new File(['   \n'], 'empty.bib', { type: 'text/plain' }))

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith('Cannot import empty.bib: the file is empty.')
      })
      expect(mockImportBibliography).not.toHaveBeenCalled()
    })

    it('renders backend warnings in the warnings panel', async () => {
      mockImportBibliography.mockResolvedValueOnce({
        ...okResult,
        warnings: ['duplicate key smith2020 skipped', 'entry doe2021 has no title'],
      })

      render(<DataTab />)
      await pickBibFile(new File(['@misc{x}'], 'refs.bib', { type: 'text/plain' }))

      await waitFor(() => {
        expect(screen.getByTestId('bib-import-warnings-heading')).toHaveTextContent('2 warnings')
      })
      // The actual warning strings render (a <details> keeps its contents in
      // the DOM even while collapsed).
      expect(screen.getByText('duplicate key smith2020 skipped')).toBeInTheDocument()
      expect(screen.getByText('entry doe2021 has no title')).toBeInTheDocument()
      expect(screen.getAllByTestId('bib-import-warning-item')).toHaveLength(2)
    })

    it('surfaces the AppError message on failure (#1935 pattern)', async () => {
      // IPC AppError wire shape: { kind, message } — Validation failures
      // carry real text the user should see.
      mockImportBibliography.mockRejectedValueOnce({
        kind: 'validation',
        message: 'unbalanced braces at line 3',
      })

      render(<DataTab />)
      await pickBibFile(new File(['@misc{x'], 'bad.bib', { type: 'text/plain' }))

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(
          'Failed to import bad.bib: unbalanced braces at line 3',
        )
      })
      // No success toast and no result panel on the failure path.
      expect(toast.success).not.toHaveBeenCalled()
      expect(screen.queryByTestId('bib-import-result')).not.toBeInTheDocument()
    })

    it('has no a11y violations with a populated bibliography result panel', async () => {
      mockImportBibliography.mockResolvedValueOnce({
        ...okResult,
        warnings: ['duplicate key smith2020 skipped'],
      })

      const { container } = render(<DataTab />)
      await pickBibFile(new File(['@misc{x}'], 'refs.bib', { type: 'text/plain' }))

      await waitFor(() => {
        expect(screen.getByTestId('bib-import-result')).toBeInTheDocument()
      })
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })
})
