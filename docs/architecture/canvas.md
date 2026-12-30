# Canvas pages

A canvas page shows a page as a board of cards that pans and zooms.
A card is a top-level block of the page, so search, tags, links, backlinks, the agenda, history and sync see it as the block it is.
This file describes what the code does today; the plan and the slices still to come are on #7214.

## Data model

Nothing is stored outside `block_properties`: there is no table, column, op type or store of its own.
The keys are internal (`isInternalPropertyKey` in `src/lib/block-utils.ts`, `is_canvas_property_key` in `agaric-store/src/op.rs`), so no property chip, picker or column shows them.

| On | Key | Value | Absent means |
| --- | --- | --- | --- |
| page | `canvas` | `true` | not a canvas |
| card | `canvas_rect` | compact JSON `[x,y,w,h]`, integers in world pixels; `h` is the user's minimum height | unplaced |
| card | `canvas_shape` | `ellipse` or `diamond` | rectangle |
| card | `canvas_color` | an accent token name (`TAG_COLOR_PRESETS`) | no colour |
| source card | `canvas_edge_<TARGET_ULID>` | JSON `{line?, ends?, color?, label?}`, defaults omitted | no connector to that card |

- **Readers never throw.** The codecs in `src/lib/canvas-props.ts` read a value that does not parse as absent, because inbound sync skips validation. `formatEdge` keeps the members it does not know.
- **One value per rect, one key per connector.** Properties merge last-write-wins per `(block, key)`, so two devices' drags never mix one's x with the other's y, and two devices adding connectors from one card keep both.
- **Only direct children of the page are cards.** A nested block belongs to its card and is not drawn.
- **Dangling connectors are never drawn and never rewritten.** A connector whose target is deleted, nested or not yet synced draws nothing (`drawnEdges`), and is back the moment its target is.
- **Z-order is sibling order.** A new card is appended, so it paints on top; a selected card paints over all while it is selected.

## Turning a page into a canvas

The page header menu's checkable *Canvas* row (`useCanvasToggle`) is offered on a page, but not on a journal day or a tag (`PageEditor`).

- **On** writes the marker and a `canvas_rect` for every top-level block without a valid one, at the place `sceneFrom`'s unplaced grid gives it, in one `set_canvas_properties` call. One call holds at most `MAX_BATCH_BLOCK_IDS` writes, so past that the rest stay unplaced.
- **Off** removes only the marker. The rects stay, so turning it on again restores the layout.
- Each is one undo step, so Ctrl+Z after turning it on un-converts the page.
- Both wait for the open editor's save first (`usePageMode`'s `afterFlush`): page mode's, or a card's.

## Viewing

`useCanvasChoice` decides whether `PageEditor` renders `CanvasSlot` in place of the outline.

- A page with the marker opens as a canvas on every device. Blocks or Page in the header's Canvas | Blocks | Page switch shows the outline for that visit and writes nothing.
- `togglePageMode` (Ctrl+E) and the palette's command go between the canvas and the outline in the page's editing mode (`useEditModeShortcut`). On a phone the switch is the *Page actions* menu: on the canvas, its editing-mode row names the outline; on the outline, a *View as canvas* row sits beside it.
- Leaving the canvas goes through `afterFlush`, so an open card editor commits first.
- `CanvasSlot` loads `CanvasView` with `React.lazy`, so a page that is no canvas never fetches the view, d3 or the gesture code. `useCanvasToggle` needs `sceneFrom` and `readProperties` (`src/lib/ipc-helpers.ts`) to lay out the cards, so those are in `PageEditor`'s bundle.
- Opening a canvas never writes. The first-block auto-create of an empty page waits until the marker is read.
- A canvas opens fitted, or, on a touch phone whose fit would be in the far tier, at 100 % on its first card in reading order. The camera and the selection it is left with are kept by page in the controller's module, in memory only (`leftViews`), and put back when it is opened again; a camera nobody moved is not kept, so such a board is fitted to what is on it by then.
- A navigation's target block (`selectedBlockId`, from `navigateToPage(pageId, title, blockId)`) is spent by whichever view shows the page. `CanvasSurface` selects it through the announcer, centres the camera on it (`centre`: at the zoom it has, or at 100 % in the far tier), gives the viewport the focus and clears it. A target that is not a card yet waits: it lands once it arrives as one, unplaced or not, and the user selecting first spends it. A block nested under a card is never a card, so it stays for the outline, whose reveal waits for the marker too, since the page may be a canvas.
- *Open in Blocks view* in the card menu (`openInOutline`, passed from `PageEditor` through `CanvasSlot`) switches the visit to Blocks with `useCanvasChoice`'s `leave`, then sets the block as the target, so the outline's reveal opens its editor.
- On a canvas the page drops its reading width, and nothing renders below the board: the linked references show in the outline only.

