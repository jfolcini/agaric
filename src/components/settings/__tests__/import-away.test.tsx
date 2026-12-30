/**
 * An import outlives Settings › Data: the card that started it can be left and
 * opened again while it runs. Each test unmounts the card, as leaving the view
 * does, and holds the backend's answer to a file so the run is mid-way.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { stubInvoke } from '@/__tests__/helpers/invoke'
import { ImportQuestions } from '@/components/settings/ImportQuestions'
import { ImportSection } from '@/components/settings/ImportSection'
import { MirrorSection } from '@/components/settings/MirrorSection'
import { __resetImportRunnerForTests, ask } from '@/components/settings/useImportRunner'
import type { FolderFile, MirrorStatus } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

const notified = vi.hoisted(() =>
  Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), retry: vi.fn(), dismiss: vi.fn() }),
)
vi.mock('@/lib/notify', () => ({ notify: notified }))

const mockImportMarkdown = vi.fn()
vi.mock('@/lib/ipc-helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc-helpers')>()
  return { ...actual, importMarkdown: (...args: unknown[]) => mockImportMarkdown(...args) }
})

const navigated = vi.fn()
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

/** Lets the file being imported finish, or fail. */
let release: () => void
let fail: () => void
/** The existing pages an import would update. */
let merges: { page_id: string; title: string }[]
let adopted: string | null
/** Whether the mirror's preview of the folder fails. */
let previewFails: boolean
/** Holds that preview back while set. */
let previewHeld: Promise<void> | undefined
/** The notes in the folder to open. */
let listed: FolderFile[]
let spaceCreated: string | Promise<string>
let folderSet: Promise<MirrorStatus>

const mirrorStatus = (): MirrorStatus => ({
  supported: true,
  folder: adopted,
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
})

beforeEach(() => {
  useTabsStore.setState({
    navigateToPage: (id: string) => navigated(useSpaceStore.getState().currentSpaceId, id),
  })
  __resetImportRunnerForTests()
  vi.clearAllMocks()
  merges = []
  adopted = null
  previewFails = false
  previewHeld = undefined
  listed = [
    { path: 'Inbox.md', size_bytes: 3 },
    { path: 'Plan.md', size_bytes: 3 },
    { path: 'Todo.org', size_bytes: 3 },
  ]
  spaceCreated = 'NEW'
  const spaces = [
    { id: 'SPACE', name: 'Personal', accent_color: null },
    { id: 'WORK', name: 'Work', accent_color: null },
  ]
  useSpaceStore.setState({ currentSpaceId: 'SPACE', availableSpaces: spaces, isReady: true })
  useNavigationStore.setState({ currentView: 'pages', pendingSettingsTab: null })
  stubInvoke(vi.mocked(invoke), {
    list_import_merges: () => merges,
    list_all_tags_in_space: () => [],
    list_all_pages_in_space: () => [],
    batch_resolve: () => [],
    list_spaces: () => spaces,
    resolve_page_title: (args) => {
      const title = args['title'] as string
      return { page_id: `ID_${title}`, title }
    },
    get_mirror_status: () => mirrorStatus(),
    pick_mirror_folder: () => '/home/me/Vault',
    list_adoption_folder: () => listed,
    read_adoption_file: () => btoa('- x'),
    create_space: () => spaceCreated,
    set_mirror_folder: () => folderSet,
    preview_mirror_adoption: async () => {
      await previewHeld
      if (previewFails) return Promise.reject({ kind: 'validation', message: 'folder gone' })
      return { changes: [], left_alone: [] }
    },
    adopt_mirror_folder: (args) => {
      adopted = args['folder'] as string
      return mirrorStatus()
    },
  })
  mockImportMarkdown.mockReset()
  mockImportMarkdown.mockImplementation(async (_content: string, path: string) => {
    await new Promise<void>((resolve, reject) => {
      release = resolve
      fail = () => reject({ kind: 'validation', message: 'bad file' })
    })
    return {
      page_title: path,
      page_id: path,
      blocks_created: 1,
      properties_set: 0,
      collapsed: [],
      warnings: [],
      anchors: [],
      deferred: [],
      merged: null,
    }
  })
})

/** Pick a file per name in the import card. */
async function pick(...names: string[]): Promise<HTMLInputElement> {
  const input = screen.getByTestId('import-file-input') as HTMLInputElement
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: names.map((name) => new File(['- x'], name)),
  })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  return input
}

