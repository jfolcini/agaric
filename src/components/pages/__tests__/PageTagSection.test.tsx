import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef, type ReactElement, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { PageTagSection } from '@/components/pages/PageTagSection'
import type { TagEntry } from '@/hooks/useBlockTags'
import { t } from '@/lib/i18n'
import { useNavigationStore } from '@/stores/navigation'
import { useResolveStore } from '@/stores/resolve'
import { useTabsStore } from '@/stores/tabs'

vi.mock('lucide-react', () => ({
  Plus: () => <svg data-testid="plus-icon" />,
  Smile: (props: Record<string, unknown>) => <svg data-testid="smile-icon" {...props} />,
  X: () => <svg data-testid="x-icon" />,
  CornerDownRight: (props: Record<string, unknown>) => (
    <svg data-testid="inherited-icon" {...props} />
  ),
  Info: (props: Record<string, unknown>) => <svg {...props} />,
  LayoutTemplate: () => <svg />,
}))

// Stub the heavy <EmojiPickerDialog> (virtualized grid) with a minimal shell
// that surfaces `open` + a button to fire `onSelect`, so we can drive the
// surface-integration handler deterministically.
vi.mock('@/components/EmojiPicker', () => ({
  EmojiPickerDialog: ({ open, onSelect }: { open: boolean; onSelect: (char: string) => void }) =>
    open ? (
      <button type="button" data-testid="mock-emoji-pick" onClick={() => onSelect('\u{1F680}')}>
        pick
      </button>
    ) : null,
}))

const TAG_1: TagEntry = { id: 'TAG_1', name: 'urgent' }
const TAG_2: TagEntry = { id: 'TAG_2', name: 'review' }
const TAG_3: TagEntry = { id: 'TAG_3', name: 'later' }
// A derived (inherited) chip, flagged via `inherited: true`.
const TAG_INHERITED: TagEntry = { id: 'TAG_INH', name: 'project', inherited: true }
const TAG_INHERITED_2: TagEntry = { id: 'TAG_INH_2', name: 'area', inherited: true }

const defaultProps = {
  appliedTags: [] as TagEntry[],
  availableTags: [] as TagEntry[],
  allTags: [] as TagEntry[],
  tagQuery: '',
  showTagPicker: false,
  onTagQueryChange: vi.fn(),
  onTagPickerChange: vi.fn(),
  onAddTag: vi.fn(),
  onRemoveTag: vi.fn(),
  onCreateTag: vi.fn(),
  propertyCount: 0,
  onOpenProperties: vi.fn(),
  returnFocusRef: { current: null },
}

beforeEach(() => {
  vi.clearAllMocks()
  useResolveStore.setState({ tagColors: {} })
  localStorage.clear()
})

describe.each([
  ['set on the page', TAG_1, 'urgent'],
  ['inherited', TAG_INHERITED, t('pageHeader.inheritedTag', { name: 'project' })],
])('a tag %s', (_kind, tag, name) => {
  beforeEach(() => {
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [{ pageId: 'CUR', title: 'Current' }], label: 'Current' }],
      activeTabIndex: 0,
    })
    vi.mocked(invoke).mockImplementation(mockInvokeCommands({ record_page_open: () => null }))
    useResolveStore.getState().set(tag.id, tag.name, false)
  })
  const opened = () => useTabsStore.getState().tabs.map((tab) => tab.pageStack.at(-1)?.pageId)

  it.each([
    ['opens on a click', (chip: HTMLElement) => fireEvent.click(chip), () => [tag.id]],
    [
      'opens behind on a Ctrl+click',
      (chip: HTMLElement) => fireEvent.click(chip, { ctrlKey: true }),
      () => ['CUR', tag.id],
    ],
    [
      'opens behind on a middle click',
      (chip: HTMLElement) =>
        fireEvent(chip, new MouseEvent('auxclick', { bubbles: true, button: 1 })),
      () => ['CUR', tag.id],
    ],
  ])('%s, and stays on the page', (_, click, tabs) => {
    render(<PageTagSection {...defaultProps} appliedTags={[tag]} />)
    click(screen.getByRole('button', { name }))
    expect(opened()).toEqual(tabs())
    expect(defaultProps.onRemoveTag).not.toHaveBeenCalled()
  })
})

