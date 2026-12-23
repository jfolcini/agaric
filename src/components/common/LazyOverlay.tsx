import { type ReactElement, type ReactNode, Suspense, useState } from 'react'

import { FeatureErrorBoundary } from '@/components/common/FeatureErrorBoundary'
import { useFocusOnClose } from '@/hooks/useFocusOnClose'

/**
 * Mounts an overlay on its first opening, which keeps its lazy chunk off the
 * boot path, and keeps it from then on, so that Radix can play its exit. Each
 * opening is a new one: it starts empty, also while the last is still leaving.
 */
export function LazyOverlay({
  open,
  name,
  nameKey,
  children,
}: {
  open: boolean
  name: string
  nameKey: string
  children: ReactNode
}): ReactElement | null {
  const [wasOpen, setWasOpen] = useState(false)
  const [openings, setOpenings] = useState(0)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setOpenings(openings + 1)
  }
  // After the overlay's own, which knows where the focus belongs.
  useFocusOnClose(open)
  if (openings === 0) return null
  return (
    <FeatureErrorBoundary key={openings} name={name} nameKey={nameKey}>
      <Suspense fallback={null}>{children}</Suspense>
    </FeatureErrorBoundary>
  )
}
