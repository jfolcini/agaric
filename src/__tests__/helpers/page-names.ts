/** Pages and aliases for the suites that mount a page matcher (`page-matcher.ts`). */

import { makeBlockRow } from '@/__tests__/fixtures'
import type { TypedInvokeHandlers } from '@/__tests__/helpers/invoke'

export interface NamedPage {
  readonly id: string
  readonly title: string
  readonly aliases?: readonly string[]
}

/** Answers the matcher from `pages`: the title list and the aliases; its text search finds nothing. */
export function pageNameHandlers(pages: readonly NamedPage[] = []): TypedInvokeHandlers {
  return {
    list_all_pages_in_space: () =>
      pages.map(({ id, title }) => makeBlockRow({ id, block_type: 'page', content: title })),
    search_blocks: () => ({ items: [], next_cursor: null, has_more: false, total_count: null }),
    list_page_aliases_by_prefix: (args) =>
      pages.flatMap(({ id, title, aliases = [] }) =>
        aliases
          .filter((alias) => alias.toLowerCase().startsWith(args['prefix'] as string))
          .map((alias): [string, string, string] => [id, alias, title]),
      ),
  }
}
