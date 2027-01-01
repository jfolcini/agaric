/**
 * Tests for StaticBlock component.
 *
 * Validates:
 *  - Renders plain text content
 *  - Renders block_link tokens as clickable spans with correct classes
 *  - Renders tag_ref tokens as spans with correct classes
 *  - Applies block-link-deleted class for broken links
 *  - Applies tag-ref-deleted class for deleted tags
 *  - Click on block_link calls onNavigate (not onFocus)
 *  - Empty content shows placeholder
 *  - a11y compliance
 */

import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock, makeBlockRow } from '@/__tests__/fixtures'
import { BlockAttachments } from '@/components/editor/BlockAttachments'
import { BULLET_GLYPH } from '@/components/editor/ListMarker'
import { ListMarkerProvider } from '@/components/editor/ListMarkerContext'
import { StaticBlock } from '@/components/editor/StaticBlock'
import { clearRichContentParseCache } from '@/components/RichContentRenderer'
import { TooltipProvider } from '@/components/ui/tooltip'
import { _resetAttachmentObjectUrlsForTest } from '@/lib/attachment-object-urls'
import type { AttachmentRow, PropertyRow } from '@/lib/bindings'
import { createPageBlockStore, PageBlockContext } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

vi.mock('@/lib/open-url', () => ({ openUrl: vi.fn() }))

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn(),
}))

// The real PdfViewerDialog statically imports pdfjs-dist (+ CSS) with
// module-scope side effects. Mock it with a lightweight stub so we can assert
// when StaticBlock mounts it (only the `open && <Dialog/>` gate flips it in)
// without dragging the heavy module into the test.
vi.mock('@/components/dialogs/PdfViewerDialog', () => ({
  PdfViewerDialog: ({ open, filename }: { open: boolean; filename: string }) => (
    <div data-testid="pdf-viewer-dialog" data-open={String(open)}>
      {filename}
    </div>
  ),
}))

vi.mock('@tauri-apps/api/core', async () => {
  const { ignoreUnsetOptions, strictInvokeFallback } = await import('@/__tests__/helpers/invoke')
  return {
    invoke: ignoreUnsetOptions(vi.fn(strictInvokeFallback)),
    convertFileSrc: vi.fn((path: string) => `asset://localhost/${encodeURIComponent(path)}`),
  }
})

// StaticBlock now reads attachments from the
// BatchAttachmentsProvider context instead of `useBlockAttachments`.
// `useBatchAttachmentsLoading` is the split-out loading context.
vi.mock('@/hooks/useBatchAttachments', () => ({
  useBatchAttachments: vi.fn(),
  useBatchAttachmentsLoading: vi.fn(() => false),
}))

// StaticBlock reads image_width/alignment/caption from the page-wide
// BatchPropertiesProvider when present. Default mock returns `null` (no
// provider) so existing tests exercise the per-block getBatchProperties
// fallback; the suite below injects a fake provider value.
// `useBatchPropertyRowsLoading` is the split-out loading context.
vi.mock('@/hooks/useBatchPropertyRows', () => ({
  useBatchPropertyRows: vi.fn(() => null),
  useBatchPropertyRowsLoading: vi.fn(() => false),
}))

vi.mock('@/editor/markdown-serializer', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/editor/markdown-serializer')>()
  return { ...mod, parse: vi.fn(mod.parse) }
})

// The real (unmocked) `ImageResizeToolbar` rendered
// inside `AttachmentRenderer`/`StaticBlockAttachments` calls
// `commands.setProperty`, and `useImageProperties` calls
// `commands.getBatchProperties`; both go through `@/lib/bindings` and unwrap
// the `Result` envelope, so the spies resolve raw data and the mock wraps it.
const { mockSharedSetProperty, mockGetBatchProperties } = vi.hoisted(() => ({
  mockSharedSetProperty: vi.fn().mockResolvedValue({}),
  // `StaticBlock` reads image_width/alignment/caption via a single
  // `getBatchProperties([blockId])` call; default mock returns no rows so
  // tests that don't seed properties fall through to the defaults.
  mockGetBatchProperties: vi.fn((..._blockIds: unknown[]) => Promise.resolve({})),
}))

// `readAttachment` moved to `@/lib/ipc-helpers` (the migration floor).
// Image attachments are rendered from raw bytes read over IPC and wrapped in
// a blob URL. Default mock returns a tiny PNG-ish byte array so the image
// render path resolves.
vi.mock('@/lib/ipc-helpers', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/lib/ipc-helpers')>()
  return {
    ...mod,
    readAttachment: vi.fn(() => Promise.resolve(new Uint8Array([137, 80, 78, 71]))),
  }
})

vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      setProperty: (...args: unknown[]) =>
        mockSharedSetProperty(...args).then((data: unknown) => ({ status: 'ok', data })),
      getBatchProperties: (...args: unknown[]) =>
        mockGetBatchProperties(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

// Lazy-import after mocks are hoisted so we get the mocked version.
const { useBatchAttachments, useBatchAttachmentsLoading } =
  await import('@/hooks/useBatchAttachments')
const mockedUseBatchAttachments = vi.mocked(useBatchAttachments)
const mockedUseBatchAttachmentsLoading = vi.mocked(useBatchAttachmentsLoading)

const { useBatchPropertyRows, useBatchPropertyRowsLoading } =
  await import('@/hooks/useBatchPropertyRows')
const mockedUseBatchPropertyRows = vi.mocked(useBatchPropertyRows)
const mockedUseBatchPropertyRowsLoading = vi.mocked(useBatchPropertyRowsLoading)

/**
 * Convenience: build a fake `BatchPropertiesProvider` context value that maps
 * the test-only block id `'B1'` to the supplied PropertyRow list. Passing
 * `undefined` rows models "block absent from the batch"; `loading: true`
 * models an in-flight (re)fetch. All other ids resolve to undefined.
 */
function mockBatchProperties(rows: PropertyRow[] | undefined, options: { loading?: boolean } = {}) {
  mockedUseBatchPropertyRows.mockReturnValue({
    get: (id: string) => (id === 'B1' ? rows : undefined),
    invalidate: vi.fn(),
  })
  // `loading` is a separate context — mocked independently so a
  // consumer's `useBatchPropertyRowsLoading()` call reflects `options.loading`.
  mockedUseBatchPropertyRowsLoading.mockReturnValue(options.loading ?? false)
}

/** Build a single PropertyRow with a text value (image props are all text). */
function textProp(key: string, value: string): PropertyRow {
  return {
    key,
    value_text: value,
    value_num: null,
    value_date: null,
    value_ref: null,
    value_bool: null,
  }
}

/**
 * Convenience: build a mock return for `useBatchAttachments` that maps
 * the test-only block id `'B1'` to the supplied attachment list. All
 * other ids return undefined (matches the "block not in cache" path).
 */
function mockBatchAttachments(attachments: AttachmentRow[], options: { loading?: boolean } = {}) {
  mockedUseBatchAttachments.mockReturnValue({
    get: (id: string) => (id === 'B1' ? attachments : undefined),
    // GetCount derives from the same map.
    getCount: (id: string) => (id === 'B1' ? attachments.length : 0),
    invalidate: vi.fn(),
  })
  // `loading` is a separate context — mocked independently so a
  // consumer's `useBatchAttachmentsLoading()` call reflects `options.loading`.
  mockedUseBatchAttachmentsLoading.mockReturnValue(options.loading ?? false)
}

const { parse } = await import('@/editor/markdown-serializer')
const mockedParse = vi.mocked(parse)

const { invoke } = await import('@tauri-apps/api/core')
const mockedInvoke = vi.mocked(invoke)
const { stubInvoke } = await import('@/__tests__/helpers/invoke')

/** An embedded query that resolves with no rows, for tests about the wrapper, not the results. */
function stubEmptyQuery(): void {
  stubInvoke(mockedInvoke, {
    list_tags_by_prefix: () => [],
    run_advanced_query: () => ({ rows: [], nextCursor: null, hasMore: false, totalCount: null }),
  })
}

/**
 * Every embedded-query error path below fails the one query IPC the
 * expression compiles to; `list_tags_by_prefix` resolves so the failure is
 * unambiguously the query's.
 */
function stubQueryRejection(reason: unknown): void {
  stubInvoke(mockedInvoke, {
    list_tags_by_prefix: () => [],
    run_advanced_query: () => Promise.reject(reason),
  })
}

const { readAttachment } = await import('@/lib/ipc-helpers')
const mockedGetBatchProperties = mockGetBatchProperties
const mockedSetProperty = mockSharedSetProperty
const mockedReadAttachment = vi.mocked(readAttachment)

// Valid 26-char ULID-format test IDs (parser requires [0-9A-Z]{26}).
const BLOCK_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
const BLOCK_ID_2 = '01BRZ3NDEKTSV4RRFFQ69G5FAV'
const TAG_ID = '01CRZ3NDEKTSV4RRFFQ69G5FAV'
const TAG_ID_2 = '01DRZ3NDEKTSV4RRFFQ69G5FAV'
const DEL_BLOCK = '01ERZ3NDEKTSV4RRFFQ69G5FAV'
const ACT_BLOCK = '01FRZ3NDEKTSV4RRFFQ69G5FAV'
const DEL_TAG = '01GRZ3NDEKTSV4RRFFQ69G5FAV'
const ACT_TAG = '01HRZ3NDEKTSV4RRFFQ69G5FAV'
const NAV_BLOCK = '01JRZ3NDEKTSV4RRFFQ69G5FAV'
const MIX_PAGE = '01KRZ3NDEKTSV4RRFFQ69G5FAV'
const MIX_TAG = '01MRZ3NDEKTSV4RRFFQ69G5FAV'
const REF_BLOCK = '01NRZ3NDEKTSV4RRFFQ69G5FAV'
const REF_BLOCK_2 = '01PRZ3NDEKTSV4RRFFQ69G5FAV'

/**
 * Auto-entering IntersectionObserver.
 *
 * AttachmentRenderer viewport-gates its IPC byte read; the shared
 * test-setup stub never reports intersection, so images would stay on the
 * loading placeholder forever. Report intersection synchronously on
 * observe() so the image render path behaves as before.
 */
class AutoEnterIntersectionObserver {
  callback: IntersectionObserverCallback
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback
  }
  observe(el: Element): void {
    this.callback(
      [{ target: el, isIntersecting: true } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    )
  }
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
}

describe('StaticBlock', () => {
  beforeEach(() => {
    // Every space-scoped IPC carries the active space.
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    vi.clearAllMocks()
    // Flush the module-level markdown parse LRU so a `DocNode` cached by
    // an earlier test (real parse) can't be served in place of this test's
    // `mockedParse.mockReturnValueOnce(...)` — the cache is keyed on the markdown
    // string and would otherwise bypass the per-test mock.
    clearRichContentParseCache()
    _resetAttachmentObjectUrlsForTest()
    vi.stubGlobal('IntersectionObserver', AutoEnterIntersectionObserver)
    // Restore default behavior for mocked tauri functions.
    // `getProperty` returns the single row (or
    // null) from the backend's `block_properties` PK lookup.
    mockedGetBatchProperties.mockResolvedValue({})
    mockedSetProperty.mockResolvedValue({} as never)
    mockedReadAttachment.mockResolvedValue(new Uint8Array([137, 80, 78, 71]))
    // happy-dom supports createObjectURL/revokeObjectURL, but stub them so the
    // image render path produces a deterministic, assertable blob URL.
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock/static-block')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    mockBatchAttachments([])
    // Default: no BatchPropertiesProvider → StaticBlock uses the per-block
    // getBatchProperties fallback (the suite overrides this).
    mockedUseBatchPropertyRows.mockReturnValue(null)
    mockedUseBatchPropertyRowsLoading.mockReturnValue(false)
    delete (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__']
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders plain text', () => {
    render(<StaticBlock blockId="B1" content="Hello world" onFocus={vi.fn()} />)
    expect(screen.getByText('Hello world')).toBeInTheDocument()
  })

  // A stored `\n` is a line inside the block, shown as a break.
  it('renders a stored line break as a visible break', () => {
    const { container } = render(
      <StaticBlock blockId="B1" content={'hello\nworld'} onFocus={vi.fn()} />,
    )
    expect(container.querySelectorAll('[data-testid="block-static"] br')).toHaveLength(1)
    expect(screen.getByTestId('block-static').textContent).toBe('helloworld')
  })

  it('renders empty block placeholder when content is empty', () => {
    render(
      <TooltipProvider>
        <StaticBlock blockId="B1" content="" onFocus={vi.fn()} />
      </TooltipProvider>,
    )
    expect(screen.getByText('Start writing, or type / for commands')).toBeInTheDocument()
  })

  it.each([
    ['the only one', 1, 'Start writing, or type / for commands'],
    ['one of two', 2, ''],
  ])('an empty block that is %s on its page reads as it should', (_, count, text) => {
    const store = createPageBlockStore('PAGE_1')
    store.setState({
      blocks: ['B1', 'B2'].slice(0, count).map((id) => makeBlock({ id, content: '' })),
    })
    render(
      <PageBlockContext.Provider value={store}>
        <StaticBlock blockId="B1" content="" onFocus={vi.fn()} />
      </PageBlockContext.Provider>,
    )
    expect(screen.getByTestId('block-static').textContent).toBe(text)
    expect(document.querySelector('.block-static .block-placeholder')).not.toBeNull()
  })

  it('empty block has min-height class for visibility', () => {
    const { container } = render(
      <TooltipProvider>
        <StaticBlock blockId="B1" content="" onFocus={vi.fn()} />
      </TooltipProvider>,
    )
    const button = container.querySelector('.block-static')
    expect(button).not.toBeNull()
    expect(button?.classList.contains('min-h-[1.75rem]')).toBe(true)
  })

  it('line-height matches the editor (leading-normal = .ProseMirror 1.5) so focus does not shift text', () => {
    const { container } = render(
      <TooltipProvider>
        <StaticBlock blockId="B1" content="hello" onFocus={vi.fn()} />
      </TooltipProvider>,
    )
    const block = container.querySelector('.block-static')
    expect(block).toHaveClass('leading-normal')
  })

  it('calls onFocus when the block wrapper is clicked', async () => {
    const onFocus = vi.fn()
    const user = userEvent.setup()
    render(<StaticBlock blockId="B1" content="Click me" onFocus={onFocus} />)

    await user.click(screen.getByTestId('block-static'))
    expect(onFocus).toHaveBeenCalledWith('B1')
  })

  // -- Block link tokens ------------------------------------------------------

  it('renders block_link token with block-link-chip class', () => {
    const content = `[[${BLOCK_ID}]]`
    render(
      <StaticBlock
        blockId="B1"
        content={content}
        onFocus={vi.fn()}
        resolveBlockTitle={() => 'My Page'}
      />,
    )

    const chip = screen.getByText('My Page')
    expect(chip).toBeInTheDocument()
    expect(chip.classList.contains('block-link-chip')).toBe(true)
    // With no onNavigate wired the chip is inert (no pointer affordance).
    expect(chip.classList.contains('cursor-pointer')).toBe(false)
  })

  it('falls back to truncated ULID when resolveBlockTitle is not provided', () => {
    const content = `[[${BLOCK_ID_2}]]`
    render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)

    // Default fallback: [[01BRZ3ND...]]
    expect(screen.getByText(`[[${BLOCK_ID_2.slice(0, 8)}...]]`)).toBeInTheDocument()
  })

  it('calls onNavigate (not onFocus) when block link is clicked', async () => {
    const onFocus = vi.fn()
    const onNavigate = vi.fn()
    const user = userEvent.setup()
    const content = `[[${NAV_BLOCK}]]`

    render(
      <StaticBlock
        blockId="B1"
        content={content}
        onFocus={onFocus}
        onNavigate={onNavigate}
        resolveBlockTitle={() => 'Target Page'}
      />,
    )

    const chip = screen.getByText('Target Page')
    await user.click(chip)
    expect(onNavigate).toHaveBeenCalledWith(NAV_BLOCK)
    // onFocus should NOT be called because stopPropagation prevents it
    expect(onFocus).not.toHaveBeenCalled()
  })

  it('applies block-link-deleted class for broken links', () => {
    const content = `[[${DEL_BLOCK}]]`
    render(
      <StaticBlock
        blockId="B1"
        content={content}
        onFocus={vi.fn()}
        resolveBlockTitle={() => 'Gone Page'}
        resolveBlockStatus={() => 'deleted'}
      />,
    )

    const chip = screen.getByText('Gone Page')
    expect(chip.classList.contains('block-link-deleted')).toBe(true)
    expect(chip.classList.contains('block-link-chip')).toBe(true)
  })

  it('does not apply block-link-deleted class for active links', () => {
    const content = `[[${ACT_BLOCK}]]`
    render(
      <StaticBlock
        blockId="B1"
        content={content}
        onFocus={vi.fn()}
        resolveBlockTitle={() => 'Active Page'}
        resolveBlockStatus={() => 'active'}
      />,
    )

    const chip = screen.getByText('Active Page')
    expect(chip.classList.contains('block-link-deleted')).toBe(false)
  })

  // -- Tag ref tokens ---------------------------------------------------------

  it('renders tag_ref token with tag-ref-chip class', () => {
    const content = `#[${TAG_ID}]`
    render(
      <StaticBlock
        blockId="B1"
        content={content}
        onFocus={vi.fn()}
        resolveTagName={() => '#ProjectAlpha'}
      />,
    )

    const chip = screen.getByText('#ProjectAlpha')
    expect(chip).toBeInTheDocument()
    expect(chip.classList.contains('tag-ref-chip')).toBe(true)
  })

  it('falls back to truncated ULID when resolveTagName is not provided', () => {
    const content = `#[${TAG_ID_2}]`
    render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)

    // Default fallback: #01DRZ3ND...
    expect(screen.getByText(`#${TAG_ID_2.slice(0, 8)}...`)).toBeInTheDocument()
  })

  it('applies tag-ref-deleted class for deleted tags', () => {
    const content = `#[${DEL_TAG}]`
    render(
      <StaticBlock
        blockId="B1"
        content={content}
        onFocus={vi.fn()}
        resolveTagName={() => '#OldTag'}
        resolveTagStatus={() => 'deleted'}
      />,
    )

    const chip = screen.getByText('#OldTag')
    expect(chip.classList.contains('tag-ref-deleted')).toBe(true)
    expect(chip.classList.contains('tag-ref-chip')).toBe(true)
  })

  it('does not apply tag-ref-deleted class for active tags', () => {
    const content = `#[${ACT_TAG}]`
    render(
      <StaticBlock
        blockId="B1"
        content={content}
        onFocus={vi.fn()}
        resolveTagName={() => '#LiveTag'}
        resolveTagStatus={() => 'active'}
      />,
    )

    const chip = screen.getByText('#LiveTag')
    expect(chip.classList.contains('tag-ref-deleted')).toBe(false)
  })

  // -- Mixed content ----------------------------------------------------------

  it('renders text mixed with block_link and tag_ref tokens', () => {
    const content = `See [[${MIX_PAGE}]] and #[${MIX_TAG}] for details`
    const { container } = render(
      <StaticBlock
        blockId="B1"
        content={content}
        onFocus={vi.fn()}
        resolveBlockTitle={() => 'Page One'}
        resolveTagName={() => '#ImportantTag'}
      />,
    )

    expect(screen.getByText('Page One')).toBeInTheDocument()
    expect(screen.getByText('#ImportantTag')).toBeInTheDocument()
    // Verify the full text content includes all parts
    const button = container.querySelector('.block-static')
    expect(button).not.toBeNull()
    expect(button?.textContent).toContain('See')
    expect(button?.textContent).toContain('Page One')
    expect(button?.textContent).toContain('and')
    expect(button?.textContent).toContain('#ImportantTag')
    expect(button?.textContent).toContain('for details')
  })

  it('renders both deleted block_link and deleted tag_ref with correct classes', () => {
    const content = `[[${DEL_BLOCK}]] and #[${DEL_TAG}]`
    render(
      <StaticBlock
        blockId="B1"
        content={content}
        onFocus={vi.fn()}
        resolveBlockTitle={() => 'Dead Page'}
        resolveTagName={() => '#DeadTag'}
        resolveBlockStatus={() => 'deleted'}
        resolveTagStatus={() => 'deleted'}
      />,
    )

    const linkChip = screen.getByText('Dead Page')
    expect(linkChip.classList.contains('block-link-deleted')).toBe(true)
    expect(linkChip.classList.contains('block-link-chip')).toBe(true)

    const tagChip = screen.getByText('#DeadTag')
    expect(tagChip.classList.contains('tag-ref-deleted')).toBe(true)
    expect(tagChip.classList.contains('tag-ref-chip')).toBe(true)
  })

  it('clicking block_link chip without onNavigate bubbles to parent', async () => {
    const onFocus = vi.fn()
    const user = userEvent.setup()
    const content = `[[${NAV_BLOCK}]]`

    render(
      <StaticBlock
        blockId="B1"
        content={content}
        onFocus={onFocus}
        resolveBlockTitle={() => 'Some Page'}
      />,
    )

    const chip = screen.getByText('Some Page')
    await user.click(chip)
    // onNavigate is undefined — click should not throw; without stopPropagation
    // the click bubbles to the parent button, triggering onFocus
    expect(onFocus).toHaveBeenCalledWith('B1')
  })

  // -- a11y -------------------------------------------------------------------

  it('has no a11y violations with plain content', async () => {
    const { container } = render(
      <StaticBlock blockId="B1" content="Simple text" onFocus={vi.fn()} />,
    )
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations with token content', async () => {
    const { container } = render(
      <StaticBlock
        blockId="B1"
        content={`See [[${BLOCK_ID}]] and #[${TAG_ID}]`}
        onFocus={vi.fn()}
        resolveBlockTitle={() => 'Linked Page'}
        resolveTagName={() => '#MyTag'}
      />,
    )
    // Outer wrapper no longer has role="button", so the inner
    // role="link" chips are no longer "nested" inside an interactive element.
    // Audit runs without rule overrides.
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // -- External links ---------------------------------------------------------

  it('renders external link as <span> with correct classes and data-href', () => {
    const content = '[click here](https://example.com)'
    const { container } = render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)

    const link = container.querySelector('span.external-link')
    expect(link).not.toBeNull()
    expect(link?.textContent).toContain('click here')
    expect(link?.getAttribute('data-href')).toBe('https://example.com')
    expect(link?.classList.contains('cursor-pointer')).toBe(true)
  })

  it('external link click does not trigger onFocus', async () => {
    const onFocus = vi.fn()
    const user = userEvent.setup()
    const content = '[link](https://example.com)'

    render(<StaticBlock blockId="B1" content={content} onFocus={onFocus} />)

    const link = screen.getByText('link')
    await user.click(link)
    expect(onFocus).not.toHaveBeenCalled()
  })

  it('external link click calls openUrl with the href', async () => {
    const { openUrl } = await import('@/lib/open-url')
    const mockedOpenUrl = vi.mocked(openUrl)
    mockedOpenUrl.mockClear()
    const user = userEvent.setup()
    const content = '[click here](https://example.com)'

    render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)

    const link = screen.getByText('click here')
    await user.click(link)
    expect(mockedOpenUrl).toHaveBeenCalledWith('https://example.com')
  })

  it('renders text mixed with external link and block_link', () => {
    const content = `See [docs](https://docs.com) and [[${BLOCK_ID}]] here`
    const { container } = render(
      <StaticBlock
        blockId="B1"
        content={content}
        onFocus={vi.fn()}
        resolveBlockTitle={() => 'My Page'}
      />,
    )

    const extLink = container.querySelector('span.external-link')
    expect(extLink?.textContent).toContain('docs')
    expect(extLink?.getAttribute('data-href')).toBe('https://docs.com')

    expect(screen.getByText('My Page')).toBeInTheDocument()
    const button = container.querySelector('.block-static')
    expect(button?.textContent).toContain('See')
    expect(button?.textContent).toContain('docs')
    expect(button?.textContent).toContain('My Page')
    expect(button?.textContent).toContain('here')
  })

  it('has no a11y violations with external link content', async () => {
    const { container } = render(
      <StaticBlock
        blockId="B1"
        content="Visit [example](https://example.com) for more"
        onFocus={vi.fn()}
      />,
    )
    // Outer wrapper is a passive container so the inner
    // role="link" external-link span is not a nested-interactive violation.
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('external link renders new-tab indicator and says so in its name', () => {
    const content = '[click here](https://example.com)'
    const { container } = render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)

    const link = container.querySelector('span.external-link')
    expect(link).not.toBeNull()

    expect(link).toHaveAccessibleName('click here (opens in new tab)')

    // Visual arrow indicator
    const arrow = link?.querySelector('[aria-hidden="true"]')
    expect(arrow).not.toBeNull()
    expect(arrow?.tagName.toLowerCase()).toBe('svg')
  })

  // -- Bold / italic / code marks ---------------------------------------------

  it('renders bold text with <strong> element', () => {
    const content = '**bold text**'
    const { container } = render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)
    const strong = container.querySelector('strong')
    expect(strong).toBeInTheDocument()
    expect(strong?.textContent).toBe('bold text')
  })

  it('renders italic text with <em> element', () => {
    const content = '*italic text*'
    const { container } = render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)
    const em = container.querySelector('em')
    expect(em).toBeInTheDocument()
    expect(em?.textContent).toBe('italic text')
  })

  it('renders code text with <code> element', () => {
    const content = '`code text`'
    const { container } = render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)
    const code = container.querySelector('code')
    expect(code).toBeInTheDocument()
    expect(code?.textContent).toBe('code text')
  })

  it('renders bold italic text with nested <strong> and <em>', () => {
    const content = '***bold italic***'
    const { container } = render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)
    const strong = container.querySelector('strong')
    expect(strong).toBeInTheDocument()
    const em = strong?.querySelector('em')
    expect(em).toBeInTheDocument()
    expect(em?.textContent).toBe('bold italic')
  })

  it('renders bold external link with <strong> wrapping the link text (icon outside marks, #1737)', () => {
    const content = '**[click](https://example.com)**'
    const { container } = render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)
    // The link element wraps the marked text — the mark no longer crosses
    // the arrow icon / sr-only affordance.
    const link = container.querySelector('.external-link')
    expect(link).toBeInTheDocument()
    const strong = link?.querySelector('strong')
    expect(strong).toBeInTheDocument()
    expect(strong?.textContent).toContain('click')
    // the sr-only affordance and the decorative icon are NOT inside the mark
    expect(strong?.querySelector('.sr-only')).toBeNull()
    expect(strong?.querySelector('[aria-hidden="true"]')).toBeNull()
  })

  it('renders bold text adjacent to block_link chip', () => {
    const ULID = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
    const content = `**important** see [[${ULID}]]`
    const { container } = render(
      <StaticBlock
        blockId="B1"
        content={content}
        onFocus={vi.fn()}
        resolveBlockTitle={() => 'My Page'}
      />,
    )
    expect(container.querySelector('strong')?.textContent).toBe('important')
    expect(screen.getByText('My Page')).toBeInTheDocument()
  })

  // -- Mark combinations ------------------------------------------------------

  it('renders italic external link with <em> wrapping the link text (icon outside marks, #1737)', () => {
    const content = '*[click](https://example.com)*'
    const { container } = render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)
    const link = container.querySelector('.external-link')
    expect(link).toBeInTheDocument()
    const em = link?.querySelector('em')
    expect(em).toBeInTheDocument()
    expect(em?.textContent).toContain('click')
    expect(em?.querySelector('.sr-only')).toBeNull()
    expect(em?.querySelector('[aria-hidden="true"]')).toBeNull()
  })

  it('renders mixed bold, italic, and plain text segments', () => {
    const content = '**bold** and *italic* and plain'
    const { container } = render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)
    expect(container.querySelector('strong')?.textContent).toBe('bold')
    expect(container.querySelector('em')?.textContent).toBe('italic')
    expect(container.textContent).toContain('and')
    expect(container.textContent).toContain('plain')
  })

  it('renders bold text between block_link and tag_ref nodes', () => {
    const ULID1 = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
    const ULID2 = '01BRZ3NDEKTSV4RRFFQ69G5FAV'
    const content = `[[${ULID1}]] **important** #[${ULID2}]`
    const { container } = render(
      <StaticBlock
        blockId="B1"
        content={content}
        onFocus={vi.fn()}
        resolveBlockTitle={() => 'Page'}
        resolveTagName={() => '#Tag'}
      />,
    )
    expect(screen.getByText('Page')).toBeInTheDocument()
    expect(container.querySelector('strong')?.textContent).toBe('important')
    expect(screen.getByText('#Tag')).toBeInTheDocument()
  })

  it('renders code span without processing inner marks', () => {
    const content = '`**not bold**`'
    const { container } = render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)
    const code = container.querySelector('code')
    expect(code).toBeInTheDocument()
    expect(code?.textContent).toBe('**not bold**')
    expect(container.querySelector('strong')).not.toBeInTheDocument()
  })

  // -- Heading rendering ------------------------------------------------------

  describe('heading rendering', () => {
    it('renders h1 heading with correct class', () => {
      const { container } = render(
        <StaticBlock blockId="B1" content="# Main Title" onFocus={vi.fn()} />,
      )
      const h1 = container.querySelector('h1')
      expect(h1).toBeInTheDocument()
      expect(h1).toHaveTextContent('Main Title')
    })

    it('renders h2 through h6 heading levels', () => {
      for (let level = 2; level <= 6; level++) {
        const content = `${'#'.repeat(level)} Level ${level}`
        const { container, unmount } = render(
          <StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />,
        )
        const heading = container.querySelector(`h${level}`)
        expect(heading).toBeInTheDocument()
        expect(heading).toHaveTextContent(`Level ${level}`)
        unmount()
      }
    })

    it('renders heading with inline bold mark', () => {
      const { container } = render(
        <StaticBlock blockId="B1" content="## **bold** heading" onFocus={vi.fn()} />,
      )
      const h2 = container.querySelector('h2')
      expect(h2).toBeInTheDocument()
      expect(h2?.querySelector('strong')).toHaveTextContent('bold')
    })

    it('renders heading with block_link token', () => {
      render(
        <StaticBlock
          blockId="B1"
          content="# Title [[01ARZ3NDEKTSV4RRFFQ69G5FAV]]"
          onFocus={vi.fn()}
          resolveBlockTitle={() => 'My Page'}
        />,
      )
      expect(screen.getByText('My Page')).toBeInTheDocument()
    })
  })

  // -- Code block rendering ---------------------------------------------------

  describe('code block rendering', () => {
    it('renders code block with pre and code elements', () => {
      const { container } = render(
        <StaticBlock blockId="B1" content={'```\nconst x = 1\n```'} onFocus={vi.fn()} />,
      )
      const pre = container.querySelector('pre')
      expect(pre).toBeInTheDocument()
      const code = pre?.querySelector('code')
      expect(code).toHaveTextContent('const x = 1')
    })

    it('renders multi-line code block preserving content', () => {
      const content = '```\nfunction hello() {\n  return "world"\n}\n```'
      const { container } = render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)
      const code = container.querySelector('code')
      expect(code?.textContent).toContain('function hello()')
      expect(code?.textContent).toContain('return "world"')
    })

    it('renders mixed content: paragraph + code block + paragraph', () => {
      const content = 'Before\n```\ncode here\n```\nAfter'
      const { container } = render(<StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />)
      expect(container.textContent).toContain('Before')
      expect(container.querySelector('code')).toHaveTextContent('code here')
      expect(container.textContent).toContain('After')
    })

    it('renders empty code block', () => {
      const { container } = render(
        <StaticBlock blockId="B1" content={'```\n```'} onFocus={vi.fn()} />,
      )
      const pre = container.querySelector('pre')
      expect(pre).toBeInTheDocument()
    })

    it('passes a11y with heading and code block content', async () => {
      const { container } = render(
        <StaticBlock blockId="B1" content={'# Title\n```\ncode\n```'} onFocus={vi.fn()} />,
      )
      expect(await axe(container)).toHaveNoViolations()
    })
  })

  // -- passive-container outer wrapper -----------------------------
  //
  // After StaticBlock's outer element is a plain <div> with no
  // role, no tabIndex, and no keyboard handler. It is NOT in the tab order
  // and is NOT exposed as a button to assistive tech. Clicking the wrapper
  // still mounts the roving TipTap editor (via onFocus), and the inner
  // subtree retains its own focusable controls (rich-content link/tag chips,
  // QueryResult chevron + edit pencil, attachment buttons).

  describe('passive-container outer wrapper', () => {
    it('outer wrapper is a plain <div> with no role and no tabindex', () => {
      render(<StaticBlock blockId="B1" content="Hello" onFocus={vi.fn()} />)
      const outer = screen.getByTestId('block-static')
      expect(outer.tagName).toBe('DIV')
      expect(outer.getAttribute('role')).toBeNull()
      expect(outer.getAttribute('tabindex')).toBeNull()
      expect(outer.getAttribute('aria-label')).toBeNull()
    })

    it('staticblock_outer_div_has_no_role', () => {
      render(<StaticBlock blockId="B1" content="Hello world" onFocus={vi.fn()} />)
      // Contract: the wrapper is no longer a button; AT must not see it as one.
      expect(screen.getByTestId('block-static')?.getAttribute('role')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Edit block' })).toBeNull()
    })

    it('staticblock_axe_clean', async () => {
      const { container } = render(<StaticBlock blockId="B1" content="Hello" onFocus={vi.fn()} />)
      // No rule overrides — the passive container should pass axe cleanly.
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    it('outer wrapper is not in the tab order', async () => {
      const user = userEvent.setup()
      render(<StaticBlock blockId="B1" content="Hello" onFocus={vi.fn()} />)
      const outer = screen.getByTestId('block-static')

      await user.tab()
      // Without tabIndex={0}, the wrapper itself is never the active element.
      expect(outer).not.toHaveFocus()
    })

    it('outer element has no nested <button> descendants for plain content', () => {
      const { container } = render(
        <StaticBlock blockId="B1" content="Hello world" onFocus={vi.fn()} />,
      )
      const outer = screen.getByTestId('block-static')
      // The outer itself is a plain div — any nested <button> is a structural
      // smell (the original reason the wrapper was a div instead of a button).
      expect(outer.tagName).toBe('DIV')
      const nestedButtons = outer.querySelectorAll('button')
      expect(nestedButtons.length).toBe(0)
      // Full-container sanity check: no element is both a <button> element
      // AND a descendant of another <button> element.
      const allButtons = container.querySelectorAll('button')
      for (const btn of allButtons) {
        expect(btn.parentElement?.closest('button')).toBeNull()
      }
    })

    it('query-block variant is a plain <div> with no role and no nested button-in-button', () => {
      stubEmptyQuery()
      // QueryResult renders its own real <button>s (chevron toggle). The
      // outer being a plain div (not a button) keeps these inner <button>s
      // valid HTML and free of the nested-interactive a11y smell.
      const { container } = render(
        <StaticBlock blockId="B1" content="{{query type:tag expr:project}}" onFocus={vi.fn()} />,
      )
      const outer = container.querySelector('[data-testid="block-static"]')
      expect(outer).not.toBeNull()
      expect(outer?.tagName).toBe('DIV')
      expect(outer?.getAttribute('role')).toBeNull()
      expect(outer?.getAttribute('tabindex')).toBeNull()
      // Sanity: any <button> in the subtree must not have another <button>
      // ancestor (no button-in-button).
      const allButtons = container.querySelectorAll('button')
      for (const btn of allButtons) {
        expect(btn.parentElement?.closest('button')).toBeNull()
      }
    })

    // A link appended to a query's or an embed's text would turn it into text:
    // neither takes the page drop `EditableBlock` hands down.
    it.each([
      ['a query', '{{query type:tag expr:project}}'],
      ['an embed', '{{embed ((01HZ00000000000000000BLOCK))}}'],
    ])('%s takes no drop', (_kind, content) => {
      stubInvoke(mockedInvoke, {
        list_tags_by_prefix: () => [],
        run_advanced_query: () => ({
          rows: [],
          nextCursor: null,
          hasMore: false,
          totalCount: null,
        }),
        batch_resolve: () => [],
      })
      const onDragOver = vi.fn()
      const onDrop = vi.fn()
      const { container } = render(
        <StaticBlock
          blockId="B1"
          content={content}
          onFocus={vi.fn()}
          onDragOver={onDragOver}
          onDrop={onDrop}
        />,
      )
      const root = container.firstElementChild as HTMLElement

      fireEvent.dragOver(root)
      fireEvent.drop(root)

      expect(onDragOver).not.toHaveBeenCalled()
      expect(onDrop).not.toHaveBeenCalled()
    })

    it('query-block variant: clicking a non-interactive descendant calls onFocus', async () => {
      stubEmptyQuery()
      // The query block's inner subtree (QueryResult + QueryResultList) is
      // densely interactive — chevron toggle, edit pencil, result items, page
      // links — and each inner handler calls stopPropagation. Without the
      // capture-phase handler, a plain `.click()` on the block-static element
      // would land on a result item and never re-enter edit mode. This test
      // pins the capture-phase path (see handleQueryBlockClickCapture).
      const onFocus = vi.fn()
      const user = userEvent.setup()
      const { container } = render(
        <StaticBlock blockId="B1" content="{{query type:tag expr:project}}" onFocus={onFocus} />,
      )
      const outer = container.querySelector('[data-testid="block-static"]') as HTMLDivElement | null
      expect(outer).not.toBeNull()
      // Click on a non-interactive descendant (the query-result card
      // background, which renders even while results are still loading).
      const card = outer?.querySelector('[data-testid="query-result"]') as HTMLElement | null
      expect(card).not.toBeNull()
      if (card) await user.click(card)
      expect(onFocus).toHaveBeenCalledWith('B1')
    })

    it('query-block variant: a press on the header edits it, one on a result opens the result', async () => {
      const onFocus = vi.fn()
      const onNavigate = vi.fn()
      const user = userEvent.setup()
      stubInvoke(mockedInvoke, {
        list_tags_by_prefix: () => [],
        batch_resolve: () => [],
        run_advanced_query: () => ({
          rows: [makeBlockRow({ id: 'R1', content: 'A result', page_id: 'P1' })],
          nextCursor: null,
          hasMore: false,
          totalCount: 1,
        }),
      })
      const { container } = render(
        <StaticBlock
          blockId="B1"
          content="{{query type:tag expr:project}}"
          onFocus={onFocus}
          onNavigate={onNavigate}
        />,
      )
      await user.click(await screen.findByText('A result'))
      expect(onNavigate).toHaveBeenCalledWith('P1')
      expect(onFocus).not.toHaveBeenCalled()

      await user.click(screen.getByText('Blocks tagged with project'))
      expect(onFocus).toHaveBeenCalledWith('B1')
      expect(onNavigate).toHaveBeenCalledTimes(1)
      expect(await axe(container)).toHaveNoViolations()
    })

    it('query-block variant: clicking the chevron toggle does NOT call onFocus', async () => {
      stubEmptyQuery()
      // The capture handler must yield the click to real <button> / <a> /
      // [role="link"] targets so the chevron still toggles collapse (and so
      // the edit-pencil still opens the visual builder) without also kicking
      // the block into edit mode.
      const onFocus = vi.fn()
      const user = userEvent.setup()
      const { container } = render(
        <StaticBlock blockId="B1" content="{{query type:tag expr:project}}" onFocus={onFocus} />,
      )
      const chevron = container.querySelector(
        '[data-testid="query-result"] button',
      ) as HTMLButtonElement | null
      expect(chevron).not.toBeNull()
      if (chevron) await user.click(chevron)
      expect(onFocus).not.toHaveBeenCalled()
    })

    it('has no a11y violations with passive-container wrapper (plain content)', async () => {
      const { container } = render(
        <StaticBlock blockId="B1" content="Plain content" onFocus={vi.fn()} />,
      )
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // -- Attachment inline rendering --------------------------------------------

  describe('attachment rendering', () => {
    function makeAttachment(overrides: Partial<AttachmentRow> = {}): AttachmentRow {
      return {
        id: 'att-1',
        block_id: 'B1',
        filename: 'photo.png',
        mime_type: 'image/png',
        size_bytes: 1024,
        fs_path: '/path/to/photo.png',
        created_at: 1704067200000,
        ...overrides,
      }
    }

    it('renders image attachment as <img> from bytes', async () => {
      mockBatchAttachments([makeAttachment()])

      render(<BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />)

      // Image renders once the bytes resolve and the blob URL is created.
      const img = await screen.findByRole('img')
      expect(img).toBeInTheDocument()
      expect(img.getAttribute('alt')).toBe('photo.png')
      // A deferred picture holds a print up (`GatedImage`).
      expect(img.getAttribute('loading')).not.toBe('lazy')
      expect(img.getAttribute('src')).toMatch(/^blob:/)
      // Responsive cap — min(400px, 60vh) with auto width.
      // jsdom CSSOM drops the CSS min() function, so assert the inline style attr.
      const style = (img as HTMLElement).getAttribute('style') ?? ''
      expect(style).toContain('max-width: 100%')
      expect(style).toContain('max-height: min(400px, 60vh)')
      expect(style).toContain('object-fit: contain')
      expect(style).toContain('width: auto')
      expect(mockedReadAttachment).toHaveBeenCalledWith('att-1')
    })

    it('renders non-image attachment as file chip', () => {
      mockBatchAttachments([
        makeAttachment({
          id: 'att-2',
          filename: 'document.pdf',
          mime_type: 'application/pdf',
          size_bytes: 2048,
          fs_path: '/path/to/document.pdf',
        }),
      ])

      render(<BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />)

      expect(screen.getByText('document.pdf')).toBeInTheDocument()
      expect(screen.getByText('2.0 KB')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Open file document.pdf' })).toBeInTheDocument()
    })

    it('shows nothing when no attachments', () => {
      // Default mock returns empty attachments
      const { container } = render(
        <BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />,
      )

      expect(container.querySelector('[data-testid="attachment-section"]')).not.toBeInTheDocument()
    })

    it('leaves the empty block’s hint out where it holds a picture', () => {
      const empty = <StaticBlock blockId="B1" content="" onFocus={vi.fn()} />
      mockBatchAttachments([])
      const { container, rerender } = render(empty)
      expect(container.querySelector('.block-placeholder')).not.toBeNull()
      mockBatchAttachments([makeAttachment()])
      rerender(<StaticBlock blockId="B1" content="" onFocus={vi.fn(() => {})} />)
      expect(container.querySelector('.block-placeholder')).toBeNull()
    })

    it('shows nothing when attachments are loading', () => {
      mockBatchAttachments([], { loading: true })

      const { container } = render(
        <BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />,
      )

      expect(container.querySelector('[data-testid="attachment-section"]')).not.toBeInTheDocument()
    })

    it.each(['{{query type:tag expr:project}}', '{{embed ((01ARZ3NDEKTSV4RRFFQ69G5FAV))}}'])(
      'shows none under the results of %s, and those of an empty block',
      (content) => {
        mockBatchAttachments([makeAttachment({ filename: 'a.zip', mime_type: 'application/zip' })])
        const { rerender } = render(
          <BlockAttachments blockId="B1" content={content} rovingEditor={null} />,
        )
        expect(screen.queryByTestId('attachment-section')).toBeNull()
        rerender(<BlockAttachments blockId="B1" content="" rovingEditor={null} />)
        expect(screen.getByTestId('attachment-section')).toHaveTextContent('a.zip')
      },
    )

    it('leaves out the pictures the text draws, and only those', () => {
      mockBatchAttachments([
        makeAttachment({ id: 'IMG1', filename: 'drawn.png' }),
        makeAttachment({ id: 'IMG2', filename: 'linked.png' }),
        makeAttachment({ id: 'ZIP1', filename: 'a.zip', mime_type: 'application/zip' }),
      ])
      const text = '![a cat](attachment:IMG1) and [a link](attachment:IMG2)'
      const { rerender } = render(
        <BlockAttachments blockId="B1" content={text} rovingEditor={null} />,
      )

      const section = screen.getByTestId('attachment-section')
      expect(section).toHaveTextContent('a.zip')
      const pictures = section.firstElementChild
      expect(pictures?.children).toHaveLength(1)

      rerender(<BlockAttachments blockId="B1" content="no picture now" rovingEditor={null} />)
      expect(pictures?.children).toHaveLength(2)
    })

    it('keeps the attachments it has while the batch refetches them', () => {
      const pdf = makeAttachment({
        id: 'att-2',
        filename: 'document.pdf',
        mime_type: 'application/pdf',
        size_bytes: 2048,
        fs_path: '/path/to/document.pdf',
      })
      mockBatchAttachments([pdf])
      const { rerender } = render(
        <BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />,
      )
      const chip = screen.getByText('document.pdf')

      // Any attachment write anywhere refetches the whole batch.
      mockBatchAttachments([pdf], { loading: true })
      rerender(<BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />)

      expect(screen.getByText('document.pdf')).toBe(chip)
    })

    it('handles multiple attachments (mix of images and files)', async () => {
      mockBatchAttachments([
        makeAttachment({ id: 'att-1', filename: 'photo.png', mime_type: 'image/png' }),
        makeAttachment({
          id: 'att-2',
          filename: 'notes.txt',
          mime_type: 'text/plain',
          size_bytes: 512,
        }),
        makeAttachment({
          id: 'att-3',
          filename: 'archive.zip',
          mime_type: 'application/zip',
          size_bytes: 1048576,
        }),
      ])

      render(<BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />)

      // Image renders as <img> once its bytes resolve.
      const img = await screen.findByRole('img')
      expect(img.getAttribute('alt')).toBe('photo.png')

      // Non-image files render as chips
      expect(screen.getByText('notes.txt')).toBeInTheDocument()
      expect(screen.getByText('512 B')).toBeInTheDocument()
      expect(screen.getByText('archive.zip')).toBeInTheDocument()
      expect(screen.getByText('1.0 MB')).toBeInTheDocument()
    })

    it('shows an error placeholder when image bytes fail to load', async () => {
      mockedReadAttachment.mockRejectedValueOnce(new Error('read failed'))
      mockBatchAttachments([makeAttachment()])

      const { container } = render(
        <BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />,
      )

      // No <img>; the renderer surfaces an error state instead.
      expect(await screen.findByTestId('attachment-image-error')).toBeInTheDocument()
      expect(container.querySelector('img')).not.toBeInTheDocument()
    })

    it('renders text chip for text/plain attachment with FileText icon', () => {
      mockBatchAttachments([
        makeAttachment({
          id: 'att-txt',
          filename: 'readme.txt',
          mime_type: 'text/plain',
          size_bytes: 256,
        }),
      ])

      render(<BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />)

      expect(screen.getByText('readme.txt')).toBeInTheDocument()
      expect(screen.getByText('256 B')).toBeInTheDocument()
    })

    it('has no a11y violations with attachments', async () => {
      mockBatchAttachments([
        makeAttachment({
          id: 'att-pdf',
          filename: 'report.pdf',
          mime_type: 'application/pdf',
          size_bytes: 2048,
        }),
      ])

      const { container } = render(
        <BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />,
      )

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    it('has no a11y violations with image attachment (Tauri available)', async () => {
      ;(window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {}
      mockBatchAttachments([makeAttachment()])

      const { container } = render(
        <BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />,
      )

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // -- PDF viewer dialog gating ---------------------------------------
  //
  // The lazy PdfViewerDialog must NOT be mounted on a normal render — React.lazy
  // triggers the dynamic import (pulling in the pdfjs-dist chunk) the
  // moment the lazy component appears in the tree, regardless of its `open`
  // prop. StaticBlock gates it behind `pdfViewerOpen && <Dialog/>` so the chunk
  // only loads when the user actually opens a PDF attachment.

  describe('PDF viewer dialog gating', () => {
    function makePdfAttachment(overrides: Partial<AttachmentRow> = {}): AttachmentRow {
      return {
        id: 'pdf-att-1',
        block_id: 'B1',
        filename: 'report.pdf',
        mime_type: 'application/pdf',
        size_bytes: 2048,
        fs_path: '/path/to/report.pdf',
        created_at: 1704067200000,
        ...overrides,
      }
    }

    it('does not mount PdfViewerDialog when no PDF is open', () => {
      mockBatchAttachments([makePdfAttachment()])
      render(<BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />)

      // The chip is present, but the (lazy) dialog must NOT be in the tree.
      expect(screen.getByRole('button', { name: 'Open file report.pdf' })).toBeInTheDocument()
      expect(screen.queryByTestId('pdf-viewer-dialog')).not.toBeInTheDocument()
    })

    it('mounts PdfViewerDialog after a PDF attachment is clicked', async () => {
      const user = userEvent.setup()
      mockBatchAttachments([makePdfAttachment()])
      render(<BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />)

      // Not mounted before the click.
      expect(screen.queryByTestId('pdf-viewer-dialog')).not.toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Open file report.pdf' }))

      // Clicking reads the bytes over IPC, makes a blob URL, and flips
      // pdfViewerOpen → the gated lazy dialog mounts (open=true, right filename).
      const dialog = await screen.findByTestId('pdf-viewer-dialog')
      expect(dialog).toHaveAttribute('data-open', 'true')
      expect(dialog).toHaveTextContent('report.pdf')
    })
  })

  // -- Image resize controls ------------------------------------------

  describe('image resize controls', () => {
    function makeAttachment(overrides: Partial<AttachmentRow> = {}): AttachmentRow {
      return {
        id: 'att-resize-1',
        block_id: 'B1',
        filename: 'photo.png',
        mime_type: 'image/png',
        size_bytes: 1024,
        fs_path: '/path/to/photo.png',
        created_at: 1704067200000,
        ...overrides,
      }
    }

    function renderWithImage() {
      ;(window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {}
      mockBatchAttachments([makeAttachment()])
      return render(<BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />)
    }

    it('shows resize toolbar on image hover', async () => {
      const user = userEvent.setup()
      renderWithImage()

      // Wait for the image (and its resize wrapper) to render from bytes.
      const wrapper = await screen.findByTestId('image-resize-wrapper')

      // Toolbar should not be visible initially
      expect(screen.queryByTestId('image-resize-toolbar')).not.toBeInTheDocument()

      // Hover over the image wrapper
      await user.hover(wrapper)

      // Toolbar should appear
      expect(screen.getByTestId('image-resize-toolbar')).toBeInTheDocument()

      // All 4 buttons should be present
      expect(screen.getByTestId('image-resize-25')).toBeInTheDocument()
      expect(screen.getByTestId('image-resize-50')).toBeInTheDocument()
      expect(screen.getByTestId('image-resize-75')).toBeInTheDocument()
      expect(screen.getByTestId('image-resize-100')).toBeInTheDocument()
    })

    it('clicking Small calls setProperty with correct value', async () => {
      renderWithImage()

      const wrapper = await screen.findByTestId('image-resize-wrapper')
      fireEvent.pointerEnter(wrapper)

      const btn = screen.getByTestId('image-resize-25')
      fireEvent.click(btn)

      // setProperty should have been called with image_width = '25'
      // (via `ImageResizeToolbar`'s `commands.setProperty` call, #2927 phase 4)
      expect(mockedSetProperty).toHaveBeenCalledWith('B1', 'image_width', {
        value_text: '25',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      })
    })

    it('applies stored width from properties', async () => {
      ;(window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {}
      mockBatchAttachments([makeAttachment()])
      // Image properties come back in one batched call keyed by block id.
      mockedGetBatchProperties.mockResolvedValueOnce({
        B1: [
          {
            key: 'image_width',
            value_text: '50',
            value_num: null,
            value_date: null,
            value_ref: null,
            value_bool: null,
          },
        ],
      })

      const { container } = render(
        <BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />,
      )

      // Wait for the effect to resolve
      await vi.waitFor(() => {
        const wrapper = container.querySelector('[data-testid="image-resize-wrapper"]')
        expect(wrapper).not.toBeNull()
        expect((wrapper as HTMLElement).style.maxWidth).toBe('50%')
      })

      // Regression pin: the read goes through the single batched
      // command for the block, not three single-key getProperty round-trips.
      expect(mockedGetBatchProperties).toHaveBeenCalledWith(['B1'])
    })

    it('defaults to full width when no property is set', async () => {
      const { container } = renderWithImage()

      // Wait for effect
      await vi.waitFor(() => {
        const wrapper = container.querySelector('[data-testid="image-resize-wrapper"]')
        expect(wrapper).not.toBeNull()
        expect((wrapper as HTMLElement).style.maxWidth).toBe('100%')
      })
    })

    it('has no a11y violations with image resize controls visible', async () => {
      const user = userEvent.setup()
      const { container } = renderWithImage()

      const wrapper = await screen.findByTestId('image-resize-wrapper')
      await user.hover(wrapper)

      // Toolbar visible — run axe
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // -- BatchPropertiesProvider integration ----------------------------
  //
  // When a page-wide BatchPropertiesProvider is mounted (BlockTree), StaticBlock
  // reads image_width/alignment/caption from the shared batch instead of firing
  // its own single-block `getBatchProperties([blockId])` IPC (the N+1 the issue
  // eliminates). Outside a provider it falls back to that per-block call. The
  // provider refetches on the block:properties-changed event, so an edit still
  // re-syncs the rendered width/alignment/caption.

  describe('BatchPropertiesProvider integration (#2270)', () => {
    function makeImageAttachment(overrides: Partial<AttachmentRow> = {}): AttachmentRow {
      return {
        id: 'att-img-1',
        block_id: 'B1',
        filename: 'photo.png',
        mime_type: 'image/png',
        size_bytes: 1024,
        fs_path: '/path/to/photo.png',
        created_at: 1704067200000,
        ...overrides,
      }
    }

    it('reads image props from the provider and fires NO single-block getBatchProperties IPC', async () => {
      ;(window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {}
      mockBatchAttachments([makeImageAttachment()])
      // Provider carries width + caption for this block.
      mockBatchProperties([textProp('image_width', '50'), textProp('image_caption', 'Sunset')])

      const { container } = render(
        <BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />,
      )

      await vi.waitFor(() => {
        const wrapper = container.querySelector('[data-testid="image-resize-wrapper"]')
        expect(wrapper).not.toBeNull()
        expect((wrapper as HTMLElement).style.maxWidth).toBe('50%')
      })
      // Caption doubles as the image alt text — proves the caption
      // prop propagated from the provider value.
      const img = await screen.findByRole('img')
      expect(img.getAttribute('alt')).toBe('Sunset')

      // Regression pin: the per-block batch IPC must NOT fire when the
      // provider supplies the properties.
      expect(mockedGetBatchProperties).not.toHaveBeenCalled()
    })

    it.each([
      ['image_width', '50'],
      ['image_alignment', 'right'],
      ['image_caption', 'Sunset'],
    ])('keeps the copy of a picture the text draws where %s is set', (key, value) => {
      mockBatchAttachments([makeImageAttachment({ id: 'IMG1' })])
      mockBatchProperties([textProp(key, value)])

      render(
        <BlockAttachments blockId="B1" content="![a cat](attachment:IMG1)" rovingEditor={null} />,
      )

      expect(screen.getByTestId('attachment-section')).toBeInTheDocument()
    })

    it('keeps a file the text names as an image but cannot draw', () => {
      mockBatchAttachments([makeImageAttachment({ id: 'PDF1', mime_type: 'application/pdf' })])

      render(
        <BlockAttachments blockId="B1" content="![report](attachment:PDF1)" rovingEditor={null} />,
      )

      expect(screen.getByTestId('attachment-section')).toBeInTheDocument()
    })

    it('draws a picture the text draws once where only other properties are set', () => {
      mockBatchAttachments([makeImageAttachment({ id: 'IMG1' })])
      mockBatchProperties([textProp('shelf', 'left')])

      render(
        <BlockAttachments blockId="B1" content="![a cat](attachment:IMG1)" rovingEditor={null} />,
      )

      expect(screen.queryByTestId('attachment-section')).toBeNull()
    })

    it('falls back to the per-block getBatchProperties IPC when no provider is present', async () => {
      ;(window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {}
      // No provider (default beforeEach: useBatchPropertyRows → null).
      mockBatchAttachments([makeImageAttachment()])
      mockedGetBatchProperties.mockResolvedValueOnce({ B1: [textProp('image_width', '25')] })

      const { container } = render(
        <BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />,
      )

      await vi.waitFor(() => {
        const wrapper = container.querySelector('[data-testid="image-resize-wrapper"]')
        expect(wrapper).not.toBeNull()
        expect((wrapper as HTMLElement).style.maxWidth).toBe('25%')
      })
      // Fallback path fires exactly the single-block batched IPC.
      expect(mockedGetBatchProperties).toHaveBeenCalledWith(['B1'])
    })

    it('does not clobber state from the provider while the batch is (re)fetching', async () => {
      ;(window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {}
      mockBatchAttachments([makeImageAttachment()])
      // Provider is loading and has no rows yet → StaticBlock keeps defaults and
      // does NOT fall through to the per-block IPC (a provider IS present).
      mockBatchProperties(undefined, { loading: true })

      const { container } = render(
        <BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />,
      )

      await vi.waitFor(() => {
        const wrapper = container.querySelector('[data-testid="image-resize-wrapper"]')
        expect(wrapper).not.toBeNull()
        expect((wrapper as HTMLElement).style.maxWidth).toBe('100%')
      })
      expect(mockedGetBatchProperties).not.toHaveBeenCalled()
    })

    it('re-syncs width and caption when the provider batch refetches after a property edit', async () => {
      ;(window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {}
      mockBatchAttachments([makeImageAttachment()])
      // Initial batch: width 25, no caption.
      mockBatchProperties([textProp('image_width', '25')])

      const { container, rerender } = render(
        <BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />,
      )

      await vi.waitFor(() => {
        const wrapper = container.querySelector('[data-testid="image-resize-wrapper"]')
        expect((wrapper as HTMLElement).style.maxWidth).toBe('25%')
      })
      expect((await screen.findByRole('img')).getAttribute('alt')).toBe('photo.png')

      // Simulate the block:properties-changed refetch: the provider returns a
      // NEW context value (fresh identity) carrying the edited width + a caption
      // that arrived later.
      mockBatchProperties([textProp('image_width', '75'), textProp('image_caption', 'Golden hour')])
      rerender(<BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />)

      await vi.waitFor(() => {
        const wrapper = container.querySelector('[data-testid="image-resize-wrapper"]')
        expect((wrapper as HTMLElement).style.maxWidth).toBe('75%')
      })
      // A caption arriving later still propagates as an updated prop (alt text).
      expect((await screen.findByRole('img')).getAttribute('alt')).toBe('Golden hour')
      // Still no per-block IPC — everything came through the provider.
      expect(mockedGetBatchProperties).not.toHaveBeenCalled()
    })

    it.each(['left', 'right'])(
      'goes back to the defaults when the refetch no longer carries the properties, alignment %s',
      async (alignment) => {
        mockBatchAttachments([makeImageAttachment()])
        mockBatchProperties([
          textProp('image_width', '25'),
          textProp('image_alignment', alignment),
          textProp('image_caption', 'Sunset'),
        ])
        const { container, rerender } = render(
          <BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />,
        )
        const wrapper = () =>
          container.querySelector<HTMLElement>('[data-testid="image-resize-wrapper"]')
        expect((await screen.findByRole('img')).getAttribute('alt')).toBe('Sunset')
        expect(wrapper()?.style.maxWidth).toBe('25%')
        const section = screen.getByTestId('attachment-section')
        expect(section).toHaveAttribute('data-alignment', alignment)

        mockBatchProperties([])
        rerender(<BlockAttachments blockId="B1" content="Hello" rovingEditor={null} />)

        await vi.waitFor(() => {
          expect(wrapper()?.style.maxWidth).toBe('100%')
        })
        expect(screen.getByRole('img').getAttribute('alt')).toBe('photo.png')
        expect(section).toHaveAttribute('data-alignment', 'center')
      },
    )
  })

  // -- Block ref rendering (((ULID))) -----------------------------------------

  describe('block_ref rendering', () => {
    /** Helper: mock parse to return a doc containing a block_ref node. */
    function mockBlockRefDoc(refId: string) {
      mockedParse.mockReturnValueOnce({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'block_ref', attrs: { id: refId } }],
          },
        ],
      })
    }

    it('renders block_ref as chip with resolved content', () => {
      mockBlockRefDoc(REF_BLOCK)
      render(
        <TooltipProvider>
          <StaticBlock
            blockId="B1"
            content={`((${REF_BLOCK}))`}
            onFocus={vi.fn()}
            resolveBlockTitle={() => 'Referenced block content'}
          />
        </TooltipProvider>,
      )

      const chip = screen.getByTestId('block-ref-chip')
      expect(chip).toBeInTheDocument()
      expect(chip.textContent).toBe('Referenced block content')
      expect(chip.classList.contains('block-ref-chip')).toBe(true)
      // With no onNavigate wired the chip is inert (no pointer affordance).
      expect(chip.classList.contains('cursor-pointer')).toBe(false)
    })

    // The first-line/60-char cap moved to the resolve-store SEED
    // (`normalizeBlockRefTitle`, `@/lib/block-title`); the chip renderer no
    // longer re-derives or re-caps a first line itself, it renders whatever
    // `resolveBlockTitle` returns verbatim (production always calls it with
    // an already-seeded, already-capped value). A stubbed resolver that —
    // unlike production — returns raw multi-line content is no longer
    // truncated a second time at render.
    it('renders block_ref chip verbatim, without re-deriving/re-capping a first line itself', () => {
      const longContent =
        'This is a very long block of content that exceeds the sixty character limit for the chip label display\nSecond line here'
      mockBlockRefDoc(REF_BLOCK)
      render(
        <TooltipProvider>
          <StaticBlock
            blockId="B1"
            content={`((${REF_BLOCK}))`}
            onFocus={vi.fn()}
            resolveBlockTitle={() => longContent}
          />
        </TooltipProvider>,
      )

      const chip = screen.getByTestId('block-ref-chip')
      expect(chip.textContent).toBe(longContent)
    })

    it('renders fallback when resolveBlockTitle returns undefined', () => {
      mockBlockRefDoc(REF_BLOCK_2)
      render(
        <TooltipProvider>
          <StaticBlock blockId="B1" content={`((${REF_BLOCK_2}))`} onFocus={vi.fn()} />
        </TooltipProvider>,
      )

      const chip = screen.getByTestId('block-ref-chip')
      // Fallback: (( XXXXXXXX... ))
      expect(chip.textContent).toBe(`(( ${REF_BLOCK_2.slice(0, 8)}... ))`)
    })

    it('block_ref chip click navigates', async () => {
      const onFocus = vi.fn()
      const onNavigate = vi.fn()
      const user = userEvent.setup()
      mockBlockRefDoc(REF_BLOCK)
      render(
        <TooltipProvider>
          <StaticBlock
            blockId="B1"
            content={`((${REF_BLOCK}))`}
            onFocus={onFocus}
            onNavigate={onNavigate}
            resolveBlockTitle={() => 'Target content'}
          />
        </TooltipProvider>,
      )

      const chip = screen.getByTestId('block-ref-chip')
      await user.click(chip)
      expect(onNavigate).toHaveBeenCalledWith(REF_BLOCK)
      expect(onFocus).not.toHaveBeenCalled()
    })

    it('applies block-ref-deleted class for deleted block refs', () => {
      mockBlockRefDoc(REF_BLOCK)
      render(
        <TooltipProvider>
          <StaticBlock
            blockId="B1"
            content={`((${REF_BLOCK}))`}
            onFocus={vi.fn()}
            resolveBlockTitle={() => 'Deleted content'}
            resolveBlockStatus={() => 'deleted'}
          />
        </TooltipProvider>,
      )

      const chip = screen.getByTestId('block-ref-chip')
      expect(chip.classList.contains('block-ref-deleted')).toBe(true)
      expect(chip.classList.contains('block-ref-chip')).toBe(true)
    })
  })

  // -- Blockquote rendering ---------------------------------------------------

  describe('blockquote rendering', () => {
    /** Helper: mock parse to return a doc containing a blockquote node. */
    function mockBlockquoteDoc(content: any[]) {
      mockedParse.mockReturnValueOnce({
        type: 'doc',
        content: [
          {
            type: 'blockquote',
            content,
          },
        ],
      } as ReturnType<typeof parse>)
    }

    it('renders blockquote with a start-side border and muted text', () => {
      mockBlockquoteDoc([
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Quoted text' }],
        },
      ])

      const { container } = render(
        <StaticBlock blockId="B1" content="> Quoted text" onFocus={vi.fn()} />,
      )

      const bq = container.querySelector('blockquote') as HTMLElement
      expect(bq).not.toBeNull()
      expect(bq.classList.contains('border-s-[3px]')).toBe(true)
      expect(bq.classList.contains('border-border')).toBe(true)
      expect(bq.classList.contains('ps-4')).toBe(true)
      expect(bq.classList.contains('text-muted-foreground')).toBe(true)
      expect(bq.textContent).toContain('Quoted text')
    })

    it('renders nested content inside blockquote', () => {
      mockBlockquoteDoc([
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Normal ' },
            { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' text' },
          ],
        },
      ])

      const { container } = render(
        <StaticBlock blockId="B1" content="> Normal **bold** text" onFocus={vi.fn()} />,
      )

      const bq = container.querySelector('blockquote') as HTMLElement
      expect(bq).not.toBeNull()
      expect(bq.querySelector('p')).not.toBeNull()
      expect(bq.querySelector('strong')).not.toBeNull()
      expect(bq.textContent).toContain('Normal bold text')
    })

    it('blockquote axe a11y audit', async () => {
      mockBlockquoteDoc([
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Accessible quote' }],
        },
      ])

      const { container } = render(
        <StaticBlock blockId="B1" content="> Accessible quote" onFocus={vi.fn()} />,
      )

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // -- Error paths (invoke rejection) -------------------------------------------

  describe('error paths (invoke rejection)', () => {
    it('shows error when tag query invoke rejects', async () => {
      stubQueryRejection(new Error('Backend unavailable'))
      render(
        <StaticBlock blockId="B1" content="{{query type:tag expr:project}}" onFocus={vi.fn()} />,
      )
      expect(await screen.findByText('Backend unavailable')).toBeInTheDocument()
      // Block wrapper still in DOM
      expect(screen.getByTestId('block-static')).toBeInTheDocument()
    })

    it('shows error when property query invoke rejects', async () => {
      stubQueryRejection(new Error('Property lookup failed'))
      render(
        <StaticBlock
          blockId="B1"
          content="{{query type:property key:status value:done}}"
          onFocus={vi.fn()}
        />,
      )
      expect(await screen.findByText('Property lookup failed')).toBeInTheDocument()
    })

    it('shows error when backlinks query invoke rejects', async () => {
      stubQueryRejection(new Error('Backlinks fetch failed'))
      render(
        <StaticBlock
          blockId="B1"
          content={`{{query type:backlinks target:${BLOCK_ID}}}`}
          onFocus={vi.fn()}
        />,
      )
      expect(await screen.findByText('Backlinks fetch failed')).toBeInTheDocument()
    })

    it('shows error when filtered query invoke rejects', async () => {
      stubQueryRejection(new Error('Filter query broken'))
      render(
        <StaticBlock blockId="B1" content="{{query property:todo_state=TODO}}" onFocus={vi.fn()} />,
      )
      expect(await screen.findByText('Filter query broken')).toBeInTheDocument()
    })

    it('shows error when batchResolve rejects after successful query', async () => {
      // The tag query reroutes through the rich engine: list_tags_by_prefix →
      // run_advanced_query (succeeds) → batch_resolve (rejects).
      // `QueryResultRow` is an `ActiveBlockRow` (+ an optional score); the
      // `created_at` / `updated_at` this literal carried are not wire fields.
      stubInvoke(mockedInvoke, {
        list_tags_by_prefix: () => [],
        run_advanced_query: () => ({
          rows: [
            makeBlockRow({
              id: 'BLK_RES_1',
              parent_id: 'PARENT_1',
              page_id: 'PARENT_1',
              content: 'Result block',
              position: 0,
            }),
          ],
          nextCursor: null,
          hasMore: false,
          totalCount: null,
        }),
        batch_resolve: () => Promise.reject(new Error('Batch resolve failed')),
      })
      render(
        <StaticBlock blockId="B1" content="{{query type:tag expr:project}}" onFocus={vi.fn()} />,
      )
      expect(await screen.findByText('Batch resolve failed')).toBeInTheDocument()
    })

    it('shows generic fallback for non-Error rejection in query', async () => {
      stubQueryRejection('string error without Error wrapper')
      render(
        <StaticBlock blockId="B1" content="{{query type:tag expr:project}}" onFocus={vi.fn()} />,
      )
      expect(await screen.findByText('Query failed')).toBeInTheDocument()
    })

    it('query block remains clickable after invoke rejection', async () => {
      stubQueryRejection(new Error('Service down'))
      const onFocus = vi.fn()
      const user = userEvent.setup()
      render(<StaticBlock blockId="B1" content="{{query type:tag expr:test}}" onFocus={onFocus} />)
      await screen.findByText('Service down')
      await user.click(screen.getByTestId('block-static'))
      expect(onFocus).toHaveBeenCalledWith('B1')
    })

    it('has no a11y violations when query invoke fails', async () => {
      stubQueryRejection(new Error('Service unavailable'))
      const { container } = render(
        <StaticBlock blockId="B1" content="{{query type:tag expr:test}}" onFocus={vi.fn()} />,
      )
      await screen.findByText('Service unavailable')
      // Passive-container wrapper means QueryResult's inner
      // <button> is no longer nested inside an interactive role.
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  describe('callout blocks', () => {
    it('renders info callout with colored border and icon', () => {
      render(<StaticBlock blockId="B1" content="> [!INFO] important info" onFocus={vi.fn()} />)
      const callout = screen.getByTestId('callout-block')
      expect(callout).toBeInTheDocument()
      expect(callout).toHaveAttribute('data-callout-type', 'info')
      expect(callout.className).toContain('border-alert-info-border')
    })

    it('renders warning callout', () => {
      render(<StaticBlock blockId="B1" content="> [!WARNING] be careful" onFocus={vi.fn()} />)
      const callout = screen.getByTestId('callout-block')
      expect(callout).toHaveAttribute('data-callout-type', 'warning')
      expect(callout.className).toContain('border-alert-warning-border')
    })

    it('renders tip callout', () => {
      render(<StaticBlock blockId="B1" content="> [!TIP] helpful hint" onFocus={vi.fn()} />)
      const callout = screen.getByTestId('callout-block')
      expect(callout).toHaveAttribute('data-callout-type', 'tip')
      expect(callout.className).toContain('border-alert-tip-border')
    })

    it('renders error callout', () => {
      render(<StaticBlock blockId="B1" content="> [!ERROR] something broke" onFocus={vi.fn()} />)
      const callout = screen.getByTestId('callout-block')
      expect(callout).toHaveAttribute('data-callout-type', 'error')
      expect(callout.className).toContain('border-alert-error-border')
    })

    it('renders note callout', () => {
      render(<StaticBlock blockId="B1" content="> [!NOTE] take note" onFocus={vi.fn()} />)
      const callout = screen.getByTestId('callout-block')
      expect(callout).toHaveAttribute('data-callout-type', 'note')
      expect(callout.className).toContain('border-alert-note-border')
    })

    it('renders type label in callout header', () => {
      render(<StaticBlock blockId="B1" content="> [!INFO] some text" onFocus={vi.fn()} />)
      expect(screen.getByText('Info')).toBeInTheDocument()
    })

    it('renders type icon with aria-hidden', () => {
      render(<StaticBlock blockId="B1" content="> [!WARNING] watch out" onFocus={vi.fn()} />)
      // The icon is rendered with aria-hidden="true"
      const callout = screen.getByTestId('callout-block')
      const icon = callout.querySelector('[aria-hidden="true"]')
      expect(icon).toBeInTheDocument()
    })

    it('renders callout content below the header', () => {
      render(<StaticBlock blockId="B1" content="> [!TIP] my tip content" onFocus={vi.fn()} />)
      expect(screen.getByText('my tip content')).toBeInTheDocument()
    })

    it('default blockquote without callout renders normally', () => {
      render(<StaticBlock blockId="B1" content="> just a quote" onFocus={vi.fn()} />)
      const blockquote = screen.getByTestId('block-static').querySelector('blockquote')
      expect(blockquote).toBeInTheDocument()
      expect(blockquote).not.toHaveAttribute('data-callout-type')
      expect(screen.queryByTestId('callout-block')).not.toBeInTheDocument()
    })

    it('unknown callout type falls back to note styling', () => {
      render(<StaticBlock blockId="B1" content="> [!CUSTOM] custom type" onFocus={vi.fn()} />)
      const callout = screen.getByTestId('callout-block')
      expect(callout).toHaveAttribute('data-callout-type', 'custom')
      // Falls back to note config (gray border)
      expect(callout.className).toContain('border-alert-note-border')
    })

    it('has no a11y violations for callout blocks', async () => {
      const { container } = render(
        <StaticBlock blockId="B1" content="> [!INFO] accessible callout" onFocus={vi.fn()} />,
      )
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // -- Ordered list rendering -------------------------------------------------

  describe('ordered list rendering', () => {
    it('renders ordered list as <ol> with <li> children', () => {
      const { container } = render(
        <StaticBlock blockId="B1" content={'1. first\n2. second'} onFocus={vi.fn()} />,
      )
      const ol = container.querySelector('ol')
      expect(ol).toBeInTheDocument()
      const items = ol?.querySelectorAll('li')
      expect(items).toHaveLength(2)
      expect(items?.[0]?.textContent).toBe('first')
      expect(items?.[1]?.textContent).toBe('second')
    })

    it('renders ordered list with marks', () => {
      const { container } = render(
        <StaticBlock blockId="B1" content={'1. **bold item**\n2. *italic*'} onFocus={vi.fn()} />,
      )
      const ol = container.querySelector('ol')
      expect(ol).toBeInTheDocument()
      expect(ol?.querySelector('strong')?.textContent).toBe('bold item')
      expect(ol?.querySelector('em')?.textContent).toBe('italic')
    })

    it('renders single-item ordered list', () => {
      const { container } = render(
        <StaticBlock blockId="B1" content="1. only item" onFocus={vi.fn()} />,
      )
      const ol = container.querySelector('ol')
      expect(ol).toBeInTheDocument()
      expect(ol?.querySelectorAll('li')).toHaveLength(1)
    })

    it('has no a11y violations for ordered list', async () => {
      const { container } = render(
        <StaticBlock blockId="B1" content={'1. first\n2. second'} onFocus={vi.fn()} />,
      )
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // -- Horizontal rule rendering ----------------------------------------------

  describe('horizontal rule rendering', () => {
    it('renders horizontal rule as <hr>', () => {
      const { container } = render(<StaticBlock blockId="B1" content="---" onFocus={vi.fn()} />)
      const hr = container.querySelector('hr')
      expect(hr).toBeInTheDocument()
    })

    it('renders horizontal rule with data-testid', () => {
      render(<StaticBlock blockId="B1" content="---" onFocus={vi.fn()} />)
      expect(screen.getByTestId('horizontal-rule')).toBeInTheDocument()
    })

    it('renders horizontal rule between text blocks', () => {
      const { container } = render(
        <StaticBlock blockId="B1" content={'Before\n---\nAfter'} onFocus={vi.fn()} />,
      )
      expect(container.querySelector('hr')).toBeInTheDocument()
      expect(container.textContent).toContain('Before')
      expect(container.textContent).toContain('After')
    })

    it('has no a11y violations for horizontal rule', async () => {
      const { container } = render(
        <StaticBlock blockId="B1" content={'Before\n---\nAfter'} onFocus={vi.fn()} />,
      )
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // -- Mermaid code block rendering -------------------------------------------

  describe('mermaid code block rendering', () => {
    /** Helper: mock parse to return a codeBlock with language 'mermaid'. */
    function mockMermaidCodeBlock(code: string) {
      mockedParse.mockReturnValueOnce({
        type: 'doc',
        content: [
          {
            type: 'codeBlock',
            attrs: { language: 'mermaid' },
            content: [{ type: 'text', text: code }],
          },
        ],
      } as ReturnType<typeof parse>)
    }

    it('renders MermaidDiagram (lazy placeholder) for mermaid code blocks', () => {
      const mermaidCode = 'graph TD; A-->B;'
      mockMermaidCodeBlock(mermaidCode)

      const { container } = render(
        <StaticBlock
          blockId="B1"
          content={`\`\`\`mermaid\n${mermaidCode}\n\`\`\``}
          onFocus={vi.fn()}
        />,
      )

      // Should not render syntax-highlighted code block
      expect(container.querySelector('code.language-mermaid')).not.toBeInTheDocument()
      // Should render the Suspense fallback (loading state) or the MermaidDiagram
      const loadingOrDiagram =
        container.querySelector('[data-testid="mermaid-loading"]') ??
        container.querySelector('[data-testid="mermaid-diagram"]') ??
        container.querySelector('output')
      expect(loadingOrDiagram).toBeInTheDocument()
    })

    it('renders normal syntax highlighting for non-mermaid code blocks', () => {
      mockedParse.mockReturnValueOnce({
        type: 'doc',
        content: [
          {
            type: 'codeBlock',
            attrs: { language: 'javascript' },
            content: [{ type: 'text', text: 'const x = 1' }],
          },
        ],
      } as ReturnType<typeof parse>)

      const { container } = render(
        <StaticBlock blockId="B1" content={'```javascript\nconst x = 1\n```'} onFocus={vi.fn()} />,
      )

      const code = container.querySelector('code.language-javascript')
      expect(code).toBeInTheDocument()
      expect(code?.textContent).toContain('const')
    })

    it('has no a11y violations for mermaid code block', async () => {
      mockMermaidCodeBlock('graph TD; A-->B;')

      const { container } = render(
        <StaticBlock
          blockId="B1"
          content={'```mermaid\ngraph TD; A-->B;\n```'}
          onFocus={vi.fn()}
        />,
      )

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // The same-line list marker (bullet / computed ordinal), resolved
  // from ListMarkerContext by block id.
  describe('list marker', () => {
    it('renders no marker without a provider (plain block)', () => {
      render(<StaticBlock blockId="B1" content="plain" onFocus={vi.fn()} />)
      expect(screen.queryByTestId('list-marker')).toBeNull()
    })

    it('renders a bullet marker on the same line as the text', () => {
      render(
        <ListMarkerProvider value={{ styleOf: () => 'bullet', ordinalOf: () => undefined }}>
          <StaticBlock blockId="B1" content="buy milk" onFocus={vi.fn()} />
        </ListMarkerProvider>,
      )
      const marker = screen.getByTestId('list-marker')
      expect(marker).toHaveTextContent(BULLET_GLYPH)
      // Same container as the text ⇒ same line, not a split-off row.
      expect(marker.parentElement).toHaveTextContent('buy milk')
    })

    it('renders the computed ordinal for an ordered block', () => {
      render(
        <ListMarkerProvider value={{ styleOf: () => 'ordered', ordinalOf: () => 3 }}>
          <StaticBlock blockId="B1" content="third" onFocus={vi.fn()} />
        </ListMarkerProvider>,
      )
      expect(screen.getByTestId('list-marker')).toHaveTextContent('3.')
    })

    // A marker is only for a bullet or numbered block: a heading or a code
    // block carrying a style (an import, another device) shows none, while
    // the list block beside it keeps its own.
    it.each([
      ['heading', '# Title'],
      ['code block', '```\ncode\n```'],
    ])('renders no marker on a %s that carries a list style', (_kind, content) => {
      render(
        <ListMarkerProvider value={{ styleOf: () => 'bullet', ordinalOf: () => undefined }}>
          <StaticBlock blockId="B1" content={content} onFocus={vi.fn()} />
          <StaticBlock blockId="B2" content="item" onFocus={vi.fn()} />
        </ListMarkerProvider>,
      )
      const markers = screen.getAllByTestId('list-marker')
      expect(markers).toHaveLength(1)
      expect(markers[0]?.parentElement).toHaveAttribute('data-block-id', 'B2')
    })
  })
})
