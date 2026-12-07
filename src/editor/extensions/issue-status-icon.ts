/**
 * TipTap extension: the live state of the issue or pull request an external
 * link points to, drawn beside the link as the static render draws it
 * (`RichContentRenderer/marks/text.tsx`).
 *
 * An inline decoration puts `data-issue-state` on the last text of each link
 * whose status is in the query cache, and CSS draws the icon in that text's
 * end padding (`.issue-state-link`, index.css), with `data-issue-label` as the
 * icon's alternative text, so the link's accessible name says the state as the
 * static link's does. A decoration is no part of the
 * document: nothing reaches the stored Markdown, the undo history or a save.
 * An attribute rather than a widget, so the link gains no DOM node the caret,
 * a click or the Markdown revealed around the caret (`markdown-reveal.ts`)
 * would have to step over.
 *
 * Only links on a host configured in Integrations ask for a status
 * (`useIssueStatus.ts`), all of them in one batched request.
 */

import { Extension } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

import { issueStateLabel } from '@/components/IssueStateIcon'
import {
  configuredIntegrations,
  ISSUE_STATUS_QUERY_PREFIX,
  integrationsQueryKey,
  issueStatusHostEnabled,
  issueStatusQueryKey,
  issueStatusQueryOptions,
} from '@/hooks/useIssueStatus'
import type { IssueState, IssueStatus } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'

interface Drawn {
  /** The state of each link the document asks a status for, null while none is known. */
  states: ReadonlyMap<string, IssueState | null>
  decorations: DecorationSet
}

const issueStatusPluginKey = new PluginKey<Drawn>('issueStatusIcon')

/** A link on a configured host, and the last text it covers. */
interface LinkEnd {
  href: string
  from: number
  to: number
}

function linkHref(node: PMNode): string | null {
  const link = node.marks.find((mark) => mark.type.name === 'link')
  return link === undefined ? null : String(link.attrs['href'])
}

function linkEnds(doc: PMNode): LinkEnd[] {
  const integrations = configuredIntegrations()
  if (integrations.length === 0) return []
  const ends: LinkEnd[] = []
  doc.descendants((block, blockPos) => {
    if (!block.inlineContent) return true
    let open: LinkEnd | null = null
    block.forEach((child, offset) => {
      const href = child.isText ? linkHref(child) : null
      // Anything but the same link's text ends the run: its last text is the link's end.
      if (open !== null && href !== open.href) {
        ends.push(open)
        open = null
      }
      if (href === null || !issueStatusHostEnabled(href, integrations)) return
      const from = blockPos + 1 + offset
      open = { href, from, to: from + child.nodeSize }
    })
    if (open !== null) ends.push(open)
    return false
  })
  return ends
}

function draw(doc: PMNode, previous?: Drawn): Drawn {
  const states = new Map<string, IssueState | null>()
  const decorations: Decoration[] = []
  for (const { href, from, to } of linkEnds(doc)) {
    const cached = queryClient.getQueryData<IssueStatus | null>(issueStatusQueryKey(href))
    // An unobserved cache entry is dropped after a while: the icon stays until it is read again.
    const state =
      cached === undefined ? (previous?.states.get(href) ?? null) : (cached?.state ?? null)
    states.set(href, state)
    if (state !== null) {
      decorations.push(
        Decoration.inline(from, to, {
          class: 'issue-state-link',
          'data-issue-state': state,
          'data-issue-label': issueStateLabel(state),
        }),
      )
    }
  }
  return { states, decorations: DecorationSet.create(doc, decorations) }
}

/** Ask for each link's status; a fresh one in the cache costs no request. */
function ask(drawn: Drawn | undefined): void {
  for (const href of drawn?.states.keys() ?? []) {
    queryClient.query(issueStatusQueryOptions(href)).catch((err: unknown) => {
      logger.warn('IssueStatusIcon', 'reading an issue status failed', { href }, err)
    })
  }
}

function createIssueStatusPlugin(): Plugin<Drawn> {
  // Set by `view()`, which TipTap runs as it adds the plugin to the state, before any
  // transaction reaches `apply`.
  let pluginView: EditorView | undefined
  let redrawQueued = false
  // One redraw per task: each status of a batch arrives as its own cache event, and a redraw
  // walks the whole document.
  const redraw = (): void => {
    if (redrawQueued) return
    redrawQueued = true
    setTimeout(() => {
      redrawQueued = false
      // Changing the DOM beside a live composition breaks it on Android: `compositionend`
      // redraws. After the editor is destroyed TipTap drops the transaction.
      if (pluginView === undefined || pluginView.composing) return
      pluginView.dispatch(pluginView.state.tr.setMeta(issueStatusPluginKey, true))
    })
  }
  return new Plugin<Drawn>({
    key: issueStatusPluginKey,
    state: {
      init: (_config, state) => draw(state.doc),
      apply: (tr, drawn) => {
        if (pluginView?.composing === true) {
          return { ...drawn, decorations: drawn.decorations.map(tr.mapping, tr.doc) }
        }
        return tr.docChanged || tr.getMeta(issueStatusPluginKey) === true
          ? draw(tr.doc, drawn)
          : drawn
      },
    },
    view(view) {
      pluginView = view
      ask(issueStatusPluginKey.getState(view.state))
      // A status that arrived or went stale, or a changed integrations list.
      const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
        const [scope] = event.query.queryKey as readonly unknown[]
        if (scope !== ISSUE_STATUS_QUERY_PREFIX && scope !== integrationsQueryKey[0]) return
        if (event.type !== 'updated') return
        if (event.action.type === 'success' || event.action.type === 'invalidate') redraw()
      })
      return {
        update(updated, previous) {
          const drawn = issueStatusPluginKey.getState(updated.state)
          if (drawn !== issueStatusPluginKey.getState(previous)) ask(drawn)
        },
        destroy: unsubscribe,
      }
    },
    props: {
      decorations: (state) => issueStatusPluginKey.getState(state)?.decorations,
      handleDOMEvents: {
        compositionend() {
          // `redraw` waits for the task to end, so ProseMirror has finished the composition.
          redraw()
          return false
        },
      },
    },
  })
}

export const IssueStatusIcon = Extension.create({
  name: 'issueStatusIcon',
  addProseMirrorPlugins() {
    return [createIssueStatusPlugin()]
  },
})
