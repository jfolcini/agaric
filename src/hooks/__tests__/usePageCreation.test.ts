/**
 * Tests for usePageCreation — the New page dialog's create handler. Covers
 * the created / existing-title / blank-name results, the name-change-bus
 * publish, and the error mapping the dialog shows.
 */

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { usePageCreation } from '@/hooks/usePageCreation'
import { useSpaceStore } from '@/stores/space'

// `usePageCreation` calls `commands.createPageInSpace` from `@/lib/bindings`
// directly. The spy sees the real wire arguments `(parentId, content,
// spaceId)`; the shim wraps a fulfilment in the `{ status: 'ok', data }`
// envelope `unwrap` expects.
const mockedCreate = vi.hoisted(() => vi.fn())
// The create path asks the backend what the name resolves to
// first, so an existing title never reaches `createPageInSpace`.
const mockedResolve = vi.hoisted(() => vi.fn())

vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      createPageInSpace: (...args: unknown[]) =>
        mockedCreate(...args).then((data: unknown) => ({ status: 'ok', data })),
      resolvePageTitle: (...args: unknown[]) =>
        mockedResolve(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

import { isConflict } from '@/lib/app-error'
import { t } from '@/lib/i18n'
import type { NameChange } from '@/lib/name-change-bus'
import { subscribeToNameChanges } from '@/lib/name-change-bus'

beforeEach(() => {
  vi.clearAllMocks()
  // No page holds the name: it comes back as the title a new page takes.
  mockedResolve.mockImplementation((title: string) => Promise.resolve({ title, page_id: null }))
  useSpaceStore.setState({ currentSpaceId: 'SPACE_A', isReady: true })
})

async function create(name: string) {
  const { result } = renderHook(() => usePageCreation())
  let created: Awaited<ReturnType<typeof result.current.createPage>> = null
  await act(async () => {
    created = await result.current.createPage(name)
  })
  return { result, created }
}

describe('usePageCreation', () => {
  it('creates the page in the active space and returns it', async () => {
    mockedCreate.mockResolvedValue('NEW_ID_0000000000000000000')

    const { result, created } = await create('  My Page  ')

    expect(mockedCreate).toHaveBeenCalledWith(null, 'My Page', 'SPACE_A')
    expect(created).toEqual({ id: 'NEW_ID_0000000000000000000', title: 'My Page', isNew: true })
    expect(result.current.createError).toBeNull()
  })

  // An existing title resolves to that page on the backend, so the
  // create is skipped and the existing page is returned for the caller to open.
  it('returns the existing page and never calls create when the title already exists', async () => {
    mockedResolve.mockResolvedValue({ title: 'My Page', page_id: 'OLD' })

    const { created } = await create('My Page')

    expect(mockedCreate).not.toHaveBeenCalled()
    expect(created).toEqual({ id: 'OLD', title: 'My Page', isNew: false })
  })

  // Another case or a trailing space is the same name: the page opens
  // under its own title, not the one typed.
  it('returns the page whose title is another spelling of the name, under its title', async () => {
    mockedResolve.mockResolvedValue({ title: 'My Page', page_id: 'OLD' })

    const { created } = await create('my page ')

    expect(mockedCreate).not.toHaveBeenCalled()
    expect(created).toEqual({ id: 'OLD', title: 'My Page', isNew: false })
  })

  it('takes the first free Untitled in the folder for a name that ends in a slash', async () => {
    mockedCreate.mockResolvedValue('NEW')
    const taken = new Set(['Garden/Untitled', 'Garden/Untitled 2'])
    mockedResolve.mockImplementation((title: string) =>
      Promise.resolve({ title, page_id: taken.has(title) ? 'OLD' : null }),
    )

    const { created } = await create('Garden/ ')

    expect(created).toEqual({ id: 'NEW', title: 'Garden/Untitled 3', isNew: true })
  })

  // Another page's alias refuses the create.
  it('maps a name another page holds to the duplicate-name message', async () => {
    mockedCreate.mockRejectedValue({
      kind: 'validation',
      code: 'DuplicatePageTitle',
      message: "a page in this space has the alias 'Roadmap'",
    })

    const { result, created } = await create('Roadmap')

    expect(created).toBeNull()
    expect(result.current.createError).toBe(t('pageBrowser.duplicateName'))
  })

  // A page under `Tag/` is its tag's to make.
  it('maps a title under a tag path to the create-the-tag message', async () => {
    mockedCreate.mockRejectedValue({
      kind: 'validation',
      code: 'ReservedTagPageTitle',
      message: "the page 'Tag/foo' is under 'Tag/'",
    })

    const { result, created } = await create('Tag/foo')

    expect(created).toBeNull()
    expect(result.current.createError).toBe(t('tags.pageTitleReserved'))
  })

  // The bus is the dialog's only route to a warm `[[` picker cache.
  it("publishes an 'added' event so the picker cache learns the new page", async () => {
    mockedCreate.mockResolvedValue('NEW_ID_0000000000000000009')
    const changes: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((c) => changes.push(c))
    try {
      await create('Quarterly Review')
    } finally {
      unsubscribe()
    }

    expect(changes).toEqual([
      {
        kind: 'added',
        entity: 'page',
        id: 'NEW_ID_0000000000000000009',
        name: 'Quarterly Review',
        spaceId: 'SPACE_A',
      },
    ])
  })

  it('publishes nothing and reports the error when the create IPC rejects', async () => {
    mockedCreate.mockRejectedValue(new Error('Disk full'))
    const changes: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((c) => changes.push(c))
    let outcome: Awaited<ReturnType<typeof create>>
    try {
      outcome = await create('Doomed')
    } finally {
      unsubscribe()
    }

    // A cache told about a page that does not exist would offer a `[[` link
    // resolving to nothing.
    expect(changes).toEqual([])
    expect(outcome.created).toBeNull()
    expect(outcome.result.current.createError).toBe(
      t('pageBrowser.createFailed', { error: 'Disk full' }),
    )
  })

  // A blank name means "New page": the first free `Untitled N`, since
  // `create_page_in_space` RESOLVES a literal 'Untitled' to the one already there.
  it('names a blank create Untitled, suffixed past an existing Untitled page', async () => {
    mockedResolve.mockResolvedValue({ title: 'Untitled 2', page_id: null })
    mockedCreate.mockResolvedValue('NEW_ID_0000000000000000003')

    const { created } = await create('   ')

    expect(mockedCreate).toHaveBeenCalledWith(null, 'Untitled 2', 'SPACE_A')
    expect(created).toEqual({
      id: 'NEW_ID_0000000000000000003',
      title: 'Untitled 2',
      isNew: true,
    })
  })

  it('refuses a not-yet-ready space without calling the IPC', async () => {
    useSpaceStore.setState({ currentSpaceId: null })

    const { result, created } = await create('Anything')

    expect(mockedResolve).not.toHaveBeenCalled()
    expect(mockedCreate).not.toHaveBeenCalled()
    expect(created).toBeNull()
    expect(result.current.createError).toBe(t('pageBrowser.spaceNotReady'))
  })

  it('reports the error and creates nothing when the title lookup rejects', async () => {
    mockedResolve.mockRejectedValue(new Error('Disk gone'))

    const { result, created } = await create('Doomed')

    expect(mockedCreate).not.toHaveBeenCalled()
    expect(created).toBeNull()
    expect(result.current.createError).toBe(t('pageBrowser.createFailed', { error: 'Disk gone' }))
  })

  // An IPC refusal is an `AppError` object: `String(error)` read
  // "[object Object]".
  it("names an IPC refusal's reason when the create rejects", async () => {
    mockedCreate.mockRejectedValue({
      kind: 'validation',
      message: 'Validation error: title too long',
    })

    const { result, created } = await create('Doomed')

    expect(created).toBeNull()
    expect(result.current.createError).toBe(
      t('pageBrowser.createFailed', { error: 'title too long' }),
    )
  })

  it('says the app is busy when the write waited its turn too long', async () => {
    mockedCreate.mockRejectedValue({ kind: 'pool_busy', message: 'database is locked' })

    const { result, created } = await create('Doomed')

    expect(created).toBeNull()
    expect(result.current.createError).toBe(t('pageBrowser.createBusy'))
  })

  it('maps a conflict to the duplicate-name message', async () => {
    const conflict = { kind: 'conflict', message: 'dup' }
    expect(isConflict(conflict)).toBe(true)
    mockedCreate.mockRejectedValue(conflict)

    const { result, created } = await create('Taken')

    expect(created).toBeNull()
    expect(result.current.createError).toBe(t('pageBrowser.duplicateName'))
  })
})
