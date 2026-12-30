/**
 * Tests for the folder imports: the desktop app picks the folder in the
 * system's dialog and reads it from disk, a phone opens the browser's folder
 * picker; and restoring a whole-vault export, where a folder
 * pick of an unzipped *Export all spaces* ZIP lists its spaces in one dialog,
 * and on a confirm imports each space folder into the live space of its name,
 * created when there is none. The backend is a small in-test fake, so each
 * test re-reads the spaces, pages and definitions the run left behind.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { withOps } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { ImportQuestions } from '@/components/settings/ImportQuestions'
import { ImportSection } from '@/components/settings/ImportSection'
import { __resetImportRunnerForTests } from '@/components/settings/useImportRunner'
import type { PropertyDefinition, SpaceRow } from '@/lib/bindings'
import { i18n, t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

const notified = vi.hoisted(() =>
  Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), retry: vi.fn() }),
)
vi.mock('@/lib/notify', () => ({ notify: notified }))

const mockImportMarkdown = vi.fn()
vi.mock('@/lib/ipc-helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc-helpers')>()
  return { ...actual, importMarkdown: (...args: unknown[]) => mockImportMarkdown(...args) }
})

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

/** What the fake backend holds: spaces, each space's page titles and definition keys. */
let spaces: SpaceRow[]
let pages: Map<string, string[]>
let definitions: Map<string, string[]>
const listImportMerges = vi.fn()
/** The folder the system's dialog answers, null for a cancel. */
let picked: string | null
/** The picked folder on disk, by path below it. */
let disk: Record<string, string>
const pickMirrorFolder = vi.fn(() => picked)
const listAdoptionFolder = vi.fn()

const FOLDER = '/home/me/Notes'
const toBase64 = (text: string) => btoa(String.fromCodePoint(...new TextEncoder().encode(text)))

/** The card, and the questions `App` shows beside it. */
const card = (
  <>
    <ImportSection />
    <ImportQuestions />
  </>
)

beforeEach(() => {
  useTabsStore.setState({ navigateToPage: vi.fn() })
  __resetImportRunnerForTests()
  vi.clearAllMocks()
  mockImportMarkdown.mockReset()
  listImportMerges.mockReset()
  listImportMerges.mockReturnValue([])
  spaces = [
    { id: 'SPACE', name: 'Personal', accent_color: null },
    { id: 'WORK', name: 'Work', accent_color: null },
  ]
  pages = new Map()
  definitions = new Map()
  picked = FOLDER
  disk = { 'Inbox.md': '- loose', 'Projects/Plan.md': '- first' }
  listAdoptionFolder.mockReset()
  listAdoptionFolder.mockImplementation(() =>
    Object.entries(disk).map(([path, text]) => ({ path, size_bytes: text.length })),
  )
  useSpaceStore.setState({ currentSpaceId: 'SPACE', availableSpaces: [...spaces], isReady: true })
  stubInvoke(vi.mocked(invoke), {
    list_spaces: () => [...spaces],
    create_space: (args) => {
      const name = args['name'] as string
      if (name === 'Broken') return Promise.reject({ kind: 'validation', message: 'boom' })
      const id = `NEW_${name.toUpperCase()}`
      spaces.push({ id, name, accent_color: null })
      return id
    },
    list_property_defs: (args) => ({
      items: [],
      next_cursor: null,
      has_more: false,
      total_count: definitions.get(args['spaceId'] as string)?.length ?? 0,
    }),
    create_property_def: (args) => {
      const spaceId = args['spaceId'] as string
      const def: PropertyDefinition = {
        key: args['key'] as string,
        value_type: args['valueType'] as string,
        options: null,
        created_at: '2026-01-01T00:00:00Z',
        builtin: false,
      }
      definitions.set(spaceId, [...(definitions.get(spaceId) ?? []), def.key])
      return withOps(def)
    },
    list_import_merges: (args) => listImportMerges(args),
    list_all_pages_in_space: () => [],
    list_all_tags_in_space: () => [],
    batch_resolve: () => [],
    pick_mirror_folder: () => pickMirrorFolder(),
    list_adoption_folder: (args) => listAdoptionFolder(args),
    read_adoption_file: (args) => toBase64(disk[args['path'] as string] ?? ''),
  })
  mockImportMarkdown.mockImplementation((_content: string, path: string, spaceId: string) => {
    const title = path.slice(0, -'.md'.length)
    pages.set(spaceId, [...(pages.get(spaceId) ?? []), title])
    return Promise.resolve({
      page_title: title,
      page_id: `${spaceId}:${title}`,
      blocks_created: 1,
      properties_set: 0,
      collapsed: [],
      warnings: [],
      anchors: [],
      deferred: [],
      merged: null,
    })
  })
})

