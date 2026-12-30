/**
 * PageReader: a page's blocks from a store of its own, with nothing
 * to edit them by.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { SidePane } from '@/components/layout/SidePane'
import { PageReader } from '@/components/pages/PageReader'
import { SidePaneProvider, useSidePane } from '@/hooks/useSidePane'
import { getPageStore } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

// Two rows a step, so the mount boundary shows on a page of three.
vi.mock('@/components/block-tree/use-block-mount-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/block-tree/use-block-mount-limit')>()),
  INITIAL_MOUNT_LIMIT: 2,
  MOUNT_LIMIT_STEP: 2,
}))

const mockedInvoke = vi.mocked(invoke)

const SPACE = 'SPACE1'
const PAGE = 'PAGE_R'

function row(id: string, content: string, parentId: string, position: number) {
  return {
    id,
    block_type: 'content',
    content,
    parent_id: parentId,
    position,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    page_id: PAGE,
  }
}

/** The backend holds `blocks` under `PAGE`, and nothing under any other page. */
function servePage(blocks: ReturnType<typeof row>[]): void {
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      list_block_tags_in_page: () => [],
      load_page_subtree: (args) => {
        const served = args['rootBlockId'] === PAGE ? blocks : []
        return { blocks: served, truncated: false, total: served.length }
      },
      batch_resolve: () => [],
      get_batch_properties: () => ({}),
    }),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  useSpaceStore.setState({ currentSpaceId: SPACE })
  useResolveStore.getState().clearAllForSpace(SPACE)
})

describe('PageReader', () => {
  it('renders the page’s blocks at their depth, with nothing editable', async () => {
    servePage([row('B1', 'First block', PAGE, 0), row('B1C', 'Its child', 'B1', 0)])
    const { container } = render(<PageReader pageId={PAGE} />)

    expect(await screen.findByText('First block')).toBeInTheDocument()
    expect(screen.getByText('Its child')).toBeInTheDocument()
    expect(container.querySelector('[data-embed-block-id="B1"]')).toHaveAttribute('aria-level', '1')
    expect(container.querySelector('[data-embed-block-id="B1C"]')).toHaveAttribute(
      'aria-level',
      '2',
    )
    expect(container.querySelector('[contenteditable="true"]')).toBeNull()
  })

  it('mounts a long page in steps', async () => {
    const user = userEvent.setup()
    servePage([
      row('B1', 'First block', PAGE, 0),
      row('B2', 'Second block', PAGE, 1),
      row('B3', 'Third block', PAGE, 2),
    ])
    render(<PageReader pageId={PAGE} />)
    expect(await screen.findByText('Second block')).toBeInTheDocument()
    expect(screen.queryByText('Third block')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Show 1 more block' }))

    expect(screen.getByText('Third block')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /more block/ })).not.toBeInTheDocument()
  })

  it('says so when the page has no blocks', async () => {
    servePage([])
    render(<PageReader pageId={PAGE} />)

    expect(await screen.findByText('This page has no blocks.')).toBeInTheDocument()
  })

  it('a load that fails offers a retry, and does not call the page empty', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_block_tags_in_page: () => [],
        load_page_subtree: () => {
          throw new Error('disk on fire')
        },
      }),
    )
    render(<PageReader pageId={PAGE} />)

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load blocks')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.queryByText('This page has no blocks.')).not.toBeInTheDocument()

    servePage([row('B1', 'First block', PAGE, 0)])
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('First block')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each([
    ['with blocks', [row('B1', 'First block', PAGE, 0), row('B1C', 'Its child', 'B1', 0)]],
    ['empty', []],
  ])('has no a11y violations %s', async (_, blocks) => {
    servePage(blocks)
    const { container } = render(<PageReader pageId={PAGE} />)
    await waitFor(() => {
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })

    expect(await axe(container)).toHaveNoViolations()
  })
})

// A reload is how the pane hears of a page that went without the resolve store being told.
describe('PageReader in the side pane', () => {
  function OpenPane(): React.ReactElement {
    const pane = useSidePane()
    return (
      <button type="button" onClick={() => pane?.open(PAGE)}>
        open
      </button>
    )
  }

  it.each([
    ['in the trash', { kind: 'not_found' }],
    ['in another space', { kind: 'validation', code: 'PageNotInSpace' }],
  ])('a page that a reload finds %s closes the pane', async (_where, rejection) => {
    const user = userEvent.setup()
    let gone = false
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        list_block_tags_in_page: () => [],
        get_block: () => makeBlockRow({ id: PAGE, block_type: 'page' }),
        load_page_subtree: () => {
          if (gone) throw Object.assign(new Error('stale page reference'), rejection)
          return { blocks: [row('B1', 'First block', PAGE, 0)], truncated: false, total: 1 }
        },
        batch_resolve: () => [],
        get_batch_properties: () => ({}),
      }),
    )
    useResolveStore.getState().set(PAGE, 'Reader page', false)
    render(
      <SidePaneProvider>
        <OpenPane />
        <SidePane onClosed={vi.fn()} />
      </SidePaneProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'open' }))
    const pane = screen.getByRole('complementary', { name: 'Side pane: Reader page' })
    expect(await within(pane).findByText('First block')).toBeInTheDocument()

    gone = true
    await act(() => getPageStore(PAGE)?.getState().load())

    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
  })
})
