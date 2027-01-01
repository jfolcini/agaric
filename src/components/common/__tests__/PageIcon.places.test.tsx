/**
 * Every list that names a page shows the page's icon before the name, in the place of the row's
 * page glyph where it has one, and calls its controls what it called them without the icon.
 */

import { render, screen } from '@testing-library/react'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock } from '@/__tests__/fixtures'
import { seedBookmarks } from '@/__tests__/helpers/bookmarks'
import { seedPageIcons } from '@/__tests__/helpers/page-icons'
import { CollapsibleGroupList } from '@/components/common/CollapsibleGroupList'
import { RecentPagesGroup } from '@/components/common/command-palette/RecentPagesGroup'
import { ResultCard } from '@/components/common/ResultCard'
import { BookmarksSection } from '@/components/layout/BookmarksSection'
import { QuickAccessBar } from '@/components/layout/QuickAccessBar'
import { TabBar } from '@/components/layout/TabBar'
import { TabSwitcherList } from '@/components/layout/TabSwitcherList'
import { PageRow } from '@/components/PageBrowser/PageRow'
import { PageTreeItem } from '@/components/pages/PageTreeItem'
import { SearchModeGroups } from '@/components/palette/SearchModeGroups'
import { SearchResultBlockRow } from '@/components/search/SearchResultBlockRow'
import { Command, CommandList } from '@/components/ui/command'
import { SidebarProvider } from '@/components/ui/sidebar'
import { t } from '@/lib/i18n'
import { useNavigationStore } from '@/stores/navigation'
import { useRecentPagesStore } from '@/stores/recent-pages'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

const SPACE = 'SPACE_A'
const TITLE = 'Garden'
const TABS = [
  // The page a tab shows is the last of its stack.
  {
    id: '0',
    pageStack: [
      { pageId: 'FIRST', title: 'First' },
      { pageId: 'OTHER', title: 'Other' },
      { pageId: 'P1', title: TITLE },
    ],
    label: TITLE,
  },
  { id: '1', pageStack: [], label: '' },
]
const noop = () => {}

const inPalette = (group: React.ReactElement) => (
  <Command label="Palette">
    <CommandList>{group}</CommandList>
  </Command>
)

const treeNode = (children: string[]) => (
  <PageTreeItem
    node={{
      name: TITLE,
      fullPath: TITLE,
      pageId: 'P1',
      children: children.map((name) => ({ name, fullPath: `${TITLE}/${name}`, children: [] })),
    }}
    depth={0}
    onNavigate={noop}
    onCreateUnder={noop}
  />
)

const recents = (bookmarked: string[]) =>
  inPalette(
    <RecentPagesGroup
      recents={[{ id: 'P1', title: TITLE, visitedAt: '2026-11-04T00:00:00Z' }]}
      onSelect={noop}
      bookmarkedIds={new Set(bookmarked)}
      onToggleBookmark={noop}
      t={t}
    />,
  )

