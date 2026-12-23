import type * as React from 'react'

import { cn } from '@/lib/utils'

const Skeleton = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    data-slot="skeleton"
    className={cn('appear-late motion-safe:animate-pulse rounded-md bg-muted', className)}
    {...props}
  />
)

Skeleton.displayName = 'Skeleton'

export { Skeleton }