const importsStarted = (count: number) =>
  waitFor(() => expect(mockImportMarkdown).toHaveBeenCalledTimes(count))

/** Start importing a file per name, then leave with the first one under way. */
async function startAndLeave(...names: string[]): Promise<void> {
  render(<ImportSection />)
  await pick(...names)
  await importsStarted(1)
  cleanup()
}

/** Open the folder in the mirror's card, then leave with its first note under way. */
async function adoptAndLeave(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  render(<MirrorSection />)
  await user.click(await screen.findByRole('button', { name: t('data.mirrorAdoptButton') }))
  await importsStarted(1)
  cleanup()
}

/** End the held imports, `count` in all, one after the other. */
async function releaseAll(count: number): Promise<void> {
  for (let i = 1; i <= count; i++) {
    await importsStarted(i)
    act(() => release())
  }
}

const actionOf = (toast: { mock: { calls: unknown[][] } }) =>
  (toast.mock.calls[0]?.[1] as { action: { label: string; onClick: () => void } } | undefined)
    ?.action

describe('leaving Settings › Data while an import runs', () => {
  it('shows the current progress on coming back, and the result once it ends', async () => {
    await startAndLeave('a.md', 'b.md')
    act(() => release())
    await waitFor(() => expect(mockImportMarkdown).toHaveBeenCalledTimes(2))

    render(<ImportSection />)
    expect(screen.getByTestId('import-progress')).toHaveTextContent(
      t('data.importingProgress', { index: 2, total: 2, name: 'b.md' }),
    )
    expect(screen.getByTestId('import-folder-button')).toBeDisabled()

    act(() => release())
    expect(await screen.findByTestId('import-result')).toHaveTextContent(
      t('data.importResultPages', { count: 2 }),
    )
    expect(screen.getByTestId('import-folder-button')).toBeEnabled()
  })

  it('Cancel still stops the run after coming back', async () => {
    const user = userEvent.setup()
    await startAndLeave('a.md', 'b.md')

    render(<ImportSection />)
    await user.click(screen.getByTestId('import-cancel-button'))
    act(() => release())

    expect(await screen.findByTestId('import-result-cancelled')).toHaveTextContent(
      t('data.importCancelled', { count: 1 }),
    )
    expect(mockImportMarkdown).toHaveBeenCalledTimes(1)
  })

  it('shows the result of a run that ended while away', async () => {
    await startAndLeave('a.md')
    act(() => release())
    await waitFor(() => expect(notified.success).toHaveBeenCalledOnce())

    render(<ImportSection />)
    expect(screen.getByTestId('import-result')).toHaveTextContent('a.md')
  })

  it('says how a run that ended while away went', async () => {
    await startAndLeave('a.md')
    act(() => release())
    await waitFor(() =>
      expect(notified.success).toHaveBeenCalledExactlyOnceWith(
        t('data.importedMessage', { blocks: t('data.importedBlocks', { count: 1 }), count: 1 }),
        expect.anything(),
      ),
    )
    expect(notified.error).not.toHaveBeenCalled()
  })

  it('says so when a run that ended while away failed', async () => {
    await startAndLeave('a.md')
    act(() => fail())
    await waitFor(() =>
      expect(notified.error).toHaveBeenCalledExactlyOnceWith(
        t('data.importAllFailed', { count: 1 }),
      ),
    )
  })

  it('opens the card for a retry the user takes elsewhere, and its picker there', async () => {
    await startAndLeave('a.md', 'b.md')
    act(() => fail())
    await importsStarted(2)
    act(() => release())
    await waitFor(() => expect(notified.retry).toHaveBeenCalledOnce())
    const [message, retry] = notified.retry.mock.calls[0] as [string, () => void]
    expect(message).toBe(t('data.importFailuresHeading', { count: 1 }))

    act(() => retry())
    expect(useNavigationStore.getState()).toMatchObject({
      currentView: 'settings',
      pendingSettingsTab: 'data',
    })

    render(<ImportSection />)
    const opened = vi.spyOn(screen.getByTestId('import-file-input'), 'click')
    retry()
    expect(opened).toHaveBeenCalledOnce()
  })

  it('refuses a second import while one runs, and takes the same files after it', async () => {
    await startAndLeave('a.md')
    render(<ImportSection />)
    const input = await pick('b.md')
    expect(notified.error).toHaveBeenCalledExactlyOnceWith(t('data.importAlreadyRunning'))
    expect(mockImportMarkdown).toHaveBeenCalledOnce()
    expect(input.value).toBe('')
    expect(screen.getByTestId('import-progress')).toHaveTextContent('a.md')

    act(() => release())
    await screen.findByTestId('import-result')
    await pick('b.md')
    await importsStarted(2)
  })

  it('goes on into its own space when the user changes space, and View opens it there', async () => {
    await startAndLeave('a.md', 'b.md')
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'WORK' })
    })
    act(() => release())
    await importsStarted(2)
    expect(mockImportMarkdown.mock.calls.map((call) => call[2])).toEqual(['SPACE', 'SPACE'])

    render(<ImportSection />)
    const target = screen.getByTestId('import-target-space')
    expect(target).toHaveTextContent(t('data.importTargetSpace', { name: 'Personal' }))
    act(() => release())
    const view = await screen.findByTestId('import-view-button')
    expect(target).toHaveTextContent(t('data.importTargetSpace', { name: 'Work' }))

    // The card's View and the toast's go to Pages, in the space the pages are in.
    const shown = () => [
      useSpaceStore.getState().currentSpaceId,
      useNavigationStore.getState().currentView,
    ]
    await userEvent.setup().click(view)
    expect(shown()).toEqual(['SPACE', 'pages'])
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'WORK' })
      useNavigationStore.setState({ currentView: 'settings' })
    })
    const action = actionOf(notified.success)
    expect(action?.label).toBe(t('data.importViewAction'))
    act(() => action?.onClick())
    expect(shown()).toEqual(['SPACE', 'pages'])
    expect(navigated).not.toHaveBeenCalled()
  })

  it('has no a11y violations: the card come back to mid-run, and the question away from it', async () => {
    await startAndLeave('a.md', 'b.md')
    const card = render(<ImportSection />)
    expect(screen.getByTestId('import-progress')).toBeInTheDocument()
    expect(await axe(card.container)).toHaveNoViolations()
    await releaseAll(2)
    await screen.findByTestId('import-result')

    merges = [{ page_id: 'A', title: 'a' }]
    await pick('a.md')
    card.unmount()
    const { baseElement } = render(<ImportQuestions />)
    await screen.findByTestId('import-merge-dialog')
    expect(await axe(baseElement)).toHaveNoViolations()
  })

  it('asks about the pages it updates wherever the user is', async () => {
    merges = [{ page_id: 'A', title: 'a' }]
    const user = userEvent.setup()
    render(<ImportQuestions />)
    const { unmount } = render(<ImportSection />)
    await pick('a.md')
    unmount()
    await user.click(await screen.findByTestId('import-merge-confirm'))
    await importsStarted(1)
  })

  it('asks nothing of a run cancelled before its question', async () => {
    let answer: (pages: typeof merges) => void = () => {}
    merges = new Promise((resolve) => {
      answer = resolve
    }) as unknown as typeof merges
    const user = userEvent.setup()
    render(
      <>
        <ImportSection />
        <ImportQuestions />
      </>,
    )
    await pick('a.md')
    await user.click(screen.getByTestId('import-cancel-button'))
    await act(async () => answer([{ page_id: 'A', title: 'a' }]))

    expect(await screen.findByTestId('import-result-cancelled')).toBeInTheDocument()
    expect(screen.queryByTestId('import-merge-dialog')).toBeNull()
    expect(mockImportMarkdown).not.toHaveBeenCalled()
  })
})

