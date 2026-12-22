import { FileText } from 'lucide-react'
import type { ReactElement } from 'react'

import { EmptyState } from '@/components/common/EmptyState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { listCardVariants } from '@/components/ui/list-item'

const VARIANTS = ['text', 'button', 'list-row'] as const

export function ViewStates(): ReactElement {
  return (
    <div
      className="grid max-w-full gap-6"
      style={{
        width: '56rem',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(20rem, 100%), 1fr))',
      }}
    >
      <div className={listCardVariants()}>
        <EmptyState
          icon={FileText}
          message="No pages yet"
          description="A page holds blocks about one thing."
          action={
            <Button size="sm" className="mt-4">
              New page
            </Button>
          }
        />
      </div>
      <div className={listCardVariants()}>
        <EmptyState icon={FileText} message="Nothing here, compact" compact />
        <EmptyState message="Without an icon" compact />
      </div>
      {/* `loading` off: a busy region is what the tour waits for to go. */}
      {VARIANTS.map((variant) => (
        <LoadingSkeleton key={variant} variant={variant} loading={false} />
      ))}
      <LoadMoreButton hasMore loading={false} onLoadMore={() => undefined} />
      <LoadMoreButton
        hasMore
        loading={false}
        onLoadMore={() => undefined}
        loadedCount={50}
        totalCount={312}
      />
    </div>
  )
}
