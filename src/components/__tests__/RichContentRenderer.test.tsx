import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

vi.mock('@/lib/open-url', () => ({ openUrl: vi.fn() }))

const { openUrl } = await import('@/lib/open-url')
const mockedOpenUrl = vi.mocked(openUrl)

vi.mock('@/editor/markdown-serializer', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/editor/markdown-serializer')>()
  return { ...mod, parse: vi.fn(mod.parse) }
})

const { parse } = await import('@/editor/markdown-serializer')
const mockedParse = vi.mocked(parse)

import {
  CALLOUT_CONFIG,
  clearRichContentParseCache,
  renderRichContent,
} from '@/components/RichContentRenderer'
import { TooltipProvider } from '@/components/ui/tooltip'
import { t } from '@/lib/i18n'
import { setTagColor } from '@/lib/tag-colors'
import { useResolveStore } from '@/stores/resolve'

const BLOCK_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
const TAG_ID = '01CRZ3NDEKTSV4RRFFQ69G5FAV'
const REF_BLOCK = '01NRZ3NDEKTSV4RRFFQ69G5FAV'

describe('RichContentRenderer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Flush the module-level parse cache so a prior test's cached DocNode
    // doesn't suppress the mocked `parse` (which several tests drive with
    // `mockReturnValueOnce` / `mockImplementation`) — see #2193.
    clearRichContentParseCache()
  })

  // -- Plain text / paragraphs ------------------------------------------------

  it('returns null for empty string', () => {
    const result = renderRichContent('', {})
    expect(result).toBeNull()
  })

  it('renders plain text paragraph', () => {
    const { container } = render(renderRichContent('Hello world', {}))
    expect(container.textContent).toBe('Hello world')
  })

  // -- Marks: bold, italic, code ----------------------------------------------

  it('renders bold text with <strong>', () => {
    const { container } = render(renderRichContent('**bold text**', {}))
    const strong = container.querySelector('strong')
    expect(strong).toBeInTheDocument()
    expect(strong?.textContent).toBe('bold text')
  })

  it('renders italic text with <em>', () => {
    const { container } = render(renderRichContent('*italic text*', {}))
    const em = container.querySelector('em')
    expect(em).toBeInTheDocument()
    expect(em?.textContent).toBe('italic text')
  })

  it('renders code text with <code>', () => {
    const { container } = render(renderRichContent('`code text`', {}))
    const code = container.querySelector('code')
    expect(code).toBeInTheDocument()
    expect(code?.textContent).toBe('code text')
  })

  // -- Headings ---------------------------------------------------------------

  it('renders h1 heading', () => {
    const { container } = render(renderRichContent('# Main Title', {}))
    const h1 = container.querySelector('h1')
    expect(h1).toBeInTheDocument()
    expect(h1?.textContent).toBe('Main Title')
  })

  it('renders h2 through h6 heading levels', () => {
    for (let level = 2; level <= 6; level++) {
      const content = `${'#'.repeat(level)} Level ${level}`
      const { container, unmount } = render(renderRichContent(content, {}))
      const heading = container.querySelector(`h${level}`)
      expect(heading).toBeInTheDocument()
      expect(heading?.textContent).toBe(`Level ${level}`)
      unmount()
    }
  })

  // -- Code blocks with syntax highlighting -----------------------------------

  it('renders code block with pre and code elements', () => {
    const { container } = render(renderRichContent('```\nconst x = 1\n```', {}))
    const pre = container.querySelector('pre')
    expect(pre).toBeInTheDocument()
    const code = pre?.querySelector('code')
    expect(code?.textContent).toContain('const x = 1')
  })

  it('renders code block with language class', () => {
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

    const { container } = render(renderRichContent('```javascript\nconst x = 1\n```', {}))
    const code = container.querySelector('code.language-javascript')
    expect(code).toBeInTheDocument()
  })

  // -- Mermaid code blocks (lazy load) ----------------------------------------

  it('renders mermaid code block with Suspense fallback', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          attrs: { language: 'mermaid' },
          content: [{ type: 'text', text: 'graph TD; A-->B;' }],
        },
      ],
    } as ReturnType<typeof parse>)

    const { container } = render(renderRichContent('```mermaid\ngraph TD; A-->B;\n```', {}))
    // Should render Suspense fallback (loading state) or the MermaidDiagram
    const loadingOrDiagram =
      container.querySelector('output') ??
      container.querySelector('[data-testid="mermaid-diagram"]')
    expect(loadingOrDiagram).toBeInTheDocument()
  })

  // -- Blockquotes and callouts -----------------------------------------------

  it('renders plain blockquote', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Quoted text' }] }],
        },
      ],
    } as ReturnType<typeof parse>)

    const { container } = render(renderRichContent('> Quoted text', {}))
    const bq = container.querySelector('blockquote')
    expect(bq).toBeInTheDocument()
    expect(bq?.textContent).toContain('Quoted text')
  })

  it('renders info callout with correct styling', () => {
    render(renderRichContent('> [!INFO] important info', {}))
    const callout = screen.getByTestId('callout-block')
    expect(callout).toBeInTheDocument()
    expect(callout).toHaveAttribute('data-callout-type', 'info')
    expect(callout.className).toContain('border-alert-info-border')
  })

  it('renders warning callout', () => {
    render(renderRichContent('> [!WARNING] be careful', {}))
    const callout = screen.getByTestId('callout-block')
    expect(callout).toHaveAttribute('data-callout-type', 'warning')
  })

  it('renders tip callout', () => {
    render(renderRichContent('> [!TIP] helpful hint', {}))
    const callout = screen.getByTestId('callout-block')
    expect(callout).toHaveAttribute('data-callout-type', 'tip')
  })

  it('renders error callout', () => {
    render(renderRichContent('> [!ERROR] something broke', {}))
    const callout = screen.getByTestId('callout-block')
    expect(callout).toHaveAttribute('data-callout-type', 'error')
  })

  it('renders note callout', () => {
    render(renderRichContent('> [!NOTE] take note', {}))
    const callout = screen.getByTestId('callout-block')
    expect(callout).toHaveAttribute('data-callout-type', 'note')
  })

  it('exports CALLOUT_CONFIG with 5 types', () => {
    expect(Object.keys(CALLOUT_CONFIG)).toEqual(['info', 'warning', 'tip', 'error', 'note'])
  })

  // The parser accepts any `[!\w+]` as a callout type, but only the
  // five configured types have a `callout.<type>` i18n string. An unknown type
  // must fall back to the `note` label — never render the raw `callout.<type>`
  // key in the header.
  it('unknown callout type falls back to the note label (no raw i18n key) (#2275)', () => {
    const { container: unknownC } = render(renderRichContent('> [!frobnicate] mystery', {}))
    const unknownLabel = unknownC.querySelector(
      '[data-testid="callout-block"] div span',
    )?.textContent
    clearRichContentParseCache()
    const { container: noteC } = render(renderRichContent('> [!NOTE] take note', {}))
    const noteLabel = noteC.querySelector('[data-testid="callout-block"] div span')?.textContent

    // The unknown callout renders and adopts the note header label...
    expect(unknownLabel).toBeTruthy()
    expect(unknownLabel).toBe(noteLabel)
    // ...and never leaks the raw, untranslated callout type.
    expect(unknownLabel).not.toContain('frobnicate')
  })

  // -- Ordered lists ----------------------------------------------------------

  it('renders ordered list', () => {
    const { container } = render(renderRichContent('1. first\n2. second', {}))
    const ol = container.querySelector('ol')
    expect(ol).toBeInTheDocument()
    const items = ol?.querySelectorAll('li')
    expect(items).toHaveLength(2)
    expect(items?.[0]?.textContent).toBe('first')
    expect(items?.[1]?.textContent).toBe('second')
  })

  // -- Horizontal rules -------------------------------------------------------

  it('renders horizontal rule', () => {
    const { container } = render(renderRichContent('---', {}))
    const hr = container.querySelector('hr')
    expect(hr).toBeInTheDocument()
    expect(screen.getByTestId('horizontal-rule')).toBeInTheDocument()
  })

  // -- Tables (view-mode rendering) ------------------------------------

  it('renders a markdown table with header row and body cells', () => {
    // Regression: before #215 `renderBlock` had no `table` case, so this
    // returned an empty container — a table inserted in a block vanished
    // the moment the block lost focus.
    const md = '| Name | Age |\n| --- | --- |\n| Alice | 30 |\n| Bob | 25 |'
    const { container } = render(renderRichContent(md, {}))
    const table = container.querySelector('table')
    expect(table).toBeInTheDocument()

    const headers = container.querySelectorAll('thead th')
    expect(headers).toHaveLength(2)
    expect(headers[0]?.textContent).toBe('Name')
    expect(headers[1]?.textContent).toBe('Age')

    const bodyRows = container.querySelectorAll('tbody tr')
    expect(bodyRows).toHaveLength(2)
    const firstRowCells = bodyRows[0]?.querySelectorAll('td')
    expect(firstRowCells?.[0]?.textContent).toBe('Alice')
    expect(firstRowCells?.[1]?.textContent).toBe('30')
  })

  it('aligns every cell of a column as its delimiter cell says (#6277)', () => {
    const md = '| L | R | C | N |\n| :--- | ---: | :---: | --- |\n| 1 | 2 | 3 | 4 |'
    const { container } = render(renderRichContent(md, {}))
    const columns = (selector: string) =>
      Array.from(container.querySelectorAll(selector), (cell) =>
        ['text-left', 'text-right', 'text-center', 'text-start'].filter((c) =>
          cell.classList.contains(c),
        ),
      )
    // A header with no alignment starts where its column's text does.
    expect(columns('thead th')).toEqual([
      ['text-left'],
      ['text-right'],
      ['text-center'],
      ['text-start'],
    ])
    expect(columns('tbody td')).toEqual([['text-left'], ['text-right'], ['text-center'], []])
  })

  it('renders inline marks and tags inside table cells', () => {
    const md = `| Col |\n| --- |\n| **bold** #[${TAG_ID}] |`
    const { container } = render(
      renderRichContent(md, {
        resolveTagName: () => '#MyTag',
      }),
    )
    const cell = container.querySelector('tbody td')
    expect(cell?.querySelector('strong')?.textContent).toBe('bold')
    expect(screen.getByTestId('tag-ref-chip')).toBeInTheDocument()
  })

  // -- Inline tokens: tag_ref -------------------------------------------------

  it('renders tag_ref as chip', () => {
    const content = `#[${TAG_ID}]`
    render(
      renderRichContent(content, {
        resolveTagName: () => '#MyTag',
      }),
    )
    const chip = screen.getByTestId('tag-ref-chip')
    expect(chip).toBeInTheDocument()
    expect(chip.textContent).toBe('#MyTag')
  })

  it('renders deleted tag with tag-ref-deleted class', () => {
    const content = `#[${TAG_ID}]`
    render(
      renderRichContent(content, {
        resolveTagName: () => '#Dead',
        resolveTagStatus: () => 'deleted',
      }),
    )
    const chip = screen.getByTestId('tag-ref-chip')
    expect(chip.classList.contains('tag-ref-deleted')).toBe(true)
    expect(chip).toHaveAttribute('aria-label', '#Dead (deleted)')
  })

  describe('tag_ref colour', () => {
    beforeEach(() => {
      localStorage.removeItem('tag-colors')
    })

    it('paints the chip in its tag colour and repaints when the colour changes', () => {
      setTagColor(TAG_ID, 'accent-rose')
      render(renderRichContent(`#[${TAG_ID}]`, { resolveTagName: () => '#MyTag' }))
      const chip = screen.getByTestId('tag-ref-chip')
      expect(chip.style.getPropertyValue('--tag-color')).toBe(
        'var(--accent-rose, var(--accent-current))',
      )

      act(() => setTagColor(TAG_ID, 'accent-blue'))
      expect(chip.style.getPropertyValue('--tag-color')).toBe(
        'var(--accent-blue, var(--accent-current))',
      )
    })

    it('paints a legacy hex in the accent token it migrates to (#1099)', () => {
      localStorage.setItem('tag-colors', JSON.stringify({ [TAG_ID]: '#ef4444' }))
      render(renderRichContent(`#[${TAG_ID}]`, { resolveTagName: () => '#MyTag' }))
      expect(screen.getByTestId('tag-ref-chip').style.getPropertyValue('--tag-color')).toBe(
        'var(--accent-rose, var(--accent-current))',
      )
    })

    describe('from the synced `color` property (#6544)', () => {
      afterEach(() => {
        useResolveStore.setState({ tagColors: {} })
      })

      it('paints the synced colour over the local one and repaints when it syncs again', () => {
        setTagColor(TAG_ID, 'accent-rose')
        useResolveStore.setState({ tagColors: { [TAG_ID]: 'accent-blue' } })
        render(renderRichContent(`#[${TAG_ID}]`, { resolveTagName: () => '#MyTag' }))
        const chip = screen.getByTestId('tag-ref-chip')
        expect(chip.style.getPropertyValue('--tag-color')).toBe(
          'var(--accent-blue, var(--accent-current))',
        )

        act(() => useResolveStore.setState({ tagColors: { [TAG_ID]: 'accent-violet' } }))
        expect(chip.style.getPropertyValue('--tag-color')).toBe(
          'var(--accent-violet, var(--accent-current))',
        )
      })

      it('paints the local colour of a tag with no synced one', () => {
        setTagColor(TAG_ID, 'accent-rose')
        useResolveStore.setState({ tagColors: { '01XRZ3NDEKTSV4RRFFQ69G5FAV': 'accent-blue' } })
        render(renderRichContent(`#[${TAG_ID}]`, { resolveTagName: () => '#MyTag' }))
        expect(screen.getByTestId('tag-ref-chip').style.getPropertyValue('--tag-color')).toBe(
          'var(--accent-rose, var(--accent-current))',
        )
      })
    })

    it('leaves the chip of an uncoloured tag unstyled', () => {
      setTagColor('01XRZ3NDEKTSV4RRFFQ69G5FAV', 'accent-rose')
      render(renderRichContent(`#[${TAG_ID}]`, { resolveTagName: () => '#MyTag' }))
      expect(screen.getByTestId('tag-ref-chip')).not.toHaveAttribute('style')
    })
  })

  // -- Inline tokens: block_link ----------------------------------------------

  it('renders block_link as chip', () => {
    const content = `[[${BLOCK_ID}]]`
    render(
      renderRichContent(content, {
        resolveBlockTitle: () => 'My Page',
      }),
    )
    const chip = screen.getByTestId('block-link-chip')
    expect(chip).toBeInTheDocument()
    expect(chip.textContent).toBe('My Page')
  })

  it('a labelled block_link shows its label and keeps the title as tooltip (#5160 D9)', () => {
    render(
      renderRichContent(`[[${BLOCK_ID}|the plan]]`, {
        resolveBlockTitle: () => 'Team/My Page',
      }),
    )
    const chip = screen.getByTestId('block-link-chip')
    expect(chip.textContent).toBe('the plan')
    expect(chip).toHaveAttribute('title', 'Team/My Page')
  })

  it('a block_link showing a namespaced leaf keeps the full title on hover (#6895)', () => {
    render(renderRichContent(`[[${BLOCK_ID}]]`, { resolveBlockTitle: () => 'Team/My Page' }))
    const chip = screen.getByTestId('block-link-chip')
    expect(chip.textContent).toBe('My Page')
    expect(chip).toHaveAttribute('title', 'Team/My Page')
  })

  it('a block_link showing its full title carries no title (#6895)', () => {
    render(renderRichContent(`[[${BLOCK_ID}]]`, { resolveBlockTitle: () => 'My Page' }))
    const chip = screen.getByTestId('block-link-chip')
    expect(chip.textContent).toBe('My Page')
    expect(chip).not.toHaveAttribute('title')
  })

  it('block_link click calls onNavigate', async () => {
    const onNavigate = vi.fn()
    const user = userEvent.setup()
    const content = `[[${BLOCK_ID}]]`
    render(
      renderRichContent(content, {
        interactive: true,
        onNavigate,
        resolveBlockTitle: () => 'My Page',
      }),
    )
    await user.click(screen.getByTestId('block-link-chip'))
    expect(onNavigate).toHaveBeenCalledWith(BLOCK_ID)
  })

  it('renders deleted block_link with block-link-deleted class', () => {
    const content = `[[${BLOCK_ID}]]`
    render(
      renderRichContent(content, {
        resolveBlockTitle: () => 'Dead Page',
        resolveBlockStatus: () => 'deleted',
      }),
    )
    const chip = screen.getByTestId('block-link-chip')
    expect(chip.classList.contains('block-link-deleted')).toBe(true)
    expect(chip).toHaveAttribute('aria-label', 'Dead Page (deleted)')
  })

  describe('broken block_link where the content can be edited (#5736)', () => {
    const OTHER_ID = '01BRZ3NDEKTSV4RRFFQ69G5FAV'

    function renderEditable(
      content: string,
      onRemoveBrokenLink: (next: string) => void,
      status: (id: string) => 'active' | 'deleted' = () => 'deleted',
      onNavigate: (id: string) => void = vi.fn(),
    ) {
      return render(
        renderRichContent(content, {
          interactive: true,
          onNavigate,
          onRemoveBrokenLink,
          resolveBlockTitle: (id) => (id === BLOCK_ID ? 'Dead Page' : 'Other Page'),
          resolveBlockStatus: status,
        }),
      )
    }

    const chipName = `Dead Page ${t('editor.brokenLinkState')}`

    /** Open the chip's popover and press its Remove. */
    async function removeVia(user: ReturnType<typeof userEvent.setup>, chip: HTMLElement) {
      await user.click(chip)
      await user.click(await screen.findByRole('button', { name: t('editor.brokenLinkRemove') }))
    }

    it('is a button that a tap opens to explain it, removing nothing (#6895)', async () => {
      const onRemoveBrokenLink = vi.fn()
      const user = userEvent.setup()
      renderEditable(`[[${BLOCK_ID}]]`, onRemoveBrokenLink)
      const chip = screen.getByRole('button', { name: chipName })
      expect(chip).toHaveAttribute('data-testid', 'block-link-chip')
      expect(chip.classList.contains('block-link-deleted')).toBe(true)

      await user.click(chip)

      expect(await screen.findByRole('dialog', { name: chipName })).toHaveTextContent(
        t('editor.brokenLinkExplanation'),
      )
      expect(onRemoveBrokenLink).not.toHaveBeenCalled()
    })

    it('has no a11y violations with the chip open', async () => {
      const user = userEvent.setup()
      renderEditable(`[[${BLOCK_ID}]]`, vi.fn())
      await user.click(screen.getByRole('button', { name: chipName }))
      expect(await axe(await screen.findByRole('dialog', { name: chipName }))).toHaveNoViolations()
    })

    it('a press on the chip or in its popover stays out of the block around it', async () => {
      const onBlockClick = vi.fn()
      const user = userEvent.setup()
      render(
        // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- stands in for the static block's click-to-edit surface
        <div onClick={onBlockClick}>
          {renderRichContent(`[[${BLOCK_ID}]]`, {
            interactive: true,
            onRemoveBrokenLink: vi.fn(),
            resolveBlockTitle: () => 'Dead Page',
            resolveBlockStatus: () => 'deleted',
          })}
        </div>,
      )
      await user.click(screen.getByRole('button', { name: chipName }))
      await user.click(await screen.findByRole('dialog', { name: chipName }))
      expect(onBlockClick).not.toHaveBeenCalled()
    })

    it('Remove hands back the content without exactly that link, and closes', async () => {
      const onRemoveBrokenLink = vi.fn()
      const user = userEvent.setup()
      renderEditable(`a [[${BLOCK_ID}]] b [[${OTHER_ID}]] c`, onRemoveBrokenLink)
      await removeVia(user, screen.getAllByTestId('block-link-chip')[1] as HTMLElement)
      expect(onRemoveBrokenLink).toHaveBeenCalledExactlyOnceWith(`a [[${BLOCK_ID}]] b  c`)
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      })
    })

    it('keeps a labelled link’s label as text, and empties a block that held only the link', async () => {
      const onRemoveBrokenLink = vi.fn()
      const user = userEvent.setup()
      const { unmount } = renderEditable(`see [[${BLOCK_ID}|the plan]] here`, onRemoveBrokenLink)
      await removeVia(user, screen.getByTestId('block-link-chip'))
      expect(onRemoveBrokenLink).toHaveBeenLastCalledWith('see the plan here')
      unmount()
      renderEditable(`[[${BLOCK_ID}]]`, onRemoveBrokenLink)
      await removeVia(user, screen.getByTestId('block-link-chip'))
      expect(onRemoveBrokenLink).toHaveBeenLastCalledWith('')
    })

    it('Enter on the focused chip opens it, and Enter on Remove removes it', async () => {
      const onRemoveBrokenLink = vi.fn()
      const user = userEvent.setup()
      renderEditable(`x [[${BLOCK_ID}]]`, onRemoveBrokenLink)
      await user.tab()
      expect(screen.getByTestId('block-link-chip')).toHaveFocus()
      await user.keyboard('{Enter}')
      await screen.findByRole('dialog', { name: chipName })
      expect(onRemoveBrokenLink).not.toHaveBeenCalled()
      screen.getByRole('button', { name: t('editor.brokenLinkRemove') }).focus()
      await user.keyboard('{Enter}')
      expect(onRemoveBrokenLink).toHaveBeenCalledExactlyOnceWith('x ')
    })

    it('a resolvable chip still navigates and removes nothing', async () => {
      const onRemoveBrokenLink = vi.fn()
      const onNavigate = vi.fn()
      const user = userEvent.setup()
      renderEditable(`[[${BLOCK_ID}]]`, onRemoveBrokenLink, () => 'active', onNavigate)
      await user.click(screen.getByRole('link', { name: 'Dead Page' }))
      expect(onNavigate).toHaveBeenCalledExactlyOnceWith(BLOCK_ID)
      expect(onRemoveBrokenLink).not.toHaveBeenCalled()
    })

    it('has no a11y violations', async () => {
      const { container } = renderEditable(`see [[${BLOCK_ID}]] here`, vi.fn())
      expect(await axe(container)).toHaveNoViolations()
    })
  })

  // -- Inline tokens: block_ref -----------------------------------------------

  // #4228 removed the Radix tooltip that used to wrap this chip (it renders
  // the same string the chip does now — see `renderBlockRef`); the reveal for
  // a `max-width`-clipped title is a native `title=`, asserted in
  // `@/components/RichContentRenderer/marks/__tests__/blockRef.test.tsx`.
  it('renders block_ref as a chip carrying the resolved title', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'block_ref', attrs: { id: REF_BLOCK } }],
        },
      ],
    })
    render(
      <TooltipProvider>
        {renderRichContent(`((${REF_BLOCK}))`, {
          resolveBlockTitle: () => 'Referenced content',
        })}
      </TooltipProvider>,
    )
    const chip = screen.getByTestId('block-ref-chip')
    expect(chip).toBeInTheDocument()
    expect(chip.textContent).toBe('Referenced content')
  })

  it('renders deleted block_ref with block-ref-deleted class', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'block_ref', attrs: { id: REF_BLOCK } }],
        },
      ],
    })
    render(
      <TooltipProvider>
        {renderRichContent(`((${REF_BLOCK}))`, {
          resolveBlockTitle: () => 'Deleted ref',
          resolveBlockStatus: () => 'deleted',
        })}
      </TooltipProvider>,
    )
    const chip = screen.getByTestId('block-ref-chip')
    expect(chip.classList.contains('block-ref-deleted')).toBe(true)
  })

  // -- Inline tokens: external_link -------------------------------------------

  it('renders external link with data-href', () => {
    const { container } = render(renderRichContent('[click here](https://example.com)', {}))
    const link = container.querySelector('span.external-link')
    expect(link).not.toBeNull()
    expect(link).toHaveClass('focus-ring-visible')
    expect(link?.getAttribute('data-href')).toBe('https://example.com')
    expect(link?.textContent).toContain('click here')
  })

  it('keeps the arrow icon outside text marks on a marked link (#1737)', () => {
    // A link that also carries strike + code marks: the marks must wrap the
    // visible label only, not the arrow icon — otherwise strike crosses the
    // icon and code monospaces it.
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'click here',
              marks: [
                { type: 'link', attrs: { href: 'https://example.com' } },
                { type: 'strike' },
                { type: 'code' },
              ],
            },
          ],
        },
      ],
    })
    const { container } = render(renderRichContent('[click here](https://example.com)', {}))
    const link = container.querySelector('span.external-link')
    expect(link).not.toBeNull()

    // The mark elements wrap the label.
    const struck = link?.querySelector('s')
    const code = link?.querySelector('code')
    expect(struck).not.toBeNull()
    expect(code).not.toBeNull()
    expect(struck?.textContent).toBe('click here')
    expect(code?.textContent).toBe('click here')

    // The icon lives on the link, OUTSIDE every mark element; the name says it opens a tab.
    const icon = link?.querySelector('[aria-hidden="true"]')
    expect(link).toHaveAccessibleName('click here (opens in new tab)')
    expect(icon?.tagName.toLowerCase()).toBe('svg')
    expect(struck?.contains(icon ?? null)).toBe(false)
    expect(code?.contains(icon ?? null)).toBe(false)
  })

  it('renders a blocked-scheme link href as plain text, not an openUrl sink (XSS hardening)', () => {
    // A javascript:/data: href can reach stored content via markdown import or
    // peer sync, bypassing input-time validation. The render sink must not turn
    // it into a clickable element that calls openUrl.
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'click me',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(document.cookie)' } }],
            },
          ],
        },
      ],
    })
    const { container } = render(renderRichContent('[click me](javascript:alert(1))', {}))
    expect(container.querySelector('span.external-link')).toBeNull()
    expect(container.textContent).toContain('click me')
  })

  // -- Inline tokens: hardBreak -----------------------------------------------

  // A line break inside a block is shown as a break at rest.
  it('renders hardBreak as a visible line break', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'before' },
            { type: 'hardBreak' },
            { type: 'text', text: 'after' },
          ],
        },
      ],
    })
    const { container } = render(renderRichContent('before\nafter', {}))
    expect(container.querySelectorAll('br')).toHaveLength(1)
    expect(container.textContent).toBe('beforeafter')
  })

  // -- Interactive mode -------------------------------------------------------

  it('adds tabIndex and role to clickable elements in interactive mode', () => {
    const content = `[[${BLOCK_ID}]]`
    render(
      renderRichContent(content, {
        interactive: true,
        onNavigate: () => {},
        resolveBlockTitle: () => 'Page',
      }),
    )
    const chip = screen.getByTestId('block-link-chip')
    expect(chip).toHaveAttribute('tabindex', '0')
    expect(chip).toHaveAttribute('role', 'link')
  })

  it('tag_ref gets tabIndex in interactive mode', () => {
    const content = `#[${TAG_ID}]`
    render(
      renderRichContent(content, {
        interactive: true,
        resolveTagName: () => '#Tag',
      }),
    )
    const chip = screen.getByTestId('tag-ref-chip')
    expect(chip).toHaveAttribute('tabindex', '0')
  })

  // -- Tag ref click behaviour ---------------------------------------

  describe('tag_ref click activation', () => {
    it('click fires onTagClick with the tag ULID when interactive', async () => {
      const onTagClick = vi.fn()
      const user = userEvent.setup()
      render(
        renderRichContent(`#[${TAG_ID}]`, {
          interactive: true,
          onTagClick,
          resolveTagName: () => '#MyTag',
        }),
      )
      await user.click(screen.getByTestId('tag-ref-chip'))
      expect(onTagClick).toHaveBeenCalledTimes(1)
      expect(onTagClick).toHaveBeenCalledWith(TAG_ID)
    })

    it('Enter key activates onTagClick when interactive', async () => {
      const onTagClick = vi.fn()
      const user = userEvent.setup()
      render(
        renderRichContent(`#[${TAG_ID}]`, {
          interactive: true,
          onTagClick,
          resolveTagName: () => '#MyTag',
        }),
      )
      const chip = screen.getByTestId('tag-ref-chip')
      chip.focus()
      await user.keyboard('{Enter}')
      expect(onTagClick).toHaveBeenCalledTimes(1)
      expect(onTagClick).toHaveBeenCalledWith(TAG_ID)
    })

    it('Space key activates onTagClick when interactive', async () => {
      const onTagClick = vi.fn()
      const user = userEvent.setup()
      render(
        renderRichContent(`#[${TAG_ID}]`, {
          interactive: true,
          onTagClick,
          resolveTagName: () => '#MyTag',
        }),
      )
      const chip = screen.getByTestId('tag-ref-chip')
      chip.focus()
      await user.keyboard(' ')
      expect(onTagClick).toHaveBeenCalledTimes(1)
    })

    it('other keys do not fire onTagClick', async () => {
      const onTagClick = vi.fn()
      const user = userEvent.setup()
      render(
        renderRichContent(`#[${TAG_ID}]`, {
          interactive: true,
          onTagClick,
          resolveTagName: () => '#MyTag',
        }),
      )
      const chip = screen.getByTestId('tag-ref-chip')
      chip.focus()
      await user.keyboard('a')
      expect(onTagClick).not.toHaveBeenCalled()
    })

    it('clickable chip has role=link, tabIndex=0, and cursor-pointer', () => {
      render(
        renderRichContent(`#[${TAG_ID}]`, {
          interactive: true,
          onTagClick: () => {},
          resolveTagName: () => '#Tag',
        }),
      )
      const chip = screen.getByTestId('tag-ref-chip')
      expect(chip).toHaveAttribute('role', 'link')
      expect(chip).toHaveAttribute('tabindex', '0')
      expect(chip.classList.contains('cursor-pointer')).toBe(true)
    })

    it('fires handler even when the tag is deleted', async () => {
      const onTagClick = vi.fn()
      const user = userEvent.setup()
      render(
        renderRichContent(`#[${TAG_ID}]`, {
          interactive: true,
          onTagClick,
          resolveTagName: () => '#Dead',
          resolveTagStatus: () => 'deleted',
        }),
      )
      const chip = screen.getByTestId('tag-ref-chip')
      expect(chip.classList.contains('tag-ref-deleted')).toBe(true)
      await user.click(chip)
      expect(onTagClick).toHaveBeenCalledWith(TAG_ID)
    })

    it('no handler registered without interactive=true (even with onTagClick)', async () => {
      const onTagClick = vi.fn()
      const user = userEvent.setup()
      render(
        renderRichContent(`#[${TAG_ID}]`, {
          onTagClick,
          resolveTagName: () => '#Tag',
        }),
      )
      const chip = screen.getByTestId('tag-ref-chip')
      expect(chip).not.toHaveAttribute('role')
      expect(chip).not.toHaveAttribute('tabindex')
      expect(chip.classList.contains('cursor-pointer')).toBe(false)
      await user.click(chip)
      expect(onTagClick).not.toHaveBeenCalled()
    })

    it('no handler registered without onTagClick (even with interactive=true)', async () => {
      const user = userEvent.setup()
      render(
        renderRichContent(`#[${TAG_ID}]`, {
          interactive: true,
          resolveTagName: () => '#Tag',
        }),
      )
      const chip = screen.getByTestId('tag-ref-chip')
      expect(chip).not.toHaveAttribute('role')
      // Inert interactive surface still exposes tabIndex for focus parity.
      expect(chip).toHaveAttribute('tabindex', '0')
      expect(chip.classList.contains('cursor-pointer')).toBe(false)
      // Pointer click does not throw and does not fire anything observable.
      await user.click(chip)
    })

    it('has no a11y violations for an interactive clickable chip', async () => {
      const { container } = render(
        renderRichContent(`#[${TAG_ID}]`, {
          interactive: true,
          onTagClick: () => {},
          resolveTagName: () => '#Tag',
        }),
      )
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // -- a11y -------------------------------------------------------------------

  it('has no a11y violations with plain content', async () => {
    const { container } = render(renderRichContent('Simple text', {}))
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations with mixed content', async () => {
    const { container } = render(
      renderRichContent(`See [[${BLOCK_ID}]] and #[${TAG_ID}]`, {
        resolveBlockTitle: () => 'Page',
        resolveTagName: () => '#Tag',
      }),
    )
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations with heading and code block', async () => {
    const { container } = render(renderRichContent('# Title\n```\ncode\n```', {}))
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // -- External link behaviour ------------------------------------------------

  it('external link click calls openUrl and stops propagation', async () => {
    const user = userEvent.setup()
    const { container } = render(renderRichContent('[click](https://example.com)', {}))
    const link = container.querySelector('span.external-link')
    expect(link).not.toBeNull()
    if (link) await user.click(link)
    expect(mockedOpenUrl).toHaveBeenCalledTimes(1)
    expect(mockedOpenUrl).toHaveBeenCalledWith('https://example.com')
  })

  it('external link Enter key triggers openUrl (interactive mode)', async () => {
    const user = userEvent.setup()
    render(renderRichContent('[click](https://example.com)', { interactive: true }))
    const link = screen.getByTestId('external-link')
    link.focus()
    await user.keyboard('{Enter}')
    expect(mockedOpenUrl).toHaveBeenCalledTimes(1)
    expect(mockedOpenUrl).toHaveBeenCalledWith('https://example.com')
  })

  it('external link Space key triggers openUrl (interactive mode)', async () => {
    const user = userEvent.setup()
    render(renderRichContent('[click](https://example.com)', { interactive: true }))
    const link = screen.getByTestId('external-link')
    link.focus()
    await user.keyboard(' ')
    expect(mockedOpenUrl).toHaveBeenCalledTimes(1)
  })

  it('external link other keys do not trigger openUrl', async () => {
    const user = userEvent.setup()
    render(renderRichContent('[click](https://example.com)', { interactive: true }))
    const link = screen.getByTestId('external-link')
    link.focus()
    await user.keyboard('a')
    expect(mockedOpenUrl).not.toHaveBeenCalled()
  })

  it('external link has role=link for screen readers', () => {
    render(renderRichContent('[click](https://example.com)', {}))
    const link = screen.getByTestId('external-link')
    expect(link).toHaveAttribute('role', 'link')
  })

  it('interactive external link gets tabIndex=0', () => {
    render(renderRichContent('[click](https://example.com)', { interactive: true }))
    const link = screen.getByTestId('external-link')
    expect(link).toHaveAttribute('tabindex', '0')
  })

  it('non-interactive external link has no tabIndex', () => {
    render(renderRichContent('[click](https://example.com)', {}))
    const link = screen.getByTestId('external-link')
    expect(link).not.toHaveAttribute('tabindex')
  })

  // -- Same-page anchor links -------------------------------------------------

  it('scrolls to the heading a `#slug` link names, without opening it', async () => {
    const user = userEvent.setup()
    const scrollIntoView = vi
      .spyOn(Element.prototype, 'scrollIntoView')
      .mockImplementation(() => {})
    onTestFinished(() => scrollIntoView.mockRestore())
    render(
      <div data-anchor-scope>
        {renderRichContent('[Action items](#action-items)\n\n## Action items', {
          paragraphs: true,
        })}
      </div>,
    )

    const link = screen.getByRole('link', { name: 'Action items' })
    expect(link).toHaveClass('anchor-link', 'focus-ring-visible')
    expect(link).not.toHaveTextContent(t('link.opensInNewTab'))
    await user.click(link)

    expect(scrollIntoView.mock.contexts).toEqual([screen.getByRole('heading', { level: 2 })])
    expect(mockedOpenUrl).not.toHaveBeenCalled()
  })

  // -- Block link keyboard interactions ---------------------------------------

  it('block_link Enter key triggers onNavigate', async () => {
    const onNavigate = vi.fn()
    const user = userEvent.setup()
    render(
      renderRichContent(`[[${BLOCK_ID}]]`, {
        onNavigate,
        interactive: true,
        resolveBlockTitle: () => 'Page',
      }),
    )
    const chip = screen.getByTestId('block-link-chip')
    chip.focus()
    await user.keyboard('{Enter}')
    expect(onNavigate).toHaveBeenCalledTimes(1)
    expect(onNavigate).toHaveBeenCalledWith(BLOCK_ID)
  })

  it('block_link Space key triggers onNavigate', async () => {
    const onNavigate = vi.fn()
    const user = userEvent.setup()
    render(
      renderRichContent(`[[${BLOCK_ID}]]`, {
        onNavigate,
        interactive: true,
        resolveBlockTitle: () => 'Page',
      }),
    )
    const chip = screen.getByTestId('block-link-chip')
    chip.focus()
    await user.keyboard(' ')
    expect(onNavigate).toHaveBeenCalledTimes(1)
  })

  it('block_link click without onNavigate is inert (no crash)', async () => {
    const user = userEvent.setup()
    render(renderRichContent(`[[${BLOCK_ID}]]`, { resolveBlockTitle: () => 'Page' }))
    await user.click(screen.getByTestId('block-link-chip'))
    // No-op: just verify nothing throws
    expect(screen.getByTestId('block-link-chip')).toBeInTheDocument()
  })

  // -- block_link interactivity gating (unified chip policy) ------------------
  // Mirrors the tag_ref policy describe block: a block_link is only interactive
  // when clickable (onNavigate AND interactive). Otherwise it is fully inert;
  // interactive-without-handler gets tabIndex focus parity only.
  describe('block_link interactivity gating', () => {
    it('clickable chip has role=link, tabIndex=0, and cursor-pointer', () => {
      render(
        renderRichContent(`[[${BLOCK_ID}]]`, {
          interactive: true,
          onNavigate: () => {},
          resolveBlockTitle: () => 'Page',
        }),
      )
      const chip = screen.getByTestId('block-link-chip')
      expect(chip).toHaveAttribute('role', 'link')
      expect(chip).toHaveAttribute('tabindex', '0')
      expect(chip.classList.contains('cursor-pointer')).toBe(true)
    })

    it('is fully inert without interactive=true (even with onNavigate)', async () => {
      const onNavigate = vi.fn()
      const user = userEvent.setup()
      render(
        renderRichContent(`[[${BLOCK_ID}]]`, {
          onNavigate,
          resolveBlockTitle: () => 'Page',
        }),
      )
      const chip = screen.getByTestId('block-link-chip')
      expect(chip).not.toHaveAttribute('role')
      expect(chip).not.toHaveAttribute('tabindex')
      expect(chip.classList.contains('cursor-pointer')).toBe(false)
      await user.click(chip)
      expect(onNavigate).not.toHaveBeenCalled()
    })

    it('interactive without onNavigate is inert focus parity (tabIndex only)', async () => {
      const user = userEvent.setup()
      render(
        renderRichContent(`[[${BLOCK_ID}]]`, {
          interactive: true,
          resolveBlockTitle: () => 'Page',
        }),
      )
      const chip = screen.getByTestId('block-link-chip')
      expect(chip).not.toHaveAttribute('role')
      // Inert interactive surface still exposes tabIndex for focus parity.
      expect(chip).toHaveAttribute('tabindex', '0')
      expect(chip.classList.contains('cursor-pointer')).toBe(false)
      // Pointer click does not throw and does not fire anything observable.
      await user.click(chip)
    })

    it('has no a11y violations for an interactive clickable chip', async () => {
      const { container } = render(
        renderRichContent(`[[${BLOCK_ID}]]`, {
          interactive: true,
          onNavigate: () => {},
          resolveBlockTitle: () => 'Page',
        }),
      )
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    it('has no a11y violations when inert (non-interactive)', async () => {
      const { container } = render(
        renderRichContent(`[[${BLOCK_ID}]]`, {
          resolveBlockTitle: () => 'Page',
        }),
      )
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // -- Block ref interactions -------------------------------------------------

  it('block_ref click calls onNavigate', async () => {
    const onNavigate = vi.fn()
    const user = userEvent.setup()
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'block_ref', attrs: { id: REF_BLOCK } }],
        },
      ],
    })
    render(
      <TooltipProvider>
        {renderRichContent(`((${REF_BLOCK}))`, {
          interactive: true,
          onNavigate,
          resolveBlockTitle: () => 'Referenced',
        })}
      </TooltipProvider>,
    )
    await user.click(screen.getByTestId('block-ref-chip'))
    expect(onNavigate).toHaveBeenCalledTimes(1)
    expect(onNavigate).toHaveBeenCalledWith(REF_BLOCK)
  })

  it('block_ref Enter key triggers onNavigate', async () => {
    const onNavigate = vi.fn()
    const user = userEvent.setup()
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'block_ref', attrs: { id: REF_BLOCK } }],
        },
      ],
    })
    render(
      <TooltipProvider>
        {renderRichContent(`((${REF_BLOCK}))`, {
          interactive: true,
          onNavigate,
          resolveBlockTitle: () => 'Referenced',
        })}
      </TooltipProvider>,
    )
    const chip = screen.getByTestId('block-ref-chip')
    chip.focus()
    await user.keyboard('{Enter}')
    expect(onNavigate).toHaveBeenCalledTimes(1)
  })

  // Unified chip interactivity policy (matches tagRef / blockLink): a block_ref
  // is only interactive when it is clickable (onNavigate AND interactive). When
  // not interactive it is fully inert; when interactive without a handler it
  // gets tabIndex focus parity only (no role / cursor / handlers).
  it('block_ref is fully inert when non-interactive (no role/tabIndex/cursor)', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'block_ref', attrs: { id: REF_BLOCK } }],
        },
      ],
    })
    render(
      <TooltipProvider>
        {renderRichContent(`((${REF_BLOCK}))`, {
          resolveBlockTitle: () => 'Referenced',
        })}
      </TooltipProvider>,
    )
    const chip = screen.getByTestId('block-ref-chip')
    expect(chip).not.toHaveAttribute('role')
    expect(chip).not.toHaveAttribute('tabindex')
    expect(chip.classList.contains('cursor-pointer')).toBe(false)
  })

  it('block_ref role is link with full affordances when clickable', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'block_ref', attrs: { id: REF_BLOCK } }],
        },
      ],
    })
    render(
      <TooltipProvider>
        {renderRichContent(`((${REF_BLOCK}))`, {
          resolveBlockTitle: () => 'Referenced',
          interactive: true,
          onNavigate: () => {},
        })}
      </TooltipProvider>,
    )
    const chip = screen.getByTestId('block-ref-chip')
    expect(chip).toHaveAttribute('role', 'link')
    expect(chip).toHaveAttribute('tabindex', '0')
    expect(chip.classList.contains('cursor-pointer')).toBe(true)
  })

  it('block_ref interactive without onNavigate is inert focus parity (tabIndex only)', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'block_ref', attrs: { id: REF_BLOCK } }],
        },
      ],
    })
    render(
      <TooltipProvider>
        {renderRichContent(`((${REF_BLOCK}))`, {
          resolveBlockTitle: () => 'Referenced',
          interactive: true,
        })}
      </TooltipProvider>,
    )
    const chip = screen.getByTestId('block-ref-chip')
    expect(chip).toHaveAttribute('tabindex', '0')
    expect(chip).not.toHaveAttribute('role')
    expect(chip.classList.contains('cursor-pointer')).toBe(false)
  })

  it('block_ref has no a11y violations for an interactive clickable chip', async () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'block_ref', attrs: { id: REF_BLOCK } }],
        },
      ],
    })
    const { container } = render(
      <TooltipProvider>
        {renderRichContent(`((${REF_BLOCK}))`, {
          resolveBlockTitle: () => 'Referenced',
          interactive: true,
          onNavigate: () => {},
        })}
      </TooltipProvider>,
    )
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('block_ref has no a11y violations when inert (non-interactive)', async () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'block_ref', attrs: { id: REF_BLOCK } }],
        },
      ],
    })
    const { container } = render(
      <TooltipProvider>
        {renderRichContent(`((${REF_BLOCK}))`, {
          resolveBlockTitle: () => 'Referenced',
        })}
      </TooltipProvider>,
    )
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // The first-line/60-char cap moved to the resolve-store SEED
  // (`normalizeBlockRefTitle`, `@/lib/block-title`); `renderBlockRef` no
  // longer re-derives or re-caps, it renders whatever `resolveBlockTitle`
  // returns verbatim (production always calls it with an already-seeded,
  // already-capped value — see `resolve-store-title-seed-parity.test.ts`
  // and `blockRef.test.tsx` for that contract). This test's title used to
  // simulate an un-normalised long value to prove the RENDERER capped it;
  // it now proves the renderer does NOT re-cap, so a stubbed resolver that
  // (unlike production) returns raw long content is not silently truncated
  // a second time.
  it('block_ref renders whatever resolveBlockTitle returns verbatim (no renderer-side truncation)', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'block_ref', attrs: { id: REF_BLOCK } }],
        },
      ],
    })
    const longTitle = 'x'.repeat(200)
    render(
      <TooltipProvider>
        {renderRichContent(`((${REF_BLOCK}))`, {
          resolveBlockTitle: () => longTitle,
        })}
      </TooltipProvider>,
    )
    const chip = screen.getByTestId('block-ref-chip')
    expect(chip.textContent).toBe(longTitle)
  })

  it('block_ref falls back to id-slice when resolver returns undefined', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'block_ref', attrs: { id: REF_BLOCK } }],
        },
      ],
    })
    render(<TooltipProvider>{renderRichContent(`((${REF_BLOCK}))`, {})}</TooltipProvider>)
    const chip = screen.getByTestId('block-ref-chip')
    expect(chip.textContent).toContain(REF_BLOCK.slice(0, 8))
  })

  // -- Inline marks: strike / highlight ---------------------------
  // Previously these rendered as plain text — the static renderer had no
  // strike/highlight branch, so the marks were silently invisible. Now they
  // wrap in <s> / <mark> respectively.

  it('renders strike mark with <s>', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'crossed', marks: [{ type: 'strike' }] }],
        },
      ],
    })
    const { container } = render(renderRichContent('~~crossed~~', {}))
    const s = container.querySelector('s')
    expect(s).not.toBeNull()
    expect(s?.textContent).toBe('crossed')
  })

  it('renders highlight mark with <mark> and the canonical colour class', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'hl', marks: [{ type: 'highlight' }] }],
        },
      ],
    })
    const { container } = render(renderRichContent('==hl==', {}))
    const mark = container.querySelector('mark')
    expect(mark).not.toBeNull()
    expect(mark?.textContent).toBe('hl')
    // User-highlight now routes through the themed `--highlight`
    // amber token (`bg-highlight`) instead of a raw `bg-yellow-*` literal.
    expect(mark?.className).toContain('bg-highlight')
    expect(mark?.className).not.toContain('bg-yellow')
  })

  it('renders underline mark with <u> (#211)', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'under', marks: [{ type: 'underline' }] }],
        },
      ],
    })
    const { container } = render(renderRichContent('<u>under</u>', {}))
    const u = container.querySelector('u')
    expect(u).not.toBeNull()
    expect(u?.textContent).toBe('under')
  })

  it('underline wraps bold (underline is outermost — #211)', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'both',
              marks: [{ type: 'underline' }, { type: 'bold' }],
            },
          ],
        },
      ],
    })
    const { container } = render(renderRichContent('ignored', {}))
    const u = container.querySelector('u')
    expect(u).not.toBeNull()
    expect(u?.querySelector('strong')).not.toBeNull()
    expect(u?.querySelector('strong')?.textContent).toBe('both')
  })

  // -- Combined marks ---------------------------------------------------------

  it('bold and italic combine into nested strong+em', () => {
    const { container } = render(renderRichContent('***both***', {}))
    const strong = container.querySelector('strong')
    const em = strong?.querySelector('em')
    expect(strong).not.toBeNull()
    expect(em).not.toBeNull()
    expect(em?.textContent).toBe('both')
  })

  it('bold + highlight nests mark inside strong (#211 ordering)', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'both',
              marks: [{ type: 'bold' }, { type: 'highlight' }],
            },
          ],
        },
      ],
    })
    const { container } = render(renderRichContent('ignored', {}))
    const strong = container.querySelector('strong')
    expect(strong?.querySelector('mark')).not.toBeNull()
    expect(strong?.querySelector('mark')?.textContent).toBe('both')
  })

  it('code + bold nests code inside bold', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'both',
              marks: [{ type: 'bold' }, { type: 'code' }],
            },
          ],
        },
      ],
    })
    const { container } = render(renderRichContent('ignored', {}))
    const strong = container.querySelector('strong')
    expect(strong?.querySelector('code')).not.toBeNull()
  })

  // -- Ordered list with multiple paragraphs per item -------------------------

  it('ordered list item with two paragraphs flattens inline content', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'orderedList',
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'a' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'b' }] },
              ],
            },
          ],
        },
      ],
    } as ReturnType<typeof parse>)
    const { container } = render(renderRichContent('1. stuff', {}))
    const items = container.querySelectorAll('li')
    expect(items).toHaveLength(1)
    expect(items[0]?.textContent).toContain('a')
    expect(items[0]?.textContent).toContain('b')
  })

  // -- Separator between blocks -----------------------------------------------

  it('inserts a space separator between consecutive blocks', () => {
    const { container } = render(renderRichContent('# One\n# Two', {}))
    const h1s = container.querySelectorAll('h1')
    expect(h1s).toHaveLength(2)
  })

  it('breaks the line between two paragraphs, and not in a one-line preview', () => {
    const breaks = (markdown: string, options = {}) =>
      render(renderRichContent(markdown, options)).container.querySelectorAll('.paragraph-break')
    expect(breaks('one\n\ntwo\n\nthree')).toHaveLength(2)
    expect(breaks('one\n# two')).toHaveLength(0)
    expect(breaks('# one\ntwo')).toHaveLength(0)
    expect(breaks('one\n\ntwo', { inline: true })).toHaveLength(0)
  })

  // -- a11y per block type ----------------------------------------------------

  it('has no a11y violations for ordered list', async () => {
    const { container } = render(renderRichContent('1. first\n2. second', {}))
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations for blockquote', async () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'quoted' }] }],
        },
      ],
    } as ReturnType<typeof parse>)
    const { container } = render(renderRichContent('> quoted', {}))
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations for info callout', async () => {
    const { container } = render(renderRichContent('> [!INFO] hello', {}))
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations for horizontal rule', async () => {
    const { container } = render(renderRichContent('---', {}))
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations for code block with language', async () => {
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
    const { container } = render(renderRichContent('```javascript\nconst x = 1\n```', {}))
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations for interactive block_link', async () => {
    const { container } = render(
      renderRichContent(`[[${BLOCK_ID}]]`, {
        interactive: true,
        onNavigate: () => {},
        resolveBlockTitle: () => 'Target',
      }),
    )
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations for external link', async () => {
    const { container } = render(
      renderRichContent('[example](https://example.com)', { interactive: true }),
    )
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // -- Edge cases -------------------------------------------------------------

  it('returns null for markdown parsing to an empty doc', () => {
    mockedParse.mockReturnValueOnce({ type: 'doc' } as ReturnType<typeof parse>)
    const result = renderRichContent('whatever', {})
    expect(result).toBeNull()
  })

  it('tag_ref falls back to id-slice when resolver returns undefined', () => {
    render(renderRichContent(`#[${TAG_ID}]`, {}))
    const chip = screen.getByTestId('tag-ref-chip')
    expect(chip.textContent).toContain(TAG_ID.slice(0, 8))
  })

  it('block_link falls back to id-slice when resolver returns undefined', () => {
    render(renderRichContent(`[[${BLOCK_ID}]]`, {}))
    const chip = screen.getByTestId('block-link-chip')
    expect(chip.textContent).toContain(BLOCK_ID.slice(0, 8))
  })

  it('unknown callout type falls back to note config', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        {
          type: 'blockquote',
          attrs: { calloutType: 'mystery' },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'body' }] }],
        },
      ],
    } as ReturnType<typeof parse>)
    const { container } = render(renderRichContent('ignored', {}))
    const callout = container.querySelector('[data-testid="callout-block"]')
    expect(callout).not.toBeNull()
    expect(callout?.getAttribute('data-callout-type')).toBe('mystery')
  })

  it('empty paragraph renders nothing for that block but separator still applies', () => {
    mockedParse.mockReturnValueOnce({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'first' }] },
        { type: 'paragraph' },
      ],
    } as ReturnType<typeof parse>)
    const { container } = render(renderRichContent('first\n', {}))
    expect(container.textContent).toContain('first')
  })

  // -- Inline (preview) mode -----------------------------------------
  // Preview callers (HistoryItemCore's clamping <span>, DiffDisplay's <p>)
  // wrap the output in an inline element, so block-level nodes are invalid
  // nesting there. inline:true downgrades blocks to inline text only.

  describe('paragraphs (document) mode', () => {
    const SUMMARY = 'Shipped it.\n\nNext week:\n\n- [ ] Write notes\n- [x] Fix the sheet'

    it('puts each paragraph in its own <p>, where block mode runs them on', () => {
      const def = render(renderRichContent('One.\n\nTwo.', {}))
      expect(def.container.querySelector('p')).toBeNull()
      expect(def.container.textContent).toBe('One. Two.')
      def.unmount()

      const { container } = render(renderRichContent('One.\n\nTwo.', { paragraphs: true }))
      expect(Array.from(container.querySelectorAll('p'), (p) => p.textContent)).toEqual([
        'One.',
        'Two.',
      ])
    })

    it('leads a task with its checkbox, named by its state', () => {
      render(renderRichContent(SUMMARY, { paragraphs: true }))

      const todo = screen.getByText(t('block.taskState.todo')).closest('p')
      expect(todo).toHaveTextContent('Write notes')
      expect(todo?.querySelector('[data-testid="task-checkbox-todo"]')).not.toBeNull()
      const done = screen.getByText(t('block.taskState.done')).closest('p')
      expect(done).toHaveTextContent('Fix the sheet')
    })

    it('keeps headings and lists as block mode draws them', () => {
      const { container } = render(
        renderRichContent('## Decisions\n\n- Ship Friday', { paragraphs: true }),
      )
      expect(container.querySelector('h2')).toHaveTextContent('Decisions')
      expect(container.querySelector('ul li')).toHaveTextContent('Ship Friday')
    })

    it('has no a11y violations', async () => {
      const { container } = render(<div>{renderRichContent(SUMMARY, { paragraphs: true })}</div>)
      expect(await axe(container)).toHaveNoViolations()
    })
  })

  describe('inline (preview) mode (#1533)', () => {
    /** Block tags that are invalid inside an inline <span>/<p> wrapper. */
    const BLOCK_SELECTOR = 'h1,h2,h3,h4,h5,h6,ol,ul,li,table,pre,blockquote,div,p'

    it('heading: emits no block element but keeps the text', () => {
      // Default mode DOES emit a heading — this anchors the regression.
      const def = render(renderRichContent('# Main Title', {}))
      expect(def.container.querySelector('h1')).toBeInTheDocument()
      def.unmount()

      const { container } = render(renderRichContent('# Main Title', { inline: true }))
      expect(container.querySelector('h1')).toBeNull()
      expect(container.querySelector(BLOCK_SELECTOR)).toBeNull()
      expect(container.textContent).toBe('Main Title')
    })

    it('ordered list: emits no <ol>/<li> but keeps item text', () => {
      const def = render(renderRichContent('1. first\n2. second', {}))
      expect(def.container.querySelector('ol')).toBeInTheDocument()
      def.unmount()

      const { container } = render(renderRichContent('1. first\n2. second', { inline: true }))
      expect(container.querySelector('ol')).toBeNull()
      expect(container.querySelector(BLOCK_SELECTOR)).toBeNull()
      expect(container.textContent).toContain('first')
      expect(container.textContent).toContain('second')
    })

    it('table: emits no <table> but keeps cell text', () => {
      mockedParse.mockReturnValueOnce({
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableHeader',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'H' }] }],
                  },
                ],
              },
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'cell' }] }],
                  },
                ],
              },
            ],
          },
        ],
      } as ReturnType<typeof parse>)
      const { container } = render(renderRichContent('ignored', { inline: true }))
      expect(container.querySelector('table')).toBeNull()
      expect(container.querySelector(BLOCK_SELECTOR)).toBeNull()
      expect(container.textContent).toContain('H')
      expect(container.textContent).toContain('cell')
    })

    it('code block: downgrades to inline <code>, no <pre>', () => {
      const { container } = render(renderRichContent('```\nconst x = 1\n```', { inline: true }))
      expect(container.querySelector('pre')).toBeNull()
      expect(container.querySelector(BLOCK_SELECTOR)).toBeNull()
      expect(container.textContent).toContain('const x = 1')
    })

    // A stored line break is a hardBreak. A <br> breaks a clamped
    // `truncate` row even under nowrap and hides the second line, so the
    // preview keeps the space the at-rest view turns into a break.
    it('line break: a space, never a <br>', () => {
      const def = render(renderRichContent('hello\nworld', {}))
      expect(def.container.querySelector('br')).toBeInTheDocument()
      def.unmount()

      const { container } = render(renderRichContent('hello\nworld', { inline: true }))
      expect(container.querySelector('br')).toBeNull()
      expect(container.textContent).toBe('hello world')
    })

    it('multiple blocks: never nest a block element, separated by inline space', () => {
      const { container } = render(renderRichContent('# Title\n\nbody paragraph', { inline: true }))
      expect(container.querySelector(BLOCK_SELECTOR)).toBeNull()
      expect(container.textContent).toBe('Title body paragraph')
    })
  })

  // -- Parse cache ----------------------------------------------------
  //
  // `renderRichContent` memoizes the pure `parse(markdown)` step on the markdown
  // string alone (module-level LRU). The render pass consumes resolve callbacks
  // / `resolveVersion` separately, so a resolveVersion bump (batch link-resolve,
  // space switch) that re-runs the SAME content must NOT re-tokenize.
  describe('parse cache (#2272)', () => {
    it('parses identical content only once across re-renders (resolveVersion bump does not re-parse)', () => {
      const md = 'Some **content** with a [[link]] and #tag'
      // Same content, different resolve callbacks/options each time — this is
      // exactly what a resolveVersion bump does to a visible StaticBlock.
      // `renderRichContent` parses before it returns, so the call alone is what these
      // count. The `void` is load-bearing, not decorative: React 19 types `ReactNode`
      // as a union that includes `Promise<AwaitedReactNode>`, so a bare call statement
      // reds `no-floating-promises`.
      void renderRichContent(md, { resolveBlockTitle: () => 'v1' })
      void renderRichContent(md, { resolveBlockTitle: () => 'v2' })
      void renderRichContent(md, { interactive: true, resolveBlockTitle: () => 'v3' })
      expect(mockedParse).toHaveBeenCalledTimes(1)
    })

    it('re-parses when the markdown content actually changes (cache miss)', () => {
      void renderRichContent('first content', {})
      void renderRichContent('second content', {})
      expect(mockedParse).toHaveBeenCalledTimes(2)
    })

    it('does not invoke the tokenizer for empty content', () => {
      void renderRichContent('', {})
      expect(mockedParse).not.toHaveBeenCalled()
    })
  })
})