describe('a question that opens while the user types', () => {
  const page = { page_id: 'A', title: 'a' }
  it.each([
    ['import-merge-dialog', 1, () => ask('mergeQuestion', { pages: [page] })],
    [
      'import-vault-dialog',
      1,
      () => ask('vaultQuestion', { spaces: [{ name: 'Work', exists: true }] }),
    ],
    [
      // Its ⓘ stands before them.
      'mirror-adopt-dialog',
      2,
      () =>
        ask('adoptionQuestion', {
          folder: '/home/me/Vault',
          name: 'Vault',
          spaceId: 'NEW',
          files: [],
          preview: { changes: [], left_alone: [] },
        }),
    ],
  ])('%s is not answered by the keys', async (testId, tabs, open) => {
    const user = userEvent.setup()
    render(
      <>
        <textarea aria-label="Note" />
        <ImportQuestions />
      </>,
    )
    await user.type(screen.getByRole('textbox', { name: 'Note' }), 'hello')
    const answered = vi.fn()
    act(() => void open().then(answered))
    const dialog = await screen.findByTestId(testId)
    await user.keyboard(' world{Enter}')
    expect(dialog).toBeInTheDocument()
    expect(answered).not.toHaveBeenCalled()

    for (let i = 0; i < tabs; i++) await user.tab()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(answered).toHaveBeenCalledExactlyOnceWith(false))
  })
})