function file(text: string, path: string): File {
  const f = new File([text], path.slice(path.lastIndexOf('/') + 1))
  Object.defineProperty(f, 'webkitRelativePath', { value: `Vault/${path}` })
  return f
}

const spaceFile = (folder: string, name: string, keys: string[] = []) =>
  file(
    JSON.stringify({
      name,
      propertyDefinitions: keys.map((key) => ({ key, value_type: 'number', options: null })),
      titles: {},
    }),
    `${folder}/.agaric/space.json`,
  )

/** An unzipped all-spaces export: `Travel` (no such space yet), then `Work`. */
const VAULT = (): File[] => [
  spaceFile('Travel', 'Travel', ['effort']),
  file('- go', 'Travel/Trip.md'),
  spaceFile('Work', 'Work'),
  file('- plan', 'Work/Roadmap.md'),
]

async function pick(files: File[]): Promise<void> {
  const input = screen.getByTestId('import-folder-input') as HTMLInputElement
  Object.defineProperty(input, 'files', { value: files, configurable: true })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

const PHONE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36'

describe.each([
  ['folder', 'import-folder-button', 'import-folder-input'],
  ['Obsidian vault', 'import-obsidian-button', 'import-obsidian-input'],
])('ImportSection %s button', (_, buttonId, inputId) => {
  it('on desktop picks the folder in the system dialog and imports its notes from disk', async () => {
    const user = userEvent.setup()
    render(card)
    const inputClick = vi.spyOn(screen.getByTestId(inputId), 'click')

    await user.click(screen.getByTestId(buttonId))

    await screen.findByTestId('import-result')
    expect(listAdoptionFolder).toHaveBeenCalledWith({ folder: FOLDER, hidden: true })
    expect(mockImportMarkdown.mock.calls.map(([content, path]) => [path, content])).toEqual([
      ['Inbox.md', '- loose'],
      ['Projects/Plan.md', '- first'],
    ])
    expect(Object.fromEntries(pages)).toEqual({ SPACE: ['Inbox', 'Projects/Plan'] })
    expect(inputClick).not.toHaveBeenCalled()
  })

  it.each(['import-folder-button', 'import-obsidian-button'])(
    'says Importing… on %s while its import runs, and on no other button',
    async (pressed) => {
      let finish: (() => void) | undefined
      const answer = mockImportMarkdown.getMockImplementation()
      mockImportMarkdown.mockImplementation(async (...args: unknown[]) => {
        await new Promise<void>((resolve) => (finish = resolve))
        return answer?.(...args)
      })
      disk = { 'Inbox.md': '- loose' }
      render(card)
      const button = screen.getByTestId(pressed)
      const label = button.textContent

      await userEvent.setup().click(button)
      await waitFor(() => expect(finish).toBeDefined())
      expect(button).toHaveTextContent(t('data.importingMessage'))
      expect(screen.getAllByRole('button', { name: t('data.importingMessage') })).toEqual([button])

      await act(async () => finish?.())
      await waitFor(() => expect(button).toHaveTextContent(label ?? ''))
    },
  )

  it('says Importing… on the Evernote button while its notes come in', async () => {
    let finish: (() => void) | undefined
    mockImportMarkdown.mockImplementation(
      () => new Promise((_resolve, reject) => (finish = () => reject(new Error('stop')))),
    )
    render(card)
    const note =
      '<en-export><note><title>A</title><content><en-note>a</en-note></content></note></en-export>'

    fireEvent.change(screen.getByTestId('import-enex-input'), {
      target: { files: [new File([note], 'a.enex')] },
    })
    await waitFor(() => expect(finish).toBeDefined())
    expect(screen.getAllByRole('button', { name: t('data.importingMessage') })).toEqual([
      screen.getByTestId('import-enex-button'),
    ])
    await act(async () => finish?.())
  })

  it('on desktop asks for the folder again on Retry, also once the card is gone', async () => {
    const user = userEvent.setup()
    const { unmount } = render(card)
    mockImportMarkdown.mockRejectedValueOnce({ kind: 'validation', message: 'the disk is full' })
    await user.click(screen.getByTestId(buttonId))
    await waitFor(() => expect(notified.retry).toHaveBeenCalledOnce())
    unmount()

    const [, retry] = notified.retry.mock.calls[0] as [string, () => void]
    await act(async () => retry())

    await waitFor(() => expect(pickMirrorFolder).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(pages.get('SPACE')).toEqual(['Projects/Plan', 'Inbox', 'Projects/Plan']),
    )
  })

  it('on a phone opens its own folder input on Retry', async () => {
    render(card)
    const input = screen.getByTestId(inputId) as HTMLInputElement
    const inputClick = vi.spyOn(input, 'click')
    mockImportMarkdown.mockRejectedValueOnce({ kind: 'validation', message: 'the disk is full' })
    Object.defineProperty(input, 'files', { value: [file('- a', 'a.md'), file('- b', 'b.md')] })
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await waitFor(() => expect(notified.retry).toHaveBeenCalledOnce())

    const [, retry] = notified.retry.mock.calls[0] as [string, () => void]
    retry()

    expect(inputClick).toHaveBeenCalledOnce()
  })

  it('on desktop does nothing when the pick is cancelled', async () => {
    const user = userEvent.setup()
    picked = null
    render(card)

    await user.click(screen.getByTestId(buttonId))

    await waitFor(() => expect(screen.getByTestId(buttonId)).toBeEnabled())
    expect(pickMirrorFolder).toHaveBeenCalledTimes(1)
    expect(listAdoptionFolder).not.toHaveBeenCalled()
    expect(mockImportMarkdown).not.toHaveBeenCalled()
    expect(notified.error).not.toHaveBeenCalled()
  })

  it('on desktop says why a folder it could not list was not imported, and stays usable', async () => {
    const user = userEvent.setup()
    listAdoptionFolder.mockImplementation(() =>
      Promise.reject({ kind: 'io', message: 'permission denied' }),
    )
    render(card)

    await user.click(screen.getByTestId(buttonId))

    await waitFor(() =>
      expect(notified.error).toHaveBeenCalledWith(
        t('data.mirrorAdoptFailed', { reason: 'permission denied' }),
      ),
    )
    expect(mockImportMarkdown).not.toHaveBeenCalled()
    expect(screen.getByTestId(buttonId)).toBeEnabled()
    expect(screen.queryByTestId('import-cancel-button')).not.toBeInTheDocument()
  })

  describe('on a phone', () => {
    let userAgent: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
      userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(PHONE_UA)
    })

    afterEach(() => {
      userAgent.mockRestore()
    })

    it("opens the browser's folder picker, not the system dialog", async () => {
      const user = userEvent.setup()
      render(card)
      const inputClick = vi.spyOn(screen.getByTestId(inputId), 'click')

      await user.click(screen.getByTestId(buttonId))

      expect(inputClick).toHaveBeenCalledTimes(1)
      expect(pickMirrorFolder).not.toHaveBeenCalled()
    })
  })
})