/** Each place, and whether the icon stands in for a glyph there. */
const PLACES: Array<[string, () => React.ReactElement, boolean]> = [
  ['a page of Pages inside', () => treeNode([]), false],
  ['a page of Pages inside with pages under it', () => treeNode(['Beds']), false],
  [
    'a Pages row',
    () => (
      <PageRow
        pageId="P1"
        rowId="page-row-0"
        title={TITLE}
        filterText=""
        name={undefined}
        depth={0}
        expanded={undefined}
        folderCount={undefined}
        foldDisabled={false}
        virtualRowIndex={0}
        virtualRowStart={0}
        measureElement={undefined}
        pageIndex={0}
        focusedIndex={-1}
        starred={false}
        showAliasBadge={false}
        duplicateTitle={false}
        lastModifiedAt={null}
        inboundLinkCount={0}
        sortedByCreation={false}
        childBlockCount={0}
        multiSelected={false}
        selectionActive={false}
        onToggleMultiSelect={noop}
        onSelect={noop}
        onToggleStar={noop}
        onToggleFolder={noop}
        menuItems={() => []}
        viewport={{
          createObserveRef: () => noop,
          isOffscreen: () => false,
          getHeight: () => undefined,
          subscribe: () => noop,
          subscribeWindow: () => noop,
          getWindowVersion: () => 0,
        }}
      />
    ),
    false,
  ],
  ['a recent page of the palette', () => recents([]), true],
  ['a bookmarked recent page of the palette', () => recents(['P1']), true],
  [
    'a page the palette found',
    () =>
      inPalette(
        <SearchModeGroups
          groups={[
            {
              pageId: 'P1',
              pageTitle: TITLE,
              hasPageNameMatch: true,
              matches: [],
              surplus: 0,
              score: 1,
            },
          ]}
          query=""
          linkMode={false}
          onNavigatePage={noop}
          onNavigateBlock={noop}
          onEscalateToMore={noop}
          t={t}
        />,
      ),
    true,
  ],
  [
    'a page heading of grouped results',
    () => (
      <CollapsibleGroupList
        groups={[{ page_id: 'P1', page_title: TITLE, blocks: [] }]}
        expandedGroups={{}}
        onToggleGroup={noop}
        untitledLabel="Untitled"
        renderBlock={() => null}
      />
    ),
    false,
  ],
  [
    'a page found by its alias',
    () => (
      <ResultCard
        block={makeBlock({ id: 'P1', block_type: 'page', content: TITLE })}
        onClick={noop}
      />
    ),
    false,
  ],
  [
    'a page Search found by its name',
    () => (
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/no-noninteractive-element-to-interactive-role -- as in the Search view
      <ul role="listbox" aria-label="Results">
        <SearchResultBlockRow
          row={{ ...makeBlock({ id: 'P1', block_type: 'page', content: TITLE }), snippet: null }}
          isFocused={false}
          onClick={noop}
        />
      </ul>
    ),
    false,
  ],
  [
    'a bookmark of the sidebar',
    () => (
      <SidebarProvider>
        <BookmarksSection />
      </SidebarProvider>
    ),
    true,
  ],
  ['a recent page of the strip', () => <QuickAccessBar />, false],
  ['a tab', () => <TabBar />, false],
  [
    'a row of the tab list',
    () => (
      <TabSwitcherList
        tabs={TABS}
        activeTabIndex={0}
        displayLabel={(path) => path}
        onActivate={noop}
        onClose={noop}
      />
    ),
    false,
  ],
]

/** The accessible name of every control on screen, collected by a matcher that takes none. */
function controlNames(): string[] {
  const names: string[] = []
  const collect = (name: string) => {
    names.push(name)
    return false
  }
  for (const role of ['button', 'link', 'tab', 'option', 'row'])
    screen.queryAllByRole(role, { name: collect })
  return names
}
/** The axe rules `container` breaks, turned off: a row drawn without its grid breaks one. */
async function withoutBrokenRules(container: Element) {
  const { violations } = await axe(container)
  return { rules: Object.fromEntries(violations.map(({ id }) => [id, { enabled: false }])) }
}
const glyphs = () => document.querySelectorAll('svg').length

beforeEach(() => {
  vi.clearAllMocks()
  useSpaceStore.setState({ currentSpaceId: SPACE })
  useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: true })
  useResolveStore.getState().batchSet([{ id: 'P1', title: TITLE, deleted: false }])
  seedBookmarks(SPACE, new Map([['P1', 1]]))
  useRecentPagesStore.setState({ recentPages: [], recentPagesBySpace: {}, rawKeysMerged: true })
  useRecentPagesStore.getState().recordVisit({ pageId: 'P1', title: TITLE })
  useNavigationStore.setState({ currentView: 'journal', selectedBlockId: null })
})

describe('a page icon', () => {
  it.each(PLACES)('stands before the name of %s', async (what, place, replacesGlyph) => {
    // The strip of recent pages gives way to a bar of two tabs.
    useTabsStore.setState({
      tabs: what === 'a tab' ? TABS : [{ id: '0', pageStack: [], label: '' }],
      activeTabIndex: 0,
    })
    const bare = render(place())
    const names = controlNames()
    const bareGlyphs = glyphs()
    expect(names.some((name) => name.includes(TITLE))).toBe(true)
    const options = await withoutBrokenRules(bare.container)
    bare.unmount()

    seedPageIcons(SPACE, { P1: '🌱' })
    const { container } = render(place())

    const icons = container.querySelectorAll('[data-page-icon]')
    expect(icons).toHaveLength(1)
    expect(icons[0]?.compareDocumentPosition(screen.getAllByText(TITLE)[0] as Node) ?? 0).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(controlNames()).toEqual(names)
    expect(await axe(container, options)).toHaveNoViolations()
    expect(glyphs()).toBe(replacesGlyph ? bareGlyphs - 1 : bareGlyphs)
  })
})