describe('PageTagSection rendering', () => {
  it.each([
    ['page', 'templates.pageIndicator'],
    ['journal', 'templates.journalIndicator'],
  ] as const)('says a %s template is one, and opens Templates', (template, label) => {
    useNavigationStore.setState({ currentView: 'page-editor' })
    const { rerender } = render(<PageTagSection {...defaultProps} appliedTags={[]} />)
    expect(screen.queryByRole('button', { name: t(label) })).not.toBeInTheDocument()
    rerender(<PageTagSection {...defaultProps} appliedTags={[]} template={template} />)
    fireEvent.click(screen.getByRole('button', { name: t(label) }))
    expect(useNavigationStore.getState().currentView).toBe('templates')
  })

  // A tag is one chip everywhere: the tag tone, in the tag's colour.
  it('draws an applied tag as the tag chip, in its colour where it has one', () => {
    useResolveStore.setState({ tagColors: { TAG_1: '#1e3a8a' } })
    render(<PageTagSection {...defaultProps} appliedTags={[TAG_1, TAG_2]} allTags={[TAG_1]} />)

    const coloured = screen.getByText('urgent').closest('[data-slot="filter-pill"]') as HTMLElement
    expect(coloured).toHaveAttribute('data-variant', 'tag')
    expect(coloured.style.getPropertyValue('--tag-color')).toBe('#1e3a8a')
    const plain = screen.getByText('review').closest('[data-slot="filter-pill"]') as HTMLElement
    expect(plain).toHaveAttribute('data-variant', 'tag')
    expect(plain.style.getPropertyValue('--tag-color')).toBe('')
  })

  it('renders applied tag badges', () => {
    render(<PageTagSection {...defaultProps} appliedTags={[TAG_1]} allTags={[TAG_1, TAG_2]} />)

    expect(screen.getByText('urgent')).toBeInTheDocument()
    expect(screen.queryByText('review')).not.toBeInTheDocument()
  })

  it('renders remove button for each applied tag', () => {
    render(
      <PageTagSection {...defaultProps} appliedTags={[TAG_1, TAG_2]} allTags={[TAG_1, TAG_2]} />,
    )

    expect(screen.getByRole('button', { name: /remove tag urgent/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /remove tag review/i })).toBeInTheDocument()
  })

  it('renders add tag button', () => {
    render(<PageTagSection {...defaultProps} />)

    expect(screen.getByRole('button', { name: /add tag/i })).toBeInTheDocument()
  })

  it('says what the plus adds while there is no tag', () => {
    const { rerender } = render(<PageTagSection {...defaultProps} />)
    const add = screen.getByRole('button', { name: /add tag/i })
    expect(add).toHaveTextContent('Tag')
    rerender(<PageTagSection {...defaultProps} appliedTags={[TAG_1]} />)
    expect(add).toHaveTextContent('')
  })

  it('shows tag picker content when showTagPicker is true', () => {
    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        availableTags={[TAG_2]}
        allTags={[TAG_1, TAG_2]}
      />,
    )

    expect(screen.getByLabelText('Tag picker')).toBeInTheDocument()
    expect(screen.getByLabelText('Search tags')).toBeInTheDocument()
    expect(screen.getByText('review')).toBeInTheDocument()
  })

  it('shows "no more tags" when no available tags and no query', () => {
    render(<PageTagSection {...defaultProps} showTagPicker availableTags={[]} allTags={[TAG_1]} />)

    expect(screen.getByText('No more tags')).toBeInTheDocument()
  })

  it('shows create option when query does not match any tag', () => {
    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        tagQuery="newtag"
        availableTags={[]}
        allTags={[TAG_1]}
      />,
    )

    expect(screen.getByText(/Create "newtag"/)).toBeInTheDocument()
  })

  // The row names the tag `onCreateTag` makes: a new tag name holds
  // no whitespace.
  it('labels the create option with the dashed name for a query holding spaces', () => {
    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        tagQuery=" deep  work "
        availableTags={[]}
        allTags={[TAG_1]}
      />,
    )

    expect(screen.getByText('Create "deep-work"')).toBeInTheDocument()
  })

  it('does not show create option when query matches an existing tag name', () => {
    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        tagQuery="urgent"
        availableTags={[]}
        allTags={[TAG_1]}
      />,
    )

    expect(screen.queryByText(/Create "urgent"/)).not.toBeInTheDocument()
  })
})

