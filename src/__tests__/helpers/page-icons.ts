import { pageIconsQueryKey } from '@/lib/page-icons'
import { queryClient } from '@/lib/query-client'

/**
 * Show `icons` (page id → emoji) as `spaceId`'s page icons from a suite's first render on. The
 * read itself is covered in `src/hooks/__tests__/usePageIcons.test.tsx`.
 */
export function seedPageIcons(spaceId: string, icons: Readonly<Record<string, string>>): void {
  queryClient.setQueryData(pageIconsQueryKey(spaceId), new Map(Object.entries(icons)))
}
