/**
 * The target id of the `[[link]]`, `((ref))` or `#tag` chip under `target`, static or
 * in the editor; both renderers mark a navigable chip with these attributes.
 */
export function pageLinkIdAt(target: EventTarget | null): string | undefined {
  if (!(target instanceof Element)) return undefined
  const chip = target.closest(
    ':is([data-type="block-link"], [data-type="block-ref"], [data-type="tag-ref"])[data-id]',
  )
  return chip?.getAttribute('data-id') ?? undefined
}