describe('PageTagSection inherited chips (#1423)', () => {
  it('renders an inherited tag with the distinct derived affordance', () => {
    const { container } = render(
      <PageTagSection {...defaultProps} appliedTags={[TAG_INHERITED]} allTags={[TAG_INHERITED]} />,
    )

    // The chip name is shown.
    expect(screen.getByText('project')).toBeInTheDocument()

    // Distinct styling + the data hook for the derived state.
    const chip = container.querySelector('[data-inherited="true"]')
    expect(chip).not.toBeNull()
    expect(chip).toHaveClass('*:opacity-70')
    expect(chip).toHaveClass('border-dashed')

    // Perceivable beyond color: the propagation icon + screen-reader text
    // that names it as inherited.
    expect(screen.getByTestId('inherited-icon')).toBeInTheDocument()
    expect(chip).toHaveTextContent(t('pageHeader.inheritedTag', { name: 'project' }))

    // Inherited chips are NOT directly removable (the tag lives on an ancestor).
    expect(screen.queryByRole('button', { name: /remove tag project/i })).not.toBeInTheDocument()
  })

  it('a tap on the ⓘ beside the first inherited chip explains inherited tags (#6895)', async () => {
    const user = userEvent.setup()
    render(
      <PageTagSection
        {...defaultProps}
        appliedTags={[TAG_1, TAG_INHERITED, TAG_INHERITED_2]}
        allTags={[TAG_1, TAG_INHERITED, TAG_INHERITED_2]}
      />,
    )
    const info = screen.getAllByRole('button', { name: t('pageHeader.inheritedTagInfo') })
    expect(info).toHaveLength(1)

    await user.click(info[0] as HTMLElement)

    // It points at the switch which makes a tag filter match it —
    // never a claim that every tag query matches descendants unconditionally.
    expect(
      await screen.findByRole('dialog', { name: t('pageHeader.inheritedTagInfo') }),
    ).toHaveTextContent(t('pageHeader.inheritedTagHint'))
  })

  it('renders a direct tag WITHOUT the inherited affordance', () => {
    const { container } = render(
      <PageTagSection {...defaultProps} appliedTags={[TAG_1]} allTags={[TAG_1]} />,
    )

    expect(container.querySelector('[data-inherited="true"]')).toBeNull()
    expect(screen.queryByTestId('inherited-icon')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: t('pageHeader.inheritedTagInfo') }),
    ).not.toBeInTheDocument()
    // The direct chip keeps its remove affordance.
    expect(screen.getByRole('button', { name: /remove tag urgent/i })).toBeInTheDocument()
  })

  it('renders direct + inherited chips side by side', () => {
    const { container } = render(
      <PageTagSection
        {...defaultProps}
        appliedTags={[TAG_1, TAG_INHERITED]}
        allTags={[TAG_1, TAG_INHERITED]}
      />,
    )

    expect(screen.getByText('urgent')).toBeInTheDocument()
    expect(screen.getByText('project')).toBeInTheDocument()
    expect(container.querySelectorAll('[data-inherited="true"]')).toHaveLength(1)
    expect(screen.getByRole('button', { name: /remove tag urgent/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /remove tag project/i })).not.toBeInTheDocument()
  })

  it('has no axe violations with mixed direct + inherited chips', async () => {
    const { container } = render(
      <PageTagSection
        {...defaultProps}
        appliedTags={[TAG_1, TAG_INHERITED]}
        allTags={[TAG_1, TAG_INHERITED]}
      />,
    )

    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('PageTagSection interaction', () => {
  it('hands the focus of a removed chip to the next one, and the last one’s to Add tag', async () => {
    const user = userEvent.setup()
    function Tags() {
      const [tags, setTags] = useState([TAG_1, TAG_INHERITED, TAG_2])
      const remove = (id: string) => setTags((all) => all.filter((tag) => tag.id !== id))
      return (
        <PageTagSection
          {...defaultProps}
          appliedTags={tags}
          onRemoveTag={remove}
          propertyCount={1}
        />
      )
    }
    render(<Tags />)

    screen.getByRole('button', { name: 'Remove tag urgent' }).focus()
    await user.keyboard('{Delete}')
    expect(screen.getByRole('button', { name: 'Remove tag review' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('button', { name: 'Add tag' })).toHaveFocus()
  })

  it.each([
    ['Add tag, where the page’s properties keep the row', [TAG_1], 1, 'Add tag'],
    ['Add tag, where an inherited tag keeps the row', [TAG_1, TAG_INHERITED], 0, 'Add tag'],
    ['Add tag, where being a template keeps the row', [TAG_1], 0, 'Add tag', 'page' as const],
    ['the page actions, where the row goes with it', [TAG_1], 0, 'Page actions'],
  ])(
    'hands the focus of the last chip to %s',
    async (_w, applied, propertyCount, name, template?: 'page') => {
      const user = userEvent.setup()
      const actions = createRef<HTMLButtonElement>()
      function Tags() {
        const [tags, setTags] = useState(applied)
        return (
          <>
            <button type="button" ref={actions}>
              Page actions
            </button>
            <PageTagSection
              {...defaultProps}
              appliedTags={tags}
              onRemoveTag={(id) => setTags((all) => all.filter((tag) => tag.id !== id))}
              propertyCount={propertyCount}
              template={template ?? null}
              returnFocusRef={actions}
            />
          </>
        )
      }
      render(<Tags />)
      screen.getByRole('button', { name: 'Remove tag urgent' }).focus()
      await user.keyboard('{Delete}')
      expect(screen.getByRole('button', { name })).toHaveFocus()
    },
  )

  it('calls onRemoveTag when remove button clicked', async () => {
    const onRemoveTag = vi.fn()
    const user = userEvent.setup()

    render(
      <PageTagSection
        {...defaultProps}
        appliedTags={[TAG_1]}
        allTags={[TAG_1]}
        onRemoveTag={onRemoveTag}
      />,
    )

    await user.click(screen.getByRole('button', { name: /remove tag urgent/i }))
    expect(onRemoveTag).toHaveBeenCalledWith('TAG_1')
  })

  it('calls onAddTag when available tag clicked in picker', async () => {
    const onAddTag = vi.fn()
    const user = userEvent.setup()

    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        availableTags={[TAG_2]}
        allTags={[TAG_1, TAG_2]}
        onAddTag={onAddTag}
      />,
    )

    await user.click(screen.getByText('review'))
    expect(onAddTag).toHaveBeenCalledWith('TAG_2')
  })

  it('calls onTagQueryChange when typing in search input', async () => {
    const onTagQueryChange = vi.fn()
    const user = userEvent.setup()

    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        availableTags={[TAG_2]}
        allTags={[TAG_1, TAG_2]}
        onTagQueryChange={onTagQueryChange}
      />,
    )

    const input = screen.getByLabelText('Search tags')
    await user.type(input, 'r')

    expect(onTagQueryChange).toHaveBeenCalled()
  })

  it('calls onCreateTag when create button clicked', async () => {
    const onCreateTag = vi.fn()
    const user = userEvent.setup()

    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        tagQuery="newtag"
        availableTags={[]}
        allTags={[TAG_1]}
        onCreateTag={onCreateTag}
      />,
    )

    await user.click(screen.getByText(/Create "newtag"/))
    expect(onCreateTag).toHaveBeenCalledOnce()
  })

  it('leaves the Enter that ends a composition to the input method', () => {
    const onCreateTag = vi.fn()
    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        tagQuery="にほん"
        availableTags={[]}
        onCreateTag={onCreateTag}
      />,
    )
    fireEvent.keyDown(screen.getByLabelText('Search tags'), { key: 'Enter', keyCode: 229 })
    expect(onCreateTag).not.toHaveBeenCalled()
  })

  it('calls onCreateTag on Enter when no available tags and query present', async () => {
    const onCreateTag = vi.fn()
    const user = userEvent.setup()

    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        tagQuery="newtag"
        availableTags={[]}
        allTags={[TAG_1]}
        onCreateTag={onCreateTag}
      />,
    )

    const input = screen.getByLabelText('Search tags')
    await user.click(input)
    await user.keyboard('{Enter}')

    expect(onCreateTag).toHaveBeenCalledOnce()
  })

  it.each([
    ['the first match', 'ork', 'T_HOME'],
    ['the tag of exactly that name', 'Work', 'T_WORK'],
  ])('Enter adds %s', async (_what, tagQuery, expected) => {
    const onAddTag = vi.fn()
    const onCreateTag = vi.fn()
    const user = userEvent.setup()
    const tags = [
      { id: 'T_HOME', name: 'homework' },
      { id: 'T_WORK', name: 'work' },
    ]
    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        tagQuery={tagQuery}
        availableTags={tags}
        allTags={tags}
        onAddTag={onAddTag}
        onCreateTag={onCreateTag}
      />,
    )

    await user.type(screen.getByLabelText('Search tags'), '{Enter}')

    expect(onAddTag.mock.calls).toEqual([[expected]])
    expect(onCreateTag).not.toHaveBeenCalled()
  })

  it('the arrow keys choose which tag Enter adds, the row that creates one last', async () => {
    const onAddTag = vi.fn()
    const onCreateTag = vi.fn()
    const user = userEvent.setup()
    const tags = [
      { id: 'T_HOME', name: 'homework' },
      { id: 'T_WORK', name: 'workshop' },
    ]
    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        tagQuery="work"
        availableTags={tags}
        allTags={tags}
        onAddTag={onAddTag}
        onCreateTag={onCreateTag}
      />,
    )
    const marked = () => document.querySelector('[data-highlighted]')
    const input = screen.getByLabelText('Search tags')
    expect(marked()).toHaveTextContent('homework')
    expect(input).toHaveAttribute('aria-activedescendant', marked()?.id)

    await user.type(input, '{ArrowDown}')
    expect(marked()).toHaveTextContent('workshop')
    await user.type(input, '{Enter}')
    expect(onAddTag.mock.calls).toEqual([['T_WORK']])

    await user.type(input, '{ArrowDown}')
    expect(marked()).toHaveTextContent('Create "work"')
    await user.type(input, '{Enter}')
    expect(onCreateTag).toHaveBeenCalledTimes(1)
    expect(onAddTag).toHaveBeenCalledTimes(1)
  })

  it('Enter adds nothing when the name typed is a tag the page has', async () => {
    const onAddTag = vi.fn()
    const onCreateTag = vi.fn()
    const user = userEvent.setup()
    const work = { id: 'T_WORK', name: 'work' }
    const homework = { id: 'T_HOME', name: 'homework' }
    const picker = (tagQuery: string, availableTags: TagEntry[]) => (
      <PageTagSection
        {...defaultProps}
        showTagPicker
        appliedTags={[work]}
        tagQuery={tagQuery}
        availableTags={availableTags}
        allTags={[work, homework]}
        onAddTag={onAddTag}
        onCreateTag={onCreateTag}
      />
    )
    const { rerender } = render(picker(' Work ', [homework]))
    await user.type(screen.getByLabelText('Search tags'), '{Enter}')
    rerender(picker('Work', []))
    await user.type(screen.getByLabelText('Search tags'), '{Enter}')

    expect(onAddTag).not.toHaveBeenCalled()
    expect(onCreateTag).not.toHaveBeenCalled()

    // Part of its name still takes the first match.
    rerender(picker('wor', [homework]))
    await user.type(screen.getByLabelText('Search tags'), '{Enter}')
    expect(onAddTag.mock.calls).toEqual([['T_HOME']])

    // So does another tag of the same name, as two devices can each make one.
    rerender(picker('work', [homework, { id: 'T_WORK_2', name: 'Work' }]))
    await user.type(screen.getByLabelText('Search tags'), '{Enter}')
    expect(onAddTag.mock.calls.at(-1)).toEqual(['T_WORK_2'])
  })

  it('Enter that ends an input method’s word adds no tag', () => {
    const onAddTag = vi.fn()
    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        tagQuery="wo"
        availableTags={[TAG_1]}
        allTags={[TAG_1]}
        onAddTag={onAddTag}
      />,
    )
    const input = screen.getByLabelText('Search tags')
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(onAddTag).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onAddTag).toHaveBeenCalledTimes(1)
  })

  it('Enter with nothing typed adds no tag', async () => {
    const onAddTag = vi.fn()
    const user = userEvent.setup()
    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        tagQuery=""
        availableTags={[TAG_1]}
        allTags={[TAG_1]}
        onAddTag={onAddTag}
      />,
    )
    await user.type(screen.getByLabelText('Search tags'), '{Enter}')
    expect(onAddTag).not.toHaveBeenCalled()
  })

  it('calls onTagPickerChange when add tag button is clicked', async () => {
    const onTagPickerChange = vi.fn()
    const user = userEvent.setup()

    render(<PageTagSection {...defaultProps} onTagPickerChange={onTagPickerChange} />)

    await user.click(screen.getByRole('button', { name: /add tag/i }))

    await waitFor(() => {
      expect(onTagPickerChange).toHaveBeenCalled()
    })
  })
})