## The engine

| Module | Owns |
| --- | --- |
| `engine/scene.ts` | `sceneFrom`: the page's blocks and their properties to cards, pure. Unplaced cards wait in a grid right of the placed ones, `CARD_SIZE` each, a row as far below the last as that one's tallest card needs (`guessedHeight`, from the text, the task's marks and whether anything is nested: no card is drawn yet). A place is given once per view, so no drawn card moves when another arrives. `nestedCounts`: how many blocks lie under each card |
| `engine/store.ts` | `CanvasStore`: the transient state of one mounted view — card records, measured text heights, selection, the visible set, the tier and whether a gesture or write is under way. A plain class with one listener set per card id, not a Zustand store |
| `engine/geometry.ts` | Shapes, the inscribed text box (`INSCRIBED`, `fitHeight`), side points, the Bézier and arrowheads |
| `engine/sessions.ts` | What each gesture makes of the cards it began with, pure: drag, nudge, resize, marquee, toggle, connect, restyle |
| `engine/useCanvasController.ts` | The camera: d3-zoom on the viewport, the world transform written straight to the DOM |
| `engine/useCanvasGestures.ts`, `engine/useConnectSession.ts` | Pointer and key dispatch. A drag keeps the world point it began at, so what it holds stays under the pointer while the camera moves: by the wheel, or by the drag itself within `EDGE` of the viewport's edge (`edgeSpeed`) |

One owner per fact: the page block store owns which blocks exist, their order and text; `block_properties` owns rect, shape, colour and connectors; `CanvasStore` owns what is transient and can always be rebuilt with `sceneFrom`.

`useCanvasData` reads the cards' properties with `getBatchProperties` in chunks of `MAX_BATCH_BLOCK_IDS`: on mount, after each load of the page store, when the set of cards changes and on a property change to one of the page's blocks.
A read that began before a gesture or a write and answered after it is dropped and sent again, so a card just dropped never jumps back.

## Rendering, culling and the far tier

- A world element holds the connector SVG (`EdgesLayer`), the cards (`CardView`) and the handles; the controller writes its transform, so a pan frame renders nothing in React.
- Only the visible set is mounted: the cards within the viewport and half a viewport around it, found through a grid index. React state changes only when that set does. The connector SVG is not culled.
- Below `FAR_ZOOM`, with hysteresis, cards show only their first line and a task's checkbox, enlarged against the zoom, and the background dots hide.
- A card is drawn at least its rect's height and grows to show its text in its shape's inscribed box; the width is the user's.
- A card's task state, priority and dates are the list rows' own pictures (`TaskCheckbox`, `TaskRowMarks`), without their controls. A closed task's text is muted only on a card without a colour, as muted text is too faint on some tints.
- The rectangle and ellipse are CSS; the diamond is an SVG polygon. All three touch their box at the side midpoints, which is where connectors attach.

## The write path and undo

`commit.ts` carries every gesture to the backend.

1. A gesture snapshots the cards it may change (`beginGesture`) and changes them in `CanvasStore` only.
2. When it ends, what differs from the snapshot (`writesSince`) goes out as one `set_canvas_properties` call, and its op refs become one undo entry (`useUndoStore.onNewAction`), whose `name` its messages use (`UNDO_NAME`).
3. A cancelled gesture (Esc, a lost pointer capture) puts the snapshot back and sends nothing.
4. A refused write puts back only the cards still holding what it sent, and toasts the reason through `formatErrorForDisplay`.

A gesture on more than `MAX_BATCH_BLOCK_IDS` cards is refused when it starts, so nothing moves only to snap back.
`set_canvas_properties` (`src-tauri/src/commands/canvas.rs`) applies every write in one transaction and allows the marker only on a page and the card keys only on a content block.
Undo, redo, sync and MCP writes reach a mounted canvas through the page store's reload and the property change signal.

## Selecting, moving and resizing

Click, Shift- or Ctrl-click, a marquee on empty canvas, Ctrl+A and Esc select.
A drag or the arrow keys move the selection on a grid of `SNAP`; a held arrow key is one gesture.
A single selected card has eight resize handles (`ResizeHandles`), and Alt+Shift with an arrow key resizes it; a card never gets shorter than its text.
Delete sends the selected cards, and the blocks nested under them, to the Trash through the page store's `removeMany`; a toast counts the nested ones, which the board never showed.
Shape and colour come from the floating `SelectionToolbar`, as one write for every selected card.
Its `⋯` menu holds, for a single card, *Edit text*, *Connect to…*, *Connections*, *Open in Blocks view* and *Copy block link*, and *Delete* for any selection.

The viewport takes the focus as the canvas opens, unless the user put it elsewhere, and again after a pointer's press on a zoom button.
Its focus frame shows while no card or connector is selected, and not before the first key on a canvas just opened (`data-just-opened`).
From the keyboard, the viewport keeps the focus and points `aria-activedescendant` at the single selected card.
Cards are `treeitem`s in an `aria-multiselectable` tree, each named by its first line, because `option` would make their links, fields and editor presentational.
Tab and Shift+Tab, only with the focus on the viewport, select the next or previous card in reading order (`readingOrder`): rows top to bottom, a card joining a row when its vertical centre lies within half the row's first card's height below it, then left to right, with ties broken by id.
The toolbars sit beside the viewport, outside the tab order of the cards; Alt+F10 or F6 (`focusToolbar`) focuses their first control (a group's checked option), and Esc returns to the viewport with the selection kept.
`useCanvasAnnouncer` says through `announce()` what is selected when that changes, and a move, resize or delete once its write is saved, never per frame.

## Editing and creating cards

`CanvasView` owns one roving editor (`useCardEditor`), which moves between cards as `BlockTree`'s moves between rows; every other card renders static.

- The keymap stays attached with the outline's actions inert (`INERT_BLOCK_KEYBOARD_CALLBACKS`): Enter breaks the line, and nothing splits, nests or merges a card. A multi-line paste stays in the card as lines, their block markers stripped (`asLines`), except a number, a task's box, and what fenced code and display math hold.
- The viewport is `overflow: clip`, so ProseMirror's scroll-into-view cannot move the world behind d3's back.
- A double-click on empty canvas, *Add card* or `N` creates a card (`useNewCard`) and opens it for editing. A card left blank when its edit ends is removed and taken back out of history.
- A card made from another (a click on its side dot, Alt and an arrow key, or a dot dropped on empty canvas) takes that card's shape, colour and size and is connected from it: two writes, the card and then the connector on its source, in one undo entry, so the blank-card rule takes both back. A click or a key places it at the first free spot on that side of the source's drawn box (`besideSpot`, then `freeSpot`); a drop centres it on the pointer.

## Connectors

- Dragging one of a card's four side dots (`ConnectDots`) onto another card stores a default connector on the source, as one write and one undo step, and selects it. At most one connector runs in each direction between two cards.
- The keyboard's twins live in the card menu (`ConnectMenu`). *Connect to…* swaps the menu for a searchable list (`Command`) of the page's other cards in reading order, each named by its first line, matched by name only. Choosing one stores the connector through the drop's own path, `storeConnector`, selects it and announces it once saved; a card the source already runs to is marked, and choosing it selects that connector and writes nothing, as a drop on it does. *Connections* lists the card's drawn connectors (`drawnEdges`), to and from it, in reading order of the other card; choosing one selects it through the announcer. Either choice hands the focus to the viewport, so `F6` or Alt+F10 reaches the selection's toolbar, and Escape closes the list with the selection kept.
- Each end floats to the midpoint of the side facing the other card, and the line is a cubic Bézier along the sides' normals (`connectorPaths`).
- `EdgesLayer` draws a connector's stored style: `line` as a dash pattern, `ends` as arrowheads at the target, both ends or none, and `color` as an accent token. An arrowhead is a filled path, not an SVG `<marker>`, because WebKit lacks `context-stroke`.
- A label is a chip at the curve's midpoint (`EdgeLabels`), in the world above the cards. A press on it acts on its connector. The chips hide in the far tier, while an open label field stays at least 100 % on screen.
- The toolbar and the label field save through one function, `restyleEdge` in `ConnectorToolbar.tsx`: one call and one undo step. An unchanged label writes nothing, by `commitGesture`'s empty-write rule. A field whose connector is deleted elsewhere closes.

## Touch

`useCanvasGestures` reads a finger from `pointerType`, so a mouse on a touch device acts as a mouse.

- **A tablet edits.** A tap selects; a drag on a card, a handle or a dot does what a mouse's does; a drag on empty canvas pans and two fingers pinch. A hold of `LONG_PRESS_DELAY` (`@/lib/touch-press`, the outline's) selects the card under it, whose menu opens on release, or, on empty canvas, turns the drag that follows into a marquee. A second tap within `DOUBLE_TAP` does what a double-click does; on empty canvas it must land near the first, and its `touchend` is prevented, or the browser's `mousedown` would take the focus from the new card. *Select more* in the card menu (`selectMore`) has taps toggle cards until the selection is empty. A finger's drift is judged by `exceedsThreshold`, the outline's too. As the outline does, it keeps off the menu Android opens at its own long-press timeout.
- **The camera and the gestures share one finger through `data-finger` on the viewport**, which the gesture sets while a finger is its own. d3-zoom's `filter` refuses a touch that starts under it; a capture listener stops the `touchmove` of a pan d3 had already begun when a hold became a marquee. A second finger drops the gesture, and d3 takes both for the pinch. A flick glides on (`glideAfterFlick`), and any press stops it.
- **A touch pointer is captured by the element it lands on**, so capturing it on the viewport sends `lostpointercapture` from the card up through the viewport: `onLostPointerCapture` cancels only for the viewport's own.
- **The card being edited stays above the keyboard.** The viewport gets lower as a tablet's keyboard comes up, and the controller's `ResizeObserver` pans the card, or its caret where the card is taller than what is left, clear of the pinned formatting bar (`pinnedToolbarCover`).
- **Targets**: the handles and dots carry `touch-hit-area`. On touch the dots stand `TOUCH_TARGET` off the card, clear of the handles' areas, and the toolbar stands past the dots' areas (`dotReach`); a connector is reached from half a target away.
- **A touch phone views** (`viewOnly`, `useIsTouch() && usePhoneLayout()`, read once in `CanvasSurface`): every drag pans, a tap selects a card, and `SelectionToolbar` renders `OutlineToolbar`, whose one button, *Edit in Blocks view*, calls `openInOutline`. No handles, dots, *Add card*, hold or double tap; an empty canvas says to add cards in the Blocks view.
