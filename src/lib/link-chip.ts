/**
 * The target id of the `[[link]]`, `((ref))` or `#tag` chip under `target`, static or
 * in the editor, or of an embed's *Open source*; each is marked with these attributes.
 */
export function pageLinkIdAt(target: EventTarget | null): string | undefined {
  if (!(target instanceof Element)) return undefined
  const chip = target.closest(
    ':is([data-type="block-link"], [data-type="block-ref"], [data-type="tag-ref"], [data-type="embed-source"])[data-id]',
  )
  return chip?.getAttribute('data-id') ?? undefined
}