it.each(['import-file-input', 'import-enex-input', 'import-jex-input', 'import-bib-input'])(
  '%s speaks the language the user changed to while the card was open',
  async (testId) => {
    useSpaceStore.setState({ currentSpaceId: null })
    i18n.addResource('qqx', 'translation', 'data.importSpaceNotReady', 'Pick a space, in qqx')
    render(card)
    try {
      await act(async () => {
        await i18n.changeLanguage('qqx')
      })
      const input = screen.getByTestId(testId) as HTMLInputElement
      Object.defineProperty(input, 'files', { value: [file('x', 'refs.bib')] })
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(notified.error).toHaveBeenCalledExactlyOnceWith('Pick a space, in qqx')
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en')
      })
      i18n.removeResourceBundle('qqx', 'translation')
    }
  },
)

it.each([
  ['import-file-input', []],
  ['import-file-input', null],
  ['import-enex-input', []],
  ['import-enex-input', null],
  ['import-jex-input', []],
  ['import-jex-input', null],
])('%s starts nothing on a pick of %j', async (testId, files) => {
  render(card)
  const input = screen.getByTestId(testId) as HTMLInputElement
  Object.defineProperty(input, 'files', { value: files })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(notified.error).not.toHaveBeenCalled()
  expect(screen.queryByTestId('import-result')).toBeNull()
})

