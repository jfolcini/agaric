/**
 * Where a page's icon stands before its name outside the frame: links, the `[[` list, the zoom
 * bar, a row's page name. `invoke` is routed through the tauri mock.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { FileText } from 'lucide-react'
import { useRef } from 'react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { answerInvokeFromMock } from '@/__tests__/helpers/invoke'
import { BlockListItem } from '@/components/editor/BlockListItem'
import { BlockZoomBar } from '@/components/editor/BlockZoomBar'
import { renderRichContent } from '@/components/RichContentRenderer'
import { BlockLink } from '@/editor/extensions/block-link'
import { SuggestionList } from '@/editor/SuggestionList'
import { useGraphSimulation } from '@/hooks/useGraphSimulation'
import { setPageIcon } from '@/hooks/usePageIcons'
import type { GraphEdge, GraphNode } from '@/lib/graph-types'
import { t } from '@/lib/i18n'
import { queryClient } from '@/lib/query-client'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'

const QN = SEED_IDS.PAGE_QUICK_NOTES
const PROJ = SEED_IDS.PAGE_PROJECTS

const setIcon = (id: string, icon: string | null) => act(async () => setPageIcon(id, icon))
const icons = (root: Element) =>
  [...root.querySelectorAll('[data-page-icon]')].map((el) => el.textContent)

beforeEach(async () => {
  vi.clearAllMocks()
  queryClient.clear()
  await answerInvokeFromMock(vi.mocked(invoke))
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  await setIcon(QN, '🌱')
})

describe('a static link', () => {
  it('carries its page’s icon outside its text and its name', async () => {
    const { container } = render(
      <div>{renderRichContent(`[[${QN}]] [[${PROJ}]]`, { resolveBlockTitle: (id) => id })}</div>,
    )
    const [withIcon, without] = screen.getAllByTestId('block-link-chip') as [
      HTMLElement,
      HTMLElement,
    ]
    await waitFor(() => expect(withIcon).toHaveAttribute('data-icon', '🌱'))
    expect(withIcon).toHaveTextContent(new RegExp(`^${QN}$`))
    expect(without).not.toHaveAttribute('data-icon')
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('a link to a page of another space', () => {
  it('shows no icon', async () => {
    const { rerender } = render(<div>{renderRichContent(`[[${QN}]]`, {})}</div>)
    const chip = () => screen.getByTestId('block-link-chip')
    await waitFor(() => expect(chip()).toHaveAttribute('data-icon', '🌱'))
    act(() => {
      useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_WORK })
    })
    rerender(<div>{renderRichContent(`[[${QN}]]`, {})}</div>)
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(chip()).not.toHaveAttribute('data-icon')
  })
})

describe('a link in the editor', () => {
  function build(id: string): { editor: Editor; chip: HTMLElement } {
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: [Document, Paragraph, Text, BlockLink.configure({ resolveTitle: (i) => i })],
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'block_link', attrs: { id } }] }],
      },
    })
    onTestFinished(() => editor.destroy())
    return { editor, chip: editor.view.dom.querySelector('.block-link-chip') as HTMLElement }
  }

  const listeners = () =>
    queryClient
      .getQueryCache()
      .find({ queryKey: ['pageIcons'], exact: false })
      ?.getObserversCount()

  it('is redrawn when the icon is set, changed and removed, and never holds it as text', async () => {
    const { chip } = build(QN)
    await waitFor(() => expect(chip.dataset['icon']).toBe('🌱'))
    await setIcon(QN, '🌳')
    expect(chip.dataset['icon']).toBe('🌳')
    expect(chip.textContent).toBe(QN)
    await setIcon(QN, null)
    expect(chip.hasAttribute('data-icon')).toBe(false)
  })

  it('shows the icon of the page it points to now', async () => {
    await setIcon(PROJ, '🚀')
    const { editor, chip } = build(QN)
    await waitFor(() => expect(chip.dataset['icon']).toBe('🌱'))
    act(() => {
      editor.view.dispatch(editor.state.tr.setNodeAttribute(1, 'id', PROJ))
    })
    // The same chip, updated in place.
    expect(editor.view.dom.contains(chip)).toBe(true)
    expect(chip.dataset['icon']).toBe('🚀')
    expect(listeners()).toBe(1)
  })

  it('stops listening when it goes', () => {
    const { editor } = build(QN)
    expect(listeners()).toBe(1)
    editor.destroy()
    expect(listeners()).toBe(0)
  })
})

describe('the [[ list', () => {
  it('shows a page’s icon in place of the page glyph, outside the option’s name', async () => {
    render(
      <SuggestionList
        items={[
          { id: QN, label: 'Quick Notes', icon: FileText },
          { id: PROJ, label: 'Projects', icon: FileText },
        ]}
        command={() => {}}
      />,
    )
    const option = screen.getByRole('option', { name: 'Quick Notes' })
    await waitFor(() => expect(icons(option)).toEqual(['🌱']))
    expect(option.querySelector('svg')).toBeNull()
    const plain = screen.getByRole('option', { name: 'Projects' })
    expect(icons(plain)).toEqual([])
    expect(plain.querySelector('svg')).not.toBeNull()
  })
})

describe('the graph', () => {
  const nodes: GraphNode[] = [
    {
      id: QN,
      label: 'Quick Notes',
      todo_state: null,
      priority: null,
      due_date: null,
      scheduled_date: null,
      is_template: false,
      is_journal: false,
      backlink_count: 0,
    },
  ]
  const edges: GraphEdge[] = []
  const actions = { select: () => {}, open: () => {}, openInNewTab: () => {} }
  const layout = { read: () => null, keep: () => {} }

  function Graph(): React.ReactElement {
    const svgRef = useRef<SVGSVGElement>(null)
    useGraphSimulation({
      svgRef,
      nodes,
      edges,
      actions,
      currentPageId: null,
      selectedPageId: null,
      layout,
    })
    return <svg ref={svgRef} />
  }

  it('follows an icon set while it is open, in the tooltip', async () => {
    const { container } = render(<Graph />)
    const tooltip = () => container.querySelector('g.node > title')?.textContent
    await waitFor(() => expect(tooltip()).toBe('🌱 Quick Notes'))
    await setIcon(QN, '🌳')
    await waitFor(() => expect(tooltip()).toBe('🌳 Quick Notes'))
  })
})

describe('the zoom bar', () => {
  const bar = (pageId: string) => (
    <BlockZoomBar
      pageId={pageId}
      breadcrumbs={[{ id: 'A', content: 'Section' }]}
      onNavigate={() => {}}
      onZoomToRoot={() => {}}
    />
  )

  it('shows the page’s icon on the button back to the page, and the house without one', async () => {
    const { rerender } = render(bar(QN))
    const home = screen.getByRole('button', { name: t('blockZoom.exitZoom') })
    await waitFor(() => expect(icons(home)).toEqual(['🌱']))
    expect(home.querySelector('svg')).toBeNull()

    rerender(bar(PROJ))
    expect(icons(home)).toEqual([])
    expect(home.querySelector('svg')).not.toBeNull()
  })
})

describe('a row’s page name', () => {
  it('has the page’s icon before it, outside the link’s name', async () => {
    render(
      <ul>
        <BlockListItem content="water them" pageId={QN} pageTitle="Quick Notes" />
      </ul>,
    )
    const link = screen.getByRole('link', { name: 'Quick Notes' })
    await waitFor(() => expect(icons(link)).toEqual(['🌱']))
    expect(link).toHaveAccessibleName('Quick Notes')
  })
})
