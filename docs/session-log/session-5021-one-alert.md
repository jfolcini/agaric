# Session 5021 — one alert for every message box

PR 2 of the design-system sweep (#7602): a message that stays in the page is an `Alert`, and its tone decides its tint, its icon and how a screen reader hears it.

- `src/components/ui/alert.tsx`: `tone="info" | "warning" | "error" | "note"`, an optional title, the body, an action at the end that wraps under the text when the box is narrow. `error` is `role="alert"`, the others `role="status"`. `size="sm"` is the palette's one line.
- `live={false}` leaves the role out. Two boxes need it: the groups of the integrity report, which sit inside the result's own live region, and the list of held-back sync changes, which a live region would read whole.
- The hand-made boxes use it, and so does the note about an internet-facing address, which was red-outlined and is a warning now. The bar for a full or damaged disk stays a full-width bar and takes the tint and the icon. The three crash screens share the error tint; their buttons are `variant="alert"`, which an outline button on a red tint was not made for.
- Four of the boxes were never announced: the two warnings and the errors in *App health* and the note about a second `agaric-mcp`. They are now, and the two of *App health* sit beside its counts instead of inside their live region, which would have read them twice.
- `Alert` is on oxlint's list of components whose `title` is shown text.
- Four tests mocked `lucide-react` with only the icons they knew; they keep the rest of the real module now.