describe('ImportSection vault restore', () => {
  it('lists each space as existing or new, then imports each into its own space', async () => {
    const user = userEvent.setup()
    const { baseElement } = render(card)

    await pick(VAULT())

    const dialog = await screen.findByRole('alertdialog')
    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      t('data.importVaultNew', { name: 'Travel' }),
      t('data.importVaultExisting', { name: 'Work' }),
    ])
    expect(mockImportMarkdown).not.toHaveBeenCalled()
    expect(await axe(baseElement)).toHaveNoViolations()

    await user.click(within(dialog).getByRole('button', { name: t('data.importVaultConfirm') }))

    const result = await screen.findByTestId('import-result')
    expect(result).toHaveTextContent(t('data.importResultPages', { count: 2 }))
    expect(spaces.map(({ id, name }) => [id, name])).toEqual([
      ['SPACE', 'Personal'],
      ['WORK', 'Work'],
      ['NEW_TRAVEL', 'Travel'],
    ])
    expect(Object.fromEntries(pages)).toEqual({ NEW_TRAVEL: ['Trip'], WORK: ['Roadmap'] })
    expect(Object.fromEntries(definitions)).toEqual({ NEW_TRAVEL: ['effort'] })
    expect(useSpaceStore.getState().availableSpaces.map(({ name }) => name)).toContain('Travel')
    expect(useSpaceStore.getState().currentSpaceId).toBe('SPACE')
    // The run spans spaces, so it offers no one page to view.
    expect(screen.queryByTestId('import-view-button')).not.toBeInTheDocument()
  })

  it('restores two spaces of one name into two spaces, not one', async () => {
    const user = userEvent.setup()
    spaces.push({ id: 'TEAM', name: 'Team', accent_color: null })
    useSpaceStore.setState({ availableSpaces: [...spaces] })
    render(card)

    await pick([
      spaceFile('Team', 'Team'),
      file('- a', 'Team/Alpha.md'),
      spaceFile('Team_01ABCDEF', 'Team'),
      file('- b', 'Team_01ABCDEF/Beta.md'),
    ])
    const dialog = await screen.findByRole('alertdialog')
    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      t('data.importVaultExisting', { name: 'Team' }),
      t('data.importVaultNew', { name: 'Team' }),
    ])
    await user.click(within(dialog).getByRole('button', { name: t('data.importVaultConfirm') }))

    await screen.findByTestId('import-result')
    expect(Object.fromEntries(pages)).toEqual({ TEAM: ['Alpha'], NEW_TEAM: ['Beta'] })
  })

  it('restores a whole-vault export the desktop app read from disk', async () => {
    const user = userEvent.setup()
    disk = {
      'Travel/.agaric/space.json': JSON.stringify({
        name: 'Travel',
        propertyDefinitions: [{ key: 'effort', value_type: 'number', options: null }],
        titles: {},
      }),
      'Travel/Trip.md': '- go',
      'Work/.agaric/space.json': JSON.stringify({
        name: 'Work',
        propertyDefinitions: [],
        titles: {},
      }),
      'Work/Roadmap.md': '- plan',
    }
    render(card)

    await user.click(screen.getByTestId('import-folder-button'))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: t('data.importVaultConfirm') }))

    await screen.findByTestId('import-result')
    expect(Object.fromEntries(pages)).toEqual({ NEW_TRAVEL: ['Trip'], WORK: ['Roadmap'] })
    expect(Object.fromEntries(definitions)).toEqual({ NEW_TRAVEL: ['effort'] })
  })

  it('writes nothing when the user declines', async () => {
    const user = userEvent.setup()
    render(card)

    await pick(VAULT())
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: t('dialog.cancel') }))

    await waitFor(() => expect(screen.getByTestId('import-folder-button')).toBeEnabled())
    expect(spaces.map(({ name }) => name)).toEqual(['Personal', 'Work'])
    expect(pages.size).toBe(0)
    expect(definitions.size).toBe(0)
    expect(screen.queryByTestId('import-result')).not.toBeInTheDocument()
  })

  it('reports a space it could not create and still imports the others', async () => {
    const user = userEvent.setup()
    render(card)

    await pick([spaceFile('Broken', 'Broken'), file('- x', 'Broken/Lost.md'), ...VAULT().slice(2)])
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: t('data.importVaultConfirm') }))

    await screen.findByTestId('import-result')
    expect(Object.fromEntries(pages)).toEqual({ WORK: ['Roadmap'] })
    expect(screen.getByTestId('import-failure-item')).toHaveTextContent(
      t('data.importFailedFileDetail', {
        name: 'Broken',
        reason: t('data.importSpaceCreateFailed', { reason: 'boom' }),
      }),
    )
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      'DataSettingsTab',
      'space restore failed: Broken',
      { name: 'Broken' },
      expect.anything(),
    )
  })

  it('names a note of a restored space that failed, and offers no page of several spaces', async () => {
    const user = userEvent.setup()
    render(card)
    const restore = async () => {
      await pick(VAULT())
      const dialog = await screen.findByRole('alertdialog')
      await user.click(within(dialog).getByRole('button', { name: t('data.importVaultConfirm') }))
      await screen.findByTestId('import-result')
    }
    await restore()
    expect(notified.success).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      action: undefined,
    })

    mockImportMarkdown.mockRejectedValue({ kind: 'validation', message: 'bad note' })
    await restore()
    await waitFor(() => expect(notified.error).toHaveBeenCalledOnce())
    expect(logger.error).toHaveBeenCalledWith(
      'DataSettingsTab',
      expect.stringMatching(/^file import failed: /),
      expect.anything(),
      expect.anything(),
    )
  })

  it("asks before updating an existing space's pages, after the list of spaces", async () => {
    const user = userEvent.setup()
    listImportMerges.mockImplementation((args: { spaceId: string }) =>
      args.spaceId === 'WORK' ? [{ page_id: 'ROADMAP', title: 'Roadmap' }] : [],
    )
    render(card)

    await pick(VAULT())
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: t('data.importVaultConfirm'),
      }),
    )

    const merge = await screen.findByTestId('import-merge-dialog')
    expect(within(merge).getByRole('listitem')).toHaveTextContent('Roadmap')
    expect(merge).toHaveTextContent(t('data.importMergeSpace', { name: 'Work' }))
    expect(pages.size).toBe(0)
    await user.click(within(merge).getByRole('button', { name: t('dialog.cancel') }))

    expect(await screen.findByTestId('import-result-cancelled')).toBeInTheDocument()
    expect(pages.size).toBe(0)
  })
})

