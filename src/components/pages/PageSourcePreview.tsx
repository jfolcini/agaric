/**
 * PageSourcePreview — the *Edit as Markdown* buffer as the page shows its
 * blocks: each block as the save's grammar reads the Document buffer
 * (`readBlocks`) at its depth, with its task checkbox, its text through
 * the static block renderer and its property lines as chips; the front
 * matter's lines as the page's property chips. A `[[Name]]` or `#name`
 * (`scanNameTokens`) shows as the chip of the page or tag the save would link:
 * one the resolve cache holds by that title, or else one the save would create.
 *
 * What the save resolves beyond the text (aliases, the property values a
 * definition refuses) can make the saved page differ from this.
 */

import type React from 'react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { ListMarker } from '@/components/editor/ListMarker'
import { TaskCheckbox } from '@/components/editor/TaskMarkerButton'
import { PropertyChip } from '@/components/properties/PropertyChip'
import { renderRichContent } from '@/components/RichContentRenderer'
import type { SourceLines } from '@/editor/source-buffer'
import { frontMatterProperties, readBlocks } from '@/editor/source-buffer-blocks'
import { useRichContentCallbacks } from '@/hooks/useRichContentCallbacks'
import { contentShowsListMarker, shownListStyle } from '@/lib/list-style'
import { linkBodyReadings, nameKey, type PageToken, scanNameTokens } from '@/lib/name-tokens'
import { compareUtf8Bytes } from '@/lib/sqlite-collation'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

/** Ids for the names the save would create: no ULID starts above `7`. */
const NEW_NAME_ID_PREFIX = 'ZZZZZZZZZZZZZZZZ'

/** The names the save would create, each with the id it shows under, and back. */
interface NewNames {
  ids: Map<string, string>
  titles: Map<string, string>
}

export function emptyNewNames(): NewNames {
  return { ids: new Map(), titles: new Map() }
}

/**
 * `content` with each `[[Name]]` and `#name` written as the stored token of
 * the id `idOf` gives its name, or else of its id in `newNames`: `[[ID]]`
 * (`[[ID|label]]` with a label) and `#[ID]`. A link tries each reading of its
 * body (`linkBodyReadings`) in turn.
 */
export function withNameIds(
  content: string,
  idOf: (name: string) => string | null,
  newNames: NewNames,
): string {
  let out = ''
  let at = 0
  for (const token of scanNameTokens(content)) {
    out += content.slice(at, token.start)
    at = token.end
    if (token.kind === 'tag') {
      out += `#[${idOf(token.name) ?? newNameId(newNames, token.name)}]`
      continue
    }
    const reading = linkBodyReadings(token.body).find(({ name }) => idOf(name) !== null)
    const name = reading?.name ?? token.name
    const label = reading === undefined ? token.label : reading.label
    const id = idOf(name) ?? newNameId(newNames, name)
    const ref = label === undefined ? `[[${id}]]` : `[[${id}|${label}]]`
    out += keepsPipesEscaped(content, token) ? ref.replaceAll('|', '\\|') : ref
  }
  return out + content.slice(at)
}

/**
 * `escape_pipes_as`: a link that escaped its pipe in a table row keeps every
 * pipe escaped there, where a bare one would split the cell.
 */
function keepsPipesEscaped(content: string, token: PageToken): boolean {
  const inRow = content.startsWith('|', content.lastIndexOf('\n', token.start) + 1)
  return inRow && content.slice(token.start, token.end).includes('\\|')
}

/** The id a name the save would create shows under, the same one each time. */
function newNameId({ ids, titles }: NewNames, name: string): string {
  const known = ids.get(name)
  if (known !== undefined) return known
  const id = NEW_NAME_ID_PREFIX + String(ids.size).padStart(10, '0')
  ids.set(name, id)
  titles.set(id, name)
  return id
}

/**
 * Titles the resolve cache holds in the active space by `nameKey`, the lowest
 * id where several share one, as the save links it.
 */
