/**
 * Pure utility for converting a flat page list into a hierarchical tree
 * structure based on namespace separators (/).
 *
 * Titles are NOT unique (pages are ULID-keyed blocks), so a path does not
 * identify a node: two pages sharing a title produce two sibling nodes
 * with the same `fullPath`, told apart by `nodeKey`. See `PageTreeNode`.
 */

export interface PageTreeNode {
  name: string // segment name (e.g., "work" or "project-alpha")
  fullPath: string // full page name (e.g., "work/project-alpha")
  pageId?: string // only set for leaf pages that exist
  /**
   * Unique React key / DOM-id fragment for this node.
   *
   * `fullPath` alone (`key={child.fullPath}`,
   * `id={`page-row-${node.fullPath}`}`) is only unique while page
   * titles are. They are not: pages are ULID-keyed and nothing stops two
   * of them sharing a title, so a duplicate emits a SIBLING node with the
   * same `name`/`fullPath` (see below) and the path stops identifying a
   * row. `nodeKey` is absent on the node that owns the path — consumers
   * read `node.nodeKey ?? node.fullPath` — and present only on the extra
   * siblings, so the common case keeps the readable path-based key and
   * every existing hand-built `PageTreeNode` fixture stays valid.
   */
  nodeKey?: string
  /**
   * Set on EVERY node of a duplicate-title group, the first one
   * included, so the UI can render a disambiguating cue on all of them
   * rather than making the second copy look like the odd one out.
   */
  duplicateTitle?: boolean
  children: PageTreeNode[]
}

/**
 * Characters that would change how the backend parses a glob entry:
 * `prepare_globs` splits an entry on top-level commas, brace-expands
 * `{a,b}`, treats `[...]` as a character class, rejects unbalanced
 * brackets, nested braces and escapes, and trims each entry, so a space at
 * the start of a title would be lost.
 */
const GLOB_SIGNIFICANT = /^\s|[,{}[\]\\*?]/g

/**
 * A `PathGlob` pattern matching every page under `title`'s folder. Each
 * glob-significant character becomes `?` (exactly one character), and the
 * backend ignores case, so it can match a page beside the folder too.
 */
export function descendantGlob(title: string): string {
  return `${title.replace(GLOB_SIGNIFICANT, '?')}/*`
}

/** The parts of a page's path. The slashes of an address (`https://…`) separate none. */
export function pathParts(path: string): string[] {
  return path.split(/\/(?<!:\/(?=\/)|:\/\/)/)
}

/** `path` with each part trimmed and the empty ones left out; empty when nothing remains. */
export function cleanPath(path: string): string {
  return pathParts(path)
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .join('/')
}

/** A page name as typed: a clean path, whose slash at the end stays to ask for a page in that folder. */
export function typedPageName(raw: string): string {
  const path = cleanPath(raw)
  return path !== '' && raw.trim().endsWith('/') ? `${path}/` : path
}

export function buildPageTree(
  pages: Array<{ id: string; content: string | null }>,
  /** What makes two segments the same node; tag names nest in any case. */
  segmentKey: (segment: string) => string = (segment) => segment,
): PageTreeNode[] {
  const root: PageTreeNode[] = []
  // Keep a parallel `name → node` index per level so the inner
  // lookup is O(1) instead of `current.find(...)` over `current.length`.
  // The index is keyed off the `children` array reference (using the root
  // array as the top-level key) and never escapes this function, so the
  // returned `PageTreeNode` shape is unchanged for consumers.
  const indexByLevel = new Map<PageTreeNode[], Map<string, PageTreeNode>>()
  indexByLevel.set(root, new Map())

  for (const page of pages) {
    const path = page.content ?? 'Untitled'
    const segments = pathParts(path)
    let current = root

    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i] as string
      const fullPath = segments.slice(0, i + 1).join('/')
      const index = indexByLevel.get(current) as Map<string, PageTreeNode>
      let node = index.get(segmentKey(segment))

      if (!node) {
        node = { name: segment, fullPath, children: [] }
        current.push(node)
        index.set(segmentKey(segment), node)
        indexByLevel.set(node.children, new Map())
      }

      if (i === segments.length - 1) {
        if (node.pageId === undefined) {
          node.pageId = page.id
        } else {
          // Title collision. This used to be a bare
          // `node.pageId = page.id`, i.e. last-writer-wins: the second
          // page with a given title took over the first one's node and
          // the first became unreachable (41 of 286 live pages on the
          // reporting vault). Emit a SIBLING node instead so both pages
          // get a row of their own.
          //
          // The duplicate is deliberately NOT registered in `index`: the
          // first node keeps ownership of the namespace, so a later
          // `work/tasks` still merges into the same `work` node and the
          // hybrid case (a page named `work` that also parents others)
          // behaves exactly as before.
          node.duplicateTitle = true
          current.push({
            name: segment,
            fullPath,
            pageId: page.id,
            // Unique among siblings because page ids are: `fullPath` is
            // shared with the twin, the id is not.
            nodeKey: `${fullPath}#${page.id}`,
            duplicateTitle: true,
            children: [],
          })
        }
      }

      current = node.children
    }
  }

  return root
}

/** How many of `pages` each folder holds, at any depth, by the folder's path. */
export function countPagesByFolder(
  pages: ReadonlyArray<{ content: string | null }>,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()
  for (const { content } of pages) {
    const title = content ?? ''
    for (let slash = title.indexOf('/'); slash !== -1; slash = title.indexOf('/', slash + 1)) {
      const path = title.slice(0, slash)
      counts.set(path, (counts.get(path) ?? 0) + 1)
    }
  }
  return counts
}