describe('PageTagSection ', () => {
  it('remove-tag button keeps the chip’s size, its 44 px target an invisible hit area', () => {
    render(<PageTagSection {...defaultProps} appliedTags={[TAG_1]} allTags={[TAG_1]} />)

    const removeBtn = screen.getByRole('button', { name: /remove tag urgent/i })
    expect(removeBtn.className).toContain('touch-hit-area')
    expect(removeBtn.className).not.toContain('coarse:h-(--touch-target)')
  })

  it('remove-tag button keeps focus-visible ring tokens', () => {
    render(<PageTagSection {...defaultProps} appliedTags={[TAG_1]} allTags={[TAG_1]} />)

    const removeBtn = screen.getByRole('button', { name: /remove tag urgent/i })
    expect(removeBtn.className).toContain('focus-ring-visible')
  })

  it('available-tag picker rows render via the Button primitive (focus ring inherited)', () => {
    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        availableTags={[TAG_2]}
        allTags={[TAG_1, TAG_2]}
      />,
    )

    // The Button primitive applies its own focus-visible ring; assert the row
    // is a real <button> with the variant ring tokens applied.
    const tagBtn = screen.getByRole('button', { name: /^review$/ })
    expect(tagBtn.className).toContain('focus-ring-visible')
  })

  it('"Create tag" row renders via the Button primitive (focus ring inherited)', () => {
    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        tagQuery="newtag"
        availableTags={[]}
        allTags={[TAG_1]}
      />,
    )

    const createBtn = screen.getByRole('button', { name: /Create "newtag"/i })
    expect(createBtn.className).toContain('focus-ring-visible')
  })
})

