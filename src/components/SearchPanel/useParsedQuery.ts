import { useMemo } from 'react'

import { useToday } from '@/hooks/useToday'
import { parse, type SearchQueryAST } from '@/lib/search-query'

/**
 * `query` parsed, and parsed again on a new day: `due:tomorrow` is another one then. In a `.ts`
 * file, as the React Compiler drops a dependency it does not see read.
 */
export function useParsedQuery(query: string): SearchQueryAST {
  const today = useToday()
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- `parse` reads the clock itself
  return useMemo(() => parse(query), [query, today])
}