describe('ImportSection result', () => {
  it('says a folder of .zip files holds nothing to import, and how to open one', async () => {
    render(card)

    await pick([file('PK', 'Export-1.zip'), file('PK', 'Export-2.zip')])

    const result = await screen.findByTestId('import-result')
    expect(within(result).getByTestId('import-result-error')).toHaveTextContent(
      t('data.importNoContent'),
    )
    expect(within(result).getByTestId('import-result-details')).toHaveAttribute('open')
    expect(
      within(result)
        .getAllByTestId('import-warning-item')
        .map((li) => li.textContent),
    ).toEqual([t('data.importZipSkipped', { count: 2 })])
    expect(screen.queryByTestId('import-view-button')).toBeNull()
    expect(await axe(result)).toHaveNoViolations()
  })

  it('counts pages, names the file of each warning, and opens Pages after several files', async () => {
    const user = userEvent.setup()
    mockImportMarkdown.mockImplementation((_content: string, path: string) =>
      Promise.resolve({
        page_title: path,
        page_id: path,
        blocks_created: 2,
        properties_set: 1,
        collapsed: [],
        warnings: [`odd line in ${path.length}`],
        anchors: [],
        deferred: [],
        merged: null,
      }),
    )
    render(card)

    await pick([file('- a', 'a.md'), file('- b', 'sub/b.md')])

    const result = await screen.findByTestId('import-result')
    expect(result).toHaveTextContent('Imported 2 pages, 4 blocks, 2 properties')
    expect(
      within(result)
        .getAllByTestId('import-warning-item')
        .map((li) => li.textContent),
    ).toEqual(['a.md: odd line in 4', 'sub/b.md: odd line in 8'])
    useNavigationStore.setState({ currentView: 'settings' })
    await user.click(screen.getByTestId('import-view-button'))
    expect(useNavigationStore.getState().currentView).toBe('pages')
  })
})