describe('leaving Settings › Data while a folder opens', () => {
  it('offers no Cancel once every note is imported, while the preview is read', async () => {
    let previewed: () => void = () => {}
    previewHeld = new Promise((resolve) => {
      previewed = resolve
    })
    const user = userEvent.setup()
    await adoptAndLeave(user)
    render(<MirrorSection />)
    render(<ImportQuestions />)
    await releaseAll(3)
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('preview_mirror_adoption', expect.anything()),
    )
    expect(screen.queryByRole('button', { name: t('data.mirrorAdoptCancel') })).toBeNull()
    expect(screen.getByRole('button', { name: t('data.mirrorAdoptButton') })).toBeDisabled()
    await act(async () => previewed())
    expect(await screen.findByTestId('mirror-adopt-dialog')).toBeInTheDocument()
  })

  it('says so when every note of the folder failed', async () => {
    listed = [{ path: 'Inbox.md', size_bytes: 3 }]
    const user = userEvent.setup()
    await adoptAndLeave(user)
    act(() => fail())
    await waitFor(() =>
      expect(notified.error).toHaveBeenCalledExactlyOnceWith(
        t('data.importAllFailed', { count: 1 }),
      ),
    )
  })

  it('only asks about a folder without notes, reporting no import', async () => {
    listed = []
    const user = userEvent.setup()
    render(<ImportQuestions />)
    render(<MirrorSection />)
    await user.click(await screen.findByRole('button', { name: t('data.mirrorAdoptButton') }))
    expect(await screen.findByTestId('mirror-adopt-dialog')).toBeInTheDocument()
    expect(notified.error).not.toHaveBeenCalled()
    expect(notified.success).not.toHaveBeenCalled()
  })

  it('asks once whether to keep the folder, says what it imported, and turns the mirror on', async () => {
    const user = userEvent.setup()
    await adoptAndLeave(user)
    render(<ImportQuestions />)
    await releaseAll(3)

    const confirm = await screen.findByTestId('mirror-adopt-confirm')
    expect(screen.getAllByTestId('mirror-adopt-dialog')).toHaveLength(1)
    expect(notified.success).toHaveBeenCalledExactlyOnceWith(
      t('data.importedMessage', { blocks: t('data.importedBlocks', { count: 3 }), count: 3 }),
      expect.anything(),
    )
    const mirror = render(<MirrorSection />)
    await screen.findByText(t('data.mirrorOff'))
    await user.click(confirm)

    // The mirror card opened meanwhile shows the folder.
    expect(await screen.findByTestId('mirror-folder')).toHaveTextContent('/home/me/Vault')
    expect(notified.success).toHaveBeenLastCalledWith(t('data.mirrorAdopted', { name: 'Vault' }))
    expect(vi.mocked(invoke)).toHaveBeenCalledWith('adopt_mirror_folder', {
      folder: '/home/me/Vault',
      spaceId: 'NEW',
      // A note format the mirror does not write is left out.
      files: [
        { path: 'Inbox.md', page_id: 'Inbox.md' },
        { path: 'Plan.md', page_id: 'Plan.md' },
      ],
      readBack: true,
    })
    mirror.unmount()
    render(<MirrorSection />)
    await screen.findByTestId('mirror-folder')
    expect(screen.queryByTestId('mirror-adopt-dialog')).toBeNull()

    // The import card and the toast lead to the new space, whichever is open.
    render(<ImportSection />)
    expect(screen.getByTestId('import-result')).toHaveTextContent(
      t('data.importResultPages', { count: 3 }),
    )
    await user.click(screen.getByTestId('import-view-button'))
    expect(useSpaceStore.getState().currentSpaceId).toBe('NEW')
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE' })
    })
    act(() => actionOf(notified.success)?.onClick())
    expect(useSpaceStore.getState().currentSpaceId).toBe('NEW')
  })

  it('shows its progress and a working Cancel on coming back, asks nothing once cancelled, and imports again', async () => {
    const user = userEvent.setup()
    await adoptAndLeave(user)
    render(
      <>
        <ImportSection />
        <MirrorSection />
        <ImportQuestions />
      </>,
    )
    await screen.findByText(t('data.mirrorAdoptImporting', { current: 1, total: 3 }))
    // The import card's run is not this one, though it cannot start another.
    expect(screen.queryByTestId('import-progress')).toBeNull()
    expect(screen.queryByTestId('import-cancel-button')).toBeNull()
    expect(screen.getByTestId('import-enex-button')).toBeDisabled()
    expect(screen.getByRole('button', { name: t('data.mirrorAdoptButton') })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: t('data.mirrorAdoptCancel') }))
    act(() => release())
    await waitFor(() =>
      expect(notified).toHaveBeenCalledExactlyOnceWith(t('data.importCancelled', { count: 1 })),
    )
    expect(screen.getByRole('button', { name: t('data.mirrorAdoptButton') })).toBeEnabled()
    expect(screen.queryByTestId('mirror-adopt-dialog')).toBeNull()
    expect(mockImportMarkdown).toHaveBeenCalledOnce()

    // The cancel was that import's, not the next one's.
    await user.click(screen.getByRole('button', { name: t('data.mirrorAdoptButton') }))
    await importsStarted(2)
  })

  it('shows no progress before the first note is under way, nor for another import', async () => {
    let created: () => void = () => {}
    spaceCreated = new Promise((resolve) => {
      created = () => resolve('NEW')
    })
    folderSet = new Promise(() => {})
    const user = userEvent.setup()
    const progress = () => screen.queryByText(/^Importing(?! file).* of/)
    render(
      <>
        <ImportSection />
        <MirrorSection />
      </>,
    )
    const button = await screen.findByRole('button', { name: t('data.mirrorAdoptButton') })
    await pick('a.md')
    await importsStarted(1)
    expect(button).toBeDisabled()
    expect(progress()).toBeNull()
    act(() => release())
    await waitFor(() => expect(button).toBeEnabled())

    await user.click(button)
    await waitFor(() => expect(button).toBeDisabled())
    expect(progress()).toBeNull()
    await act(async () => created())
    await importsStarted(2)
    expect(progress()).toHaveTextContent('Importing 1 of 3')
    await user.click(screen.getByRole('button', { name: t('data.mirrorAdoptCancel') }))
    act(() => release())
    await waitFor(() => expect(button).toBeEnabled())

    // Nor does a folder open while the card changes another setting.
    await user.click(screen.getByRole('button', { name: t('data.mirrorChooseButton') }))
    expect(button).toBeDisabled()
  })

  it('points to the card for the notes that failed', async () => {
    const user = userEvent.setup()
    await adoptAndLeave(user)
    act(() => fail())
    await importsStarted(2)
    act(() => release())
    await importsStarted(3)
    act(() => release())
    await waitFor(() =>
      expect(notified.error).toHaveBeenCalledExactlyOnceWith(
        t('data.importFailuresHeading', { count: 1 }),
        expect.anything(),
      ),
    )
    expect(logger.error).toHaveBeenCalledWith(
      'DataSettingsTab',
      'adopt import failed: Inbox.md',
      { fileName: 'Inbox.md' },
      expect.anything(),
    )
    const review = actionOf(notified.error)
    expect(review?.label).toBe(t('action.review'))
    act(() => review?.onClick())
    expect(useNavigationStore.getState()).toMatchObject({
      currentView: 'settings',
      pendingSettingsTab: 'data',
    })
    render(<ImportSection />)
    expect(await screen.findByTestId('import-failures-heading')).toHaveTextContent(
      t('data.importFailuresHeading', { count: 1 }),
    )
  })

  it('says why when the folder cannot be previewed, and lets another import start', async () => {
    previewFails = true
    const user = userEvent.setup()
    await adoptAndLeave(user)
    await releaseAll(3)
    await waitFor(() =>
      expect(notified.error).toHaveBeenCalledExactlyOnceWith(
        t('data.mirrorAdoptFailed', { reason: 'folder gone' }),
      ),
    )
    render(<ImportSection />)
    expect(screen.getByTestId('import-folder-button')).toBeEnabled()
  })
})