function useTitleIds(): (name: string) => string | null {
  const cache = useResolveStore((s) => s.cache)
  const version = useResolveStore((s) => s.version)
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  return useMemo(() => {
    const prefix = `${spaceId ?? '__global__'}::`
    const holders = new Map<string, string>()
    for (const [key, entry] of cache) {
      if (!key.startsWith(prefix) || entry.deleted) continue
      const id = key.slice(prefix.length)
      const name = nameKey(entry.title)
      const held = holders.get(name)
      if (held === undefined || compareUtf8Bytes(id, held) < 0) holders.set(name, id)
    }
    return (name: string) => holders.get(nameKey(name)) ?? null
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the cache Map is mutated in place; `version` is what changes when it does.
  }, [cache, version, spaceId])
}

export function PageSourcePreview({
  lines,
  propertyNames,
}: {
  lines: SourceLines
  /** The names beyond a to z of the page's space (`PageBuffer`). */
  propertyNames?: string[] | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const callbacks = useRichContentCallbacks()
  const idOf = useTitleIds()
  const [newNames] = useState(emptyNewNames)
  const { blocks, pageProperties } = useMemo(() => {
    const texts = lines.text.split('\n')
    return {
      blocks: readBlocks(texts, lines.lineIds, propertyNames),
      pageProperties: frontMatterProperties(texts),
    }
  }, [lines, propertyNames])

  const options = {
    interactive: false,
    resolveBlockTitle: (id: string) => newNames.titles.get(id) ?? callbacks.resolveBlockTitle(id),
    resolveTagName: (id: string) => newNames.titles.get(id) ?? callbacks.resolveTagName(id),
    resolveBlockStatus: (id: string) =>
      newNames.titles.has(id) ? ('active' as const) : callbacks.resolveBlockStatus(id),
    resolveTagStatus: (id: string) =>
      newNames.titles.has(id) ? ('active' as const) : callbacks.resolveTagStatus(id),
  }
  const ordinals: number[] = []

  return (
    <section
      aria-label={t('pageSource.preview')}
      data-testid="page-source-preview"
      className="flex min-h-[50vh] flex-col gap-0.5 rounded-md border border-input px-1 py-2"
    >
      {pageProperties.length > 0 && (
        <div className="flex flex-wrap gap-1 px-3 pb-2">
          {pageProperties.map(([key, value], i) => (
            // oxlint-disable-next-line react/no-array-index-key -- a key may be written twice; the save refuses it, the preview shows both
            <PropertyChip key={`${key}-${i}`} propKey={key} value={value} />
          ))}
        </div>
      )}
      {blocks.length === 0 && (
        <EmptyState compact headingLevel="p" message={t('pageSource.previewEmpty')} />
      )}
      {blocks.map((block, i) => {
        const listStyle = shownListStyle(block.listStyle, block.taskState !== null)
        ordinals.length = block.depth + 1
        const numbered = listStyle === 'ordered' && contentShowsListMarker(block.text)
        const ordinal = numbered ? (ordinals[block.depth] ?? 0) + 1 : 0
        ordinals[block.depth] = ordinal
        return (
          <div
            // oxlint-disable-next-line react/no-array-index-key -- a preview row has no id of its own; it is rebuilt with the text
            key={i}
            data-testid="page-source-preview-block"
            className="flex flex-wrap items-baseline gap-x-2 rounded-md px-3 py-1 leading-normal"
            style={{ marginInlineStart: `calc(var(--indent-width) * ${block.depth})` }}
          >
            {block.taskState !== null && (
              <span className="self-center">
                <TaskCheckbox state={block.taskState} />
              </span>
            )}
            <div
              dir="auto"
              className="block-static min-w-0 flex-[1_1_min(16rem,80%)] [--block-inset:0px]"
            >
              <ListMarker style={listStyle} ordinal={ordinal} content={block.text} />
              {renderRichContent(withNameIds(block.text, idOf, newNames), options)}
            </div>
            {block.properties.map(([key, value], j) => (
              // oxlint-disable-next-line react/no-array-index-key -- a key may be written twice on a block
              <PropertyChip key={`${key}-${j}`} propKey={key} value={value} />
            ))}
          </div>
        )
      })}
    </section>
  )
}
