import type React from 'react'
import { useTranslation } from 'react-i18next'

import { ListErrorState } from '@/components/common/ListViewState'
import { usePageBlockStore, usePageBlockStoreApi } from '@/stores/page-blocks'

/**
 * A page's blocks and what adds to them, or in their place that the page could
 * not be read: it would look empty, and be written to as if it were.
 */
export function PageLoadGate({ children }: { children: React.ReactNode }): React.ReactNode {
  const { t } = useTranslation()
  const store = usePageBlockStoreApi()
  const loadFailed = usePageBlockStore((s) => s.loadFailed)
  if (!loadFailed) return children
  return (
    <ListErrorState
      error={t('error.loadBlocksFailed')}
      onRetry={() => void store.getState().load()}
    />
  )
}
