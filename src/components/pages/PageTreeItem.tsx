/**
 * PageTreeItem — a page or folder in the tree of child pages at the bottom of
 * a page (`PagesTreeSection`), with what is in it below.
 */

import { Plus } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DuplicateTitleCue } from '@/components/common/DuplicateTitleCue'
import { NewTabTarget } from '@/components/common/NewTabTarget'
import { PageIcon } from '@/components/common/PageIcon'
import { ChevronToggle } from '@/components/ui/chevron-toggle'
import { TruncatedText } from '@/components/ui/truncated-text'
import type { PageTreeNode } from '@/lib/page-tree'
import { cn } from '@/lib/utils'

export interface PageTreeItemProps {
  node: PageTreeNode
  depth: number
  onNavigate: (pageId: string, title: string) => void
  onCreateUnder: (namespacePath: string) => void
}

const ROW_CLASS =
  'min-w-0 flex-1 text-left py-1 text-sm hover:bg-accent/50 active:bg-accent/70 rounded-sm focus-ring-visible coarse:min-h-(--touch-target)'

export function PageTreeItem({ node, depth, onNavigate, onCreateUnder }: PageTreeItemProps) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(true) // folders start open
  const { pageId, fullPath } = node
  const isFolder = node.children.length > 0
  const toggle = () => setExpanded(!expanded)

  return (
    <div>
      <div className="group flex items-center" style={{ paddingLeft: `${depth * 16}px` }}>
        {isFolder && pageId && (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={expanded}
            aria-label={t('pageTree.pagesIn', { path: fullPath })}
            className="px-2 py-1 text-sm text-muted-foreground hover:bg-accent/50 active:bg-accent/70 rounded-sm flex items-center justify-center focus-ring-visible touch-target"
          >
            <ChevronToggle isExpanded={expanded} />
          </button>
        )}
        {pageId ? (
          <NewTabTarget pageId={pageId} title={fullPath}>
            <button
              type="button"
              className={cn(ROW_CLASS, 'flex items-center gap-2', isFolder ? 'px-1' : 'px-2')}
              onClick={() => onNavigate(pageId, fullPath)}
            >
              <PageIcon pageId={pageId} />
              <TruncatedText text={node.name} data-page-title={fullPath}>
                {node.name}
              </TruncatedText>
            </button>
          </NewTabTarget>
        ) : (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={expanded}
            className={cn(ROW_CLASS, 'flex items-center gap-1 px-2 text-muted-foreground')}
          >
            <ChevronToggle isExpanded={expanded} />
            {node.name}
          </button>
        )}
        {pageId && node.duplicateTitle && <DuplicateTitleCue pageId={pageId} />}
        {isFolder && (
          <button
            type="button"
            className="h-5 w-5 flex items-center justify-center rounded-sm hover:bg-accent focus-ring-visible coarse:h-(--touch-target) coarse:w-(--touch-target) active:bg-accent active:scale-95"
            aria-label={t('pageTree.createUnder', { path: fullPath })}
            onClick={() => onCreateUnder(fullPath)}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {expanded &&
        node.children.map((child) => (
          <PageTreeItem
            // `fullPath` is shared by duplicate-title siblings,
            // so it is not a usable React key; `nodeKey` is set on
            // exactly those nodes.
            key={child.nodeKey ?? child.fullPath}
            node={child}
            depth={depth + 1}
            onNavigate={onNavigate}
            onCreateUnder={onCreateUnder}
          />
        ))}
    </div>
  )
}
