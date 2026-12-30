/**
 * FolderRow — the Pages-view row of a folder that is no page itself: the first
 * parts of its pages' titles. The whole row folds it; it is as tall as the page
 * rows around it and starts where they do. Its menu renames the folder and makes
 * a page in it.
 */

import { Plus } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { HighlightMatch } from '@/components/common/HighlightMatch'
import { NewTabTarget, type TargetMenuItem } from '@/components/common/NewTabTarget'
import { FolderCount, FolderToggle, virtualRowStyle } from '@/components/PageBrowser/folder-parts'
import { Button } from '@/components/ui/button'
import { listRowVariants } from '@/components/ui/list-item'
import { TruncatedText } from '@/components/ui/truncated-text'
import { cn } from '@/lib/utils'

interface FolderRowProps {
  rowId: string
  virtualRowIndex: number
  virtualRowStart: number
  measureElement: (node: Element | null) => void
  focused: boolean
  name: string
  path: string
  depth: number
  expanded: boolean
  /** How many pages it holds, once known. */
  count: number | undefined
  /** A filter shows every folder's pages, so none folds. */
  foldDisabled: boolean
  filterText: string
  onToggleFolder: (path: string) => void
  onCreateUnder: (path: string) => void
  menuItems: (path: string) => TargetMenuItem[]
}

export function FolderRow({
  rowId,
  virtualRowIndex,
  virtualRowStart,
  measureElement,
  focused,
  name,
  path,
  depth,
  expanded,
  count,
  foldDisabled,
  filterText,
  onToggleFolder,
  onCreateUnder,
  menuItems,
}: FolderRowProps): React.ReactElement {
  const { t } = useTranslation()
  return (
    <NewTabTarget
      pageId={null}
      title={path}
      items={menuItems(path)}
      menuTitle={t('pageBrowser.folderActions')}
    >
      <div
        id={rowId}
        data-index={virtualRowIndex}
        ref={measureElement}
        data-page-folder={path}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- CSS-grid row inside role="grid"; a real <tr> needs a <table> and breaks the flex layout
        role="row"
        aria-selected={focused}
        tabIndex={-1}
        className={cn(listRowVariants({ className: 'w-full text-sm' }), focused && 'list-cursor')}
        style={virtualRowStyle(virtualRowStart)}
      >
        {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/control-has-associated-label -- gridcell focus is delegated to the button, which names the cell; CSS-grid cell would break as a <td> without a <table> */}
        <div role="gridcell" className="flex min-w-0 flex-1 items-center self-stretch">
          <FolderToggle
            expanded={expanded}
            disabled={foldDisabled}
            depth={depth}
            className="min-w-0 flex-1 text-muted-foreground"
            onClick={() => onToggleFolder(path)}
          >
            <TruncatedText text={name}>
              <HighlightMatch text={name} filterText={filterText} />
            </TruncatedText>
            <span className="ml-1 inline-flex">
              <FolderCount count={count} />
            </span>
          </FolderToggle>
        </div>
        {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- gridcell focus is delegated to the button; CSS-grid cell would break as a <td> without a <table> */}
        <div role="gridcell" className="flex shrink-0 items-center coarse:-my-2.5">
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground focus-visible:-outline-offset-3"
            aria-label={t('pageTree.createUnder', { path })}
            onClick={() => onCreateUnder(path)}
          >
            <Plus />
          </Button>
        </div>
      </div>
    </NewTabTarget>
  )
}
