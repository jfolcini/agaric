/**
 * usePageBrowserFolders — the folders of the Pages view: which are folded,
 * kept per space on this device, and how many pages each holds.
 */

import { useQuery } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'

import type { FolderState } from '@/hooks/usePageBrowserGrouping'
import { pageIndexQuery } from '@/lib/page-index'
import { countPagesByFolder } from '@/lib/page-tree'
import { PREFERENCES, usePreference } from '@/lib/preferences'
import { queryClient } from '@/lib/query-client'

export function usePageBrowserFolders({
  spaceId,
  hasFolders,
  expandAll,
}: {
  spaceId: string | null
  /** Some page of the list is in a folder. */
  hasFolders: boolean
  expandAll: boolean
}): {
  folders: FolderState
  toggleFolder: (path: string) => void
  /** By the folder's path; empty until known. */
  folderCounts: ReadonlyMap<string, number>
} {
  const [foldedPaths, setFoldedPaths] = usePreference(PREFERENCES.pagesFolded, spaceId ?? '')
  const folders = useMemo<FolderState>(
    () => ({ folded: new Set(foldedPaths), expandAll }),
    [foldedPaths, expandAll],
  )
  const toggleFolder = useCallback(
    (path: string) =>
      setFoldedPaths((prev) =>
        prev.includes(path) ? prev.filter((folded) => folded !== path) : [...prev, path],
      ),
    [setFoldedPaths],
  )

  // Counted over every page of the space: the list has loaded only some of them. A list with a
  // folder in it is a space's.
  const { data } = useQuery({ ...pageIndexQuery(spaceId ?? ''), enabled: hasFolders }, queryClient)
  const folderCounts = useMemo(() => countPagesByFolder(data ?? []), [data])

  return { folders, toggleFolder, folderCounts }
}