describe('PageTagSection emoji insert (#286)', () => {
  it('renders an Insert emoji affordance in the tag picker', () => {
    render(<PageTagSection {...defaultProps} showTagPicker allTags={[]} />)

    expect(screen.getByRole('button', { name: /insert emoji/i })).toBeInTheDocument()
  })

  it('splices the picked emoji into the tag-name input at the caret', async () => {
    const onTagQueryChange = vi.fn()
    const user = userEvent.setup()

    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        tagQuery="ab"
        allTags={[]}
        onTagQueryChange={onTagQueryChange}
      />,
    )

    // Caret at end of "ab" (the controlled input renders value="ab").
    const input = screen.getByLabelText<HTMLInputElement>('Search tags')
    input.setSelectionRange(2, 2)

    await user.click(screen.getByRole('button', { name: /insert emoji/i }))
    await user.click(screen.getByTestId('mock-emoji-pick'))

    expect(onTagQueryChange).toHaveBeenCalledWith('ab\u{1F680}')
  })

  it('keeps the tag picker open while the emoji dialog is open', async () => {
    const onTagPickerChange = vi.fn()
    const user = userEvent.setup()

    render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        allTags={[]}
        onTagPickerChange={onTagPickerChange}
      />,
    )

    await user.click(screen.getByRole('button', { name: /insert emoji/i }))
    // The emoji dialog is open; a close request on the underlying tag popover
    // must be suppressed (no onTagPickerChange(false)).
    expect(onTagPickerChange).not.toHaveBeenCalledWith(false)
  })
})

