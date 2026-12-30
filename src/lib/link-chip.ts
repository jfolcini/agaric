/**
 * The target id of the `[[link]]`, `((ref))` or `#tag` chip under `target`, static or
 * in the editor, or of a page a property holds; each marks a chip that opens
 * its target with these attributes.
 */
export function pageLinkIdAt(target: EventTarget | null): string | undefined {
  if (!(target instanceof Element)) return undefined
  const chip = target.closest(
    ':is([data-type="block-link"], [data-type="block-ref"], [data-type="tag-ref"], [data-type="property-ref"])[data-id]',
  )
  return chip?.getAttribute('data-id') ?? undefined
}
