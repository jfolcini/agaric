/**
 * An empty place a caret could stand in, at the start and the end of a list row.
 *
 * WebKitGTK answers a screen reader's question about a line with the nearest place for a caret
 * outside an editor. A row without one of its own at that edge gets the neighbouring row's, and
 * WebKit ends the page's process when that lies past the row's text (#8272).
 */
export function CaretStop(): React.ReactElement {
  return (
    <div
      data-slot="caret-stop"
      aria-hidden="true"
      className="pointer-events-none absolute -mt-px h-px w-px"
    />
  )
}