describe('PageTagSection picker close focus', () => {
  // Radix refocuses the trigger one timer after the picker unmounts. The timer
  // is held here until a block editor has the focus, the order a busy main
  // thread produces by chance when the user clicks into a block as the picker
  // closes on its create.
  function closeHoldingZeroDelayTimers(rerender: (ui: ReactElement) => void): () => void {
    const held: Array<() => void> = []
    const realSetTimeout = window.setTimeout.bind(window)
    vi.spyOn(window, 'setTimeout').mockImplementation(((
      fn: () => void,
      ms?: number,
      ...rest: unknown[]
    ) => {
      if (!ms) {
        held.push(fn)
        return 0
      }
      return realSetTimeout(fn, ms, ...rest)
    }) as typeof window.setTimeout)
    act(() => {
      rerender(<PageTagSection {...defaultProps} showTagPicker={false} />)
    })
    return () => {
      act(() => {
        for (const fn of held.splice(0)) fn()
      })
      vi.mocked(window.setTimeout).mockRestore()
    }
  }

  it('leaves the focus on the block editor it moved to while the picker closed', () => {
    const { rerender } = render(<PageTagSection {...defaultProps} showTagPicker />)
    const editor = document.createElement('div')
    editor.contentEditable = 'true'
    editor.tabIndex = 0
    document.body.append(editor)

    const release = closeHoldingZeroDelayTimers(rerender)
    editor.focus()
    release()

    expect(screen.queryByLabelText('Search tags')).not.toBeInTheDocument()
    expect(editor).toHaveFocus()
    editor.remove()
  })

  it('returns the focus to the Add tag button when the close left it nowhere', () => {
    const { rerender } = render(<PageTagSection {...defaultProps} showTagPicker />)

    const release = closeHoldingZeroDelayTimers(rerender)
    expect(document.activeElement).toBe(document.body)
    release()

    expect(screen.getByRole('button', { name: /add tag/i })).toHaveFocus()
  })
})

describe('PageTagSection accessibility', () => {
  it('has no a11y violations with tags', async () => {
    const { container } = render(
      <PageTagSection {...defaultProps} appliedTags={[TAG_1]} allTags={[TAG_1, TAG_2]} />,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations with picker open', async () => {
    const { container } = render(
      <PageTagSection
        {...defaultProps}
        showTagPicker
        availableTags={[TAG_2, TAG_3]}
        allTags={[TAG_1, TAG_2, TAG_3]}
      />,
    )

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })
})
