/**
 * Page mode's attachments. A block's attachments are the attachment
 * commands', not the document's, as its properties are (`page-properties.ts`):
 * page mode reads them with the page (`readPageFit`) and again each time it
 * brings the page in, and each block's row draws them as block mode does
 * (`PageBlockMetadata`).
 */

import type { AttachmentRow } from '@/lib/bindings'

const NONE: AttachmentRow[] = []

/** The page's attachments, by block id. */
export class PageAttachments {
  private held = new Map<string, AttachmentRow[]>()
  private readonly listeners = new Set<() => void>()
  private readonly drawn = new Map<string, Set<string>>()

  constructor(rows: Record<string, AttachmentRow[]>) {
    this.take(rows)
  }

  of(id: string): AttachmentRow[] {
    return this.held.get(id) ?? NONE
  }

  /**
   * The attachments block `id`'s text has drawn as pictures since page mode opened, `now` among
   * them. One taken out of the text goes as page mode closes (`removed-pictures.ts`): until then the
   * editor's undo can bring it back.
   */
  drawnIn(id: string, now: readonly string[]): string[] {
    const drawn = this.drawn.get(id) ?? new Set()
    this.drawn.set(id, drawn)
    for (const picture of now) drawn.add(picture)
    return [...drawn]
  }

  /** The pictures drawn since page mode opened, by block, but for those `named` still. */
  removed(named: ReadonlySet<string>): [id: string, pictures: string[]][] {
    return [...this.drawn].map(([id, drawn]) => [id, [...drawn].filter((p) => !named.has(p))])
  }

  /** Hold what a read of the page found, and tell the listeners. */
  take(rows: Record<string, AttachmentRow[]>): void {
    this.held = new Map(Object.entries(rows))
    for (const listener of this.listeners) listener()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}
