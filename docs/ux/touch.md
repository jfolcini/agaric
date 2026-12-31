# Touch & responsive

- **One phone rule.**
  `usePhoneLayout` is true in a window under 768 px wide, or on a touch screen under 500 px tall (a phone in landscape; the screen's height, since the soft keyboard shrinks the viewport on Android).
  It picks every phone surface: bottom sheet or dialog, bottom sheet or popover for a popover holding a field (`Popover`'s `sheetTitle`; a `DateField` in a form that is a sheet itself takes `inSheet` and stays a popover, so no second sheet covers the first), menu sheet or dropdown, the drawer and, with `useIsTouch`, the phone header and the bottom bar, so a narrow mouse window keeps its tab bar, its shortcuts and every view in the drawer.
  `useIsMobile` (width alone) only decides how much fits on a row; a touch-only affordance (hit areas, the pinned toolbar, a long press) keys on `useIsTouch` alone.
  Both hooks read their value on first render, so no frame of desktop layout precedes the switch.
- **The platform decides touch** (`detectTouch`, `src/lib/touch.ts`).
  The desktop Tauri app is never touch, since WebKitGTK reports a coarse pointer for a mouse (#1236); the Android app always is; a plain browser is when its pointer is coarse and it has touch points.
  `useIsTouch` returns it, and CSS reads the same answer through `<html data-touch>` and the `coarse` variant (`coarse:` in a class, `@variant coarse` in `index.css`).
  Use it, not `@media (pointer: coarse)`.
  The touch measurements are tokens in `index.css`, each named once: `--touch-target` (44 px, as `coarse:min-h-(--touch-target)`), `--phone-header-h` (the phone header, where a bottom sheet stops, except in a window the keyboard leaves under 300 px of: there it takes the whole height, the `short` variant), `--nav-bar-h` (the phone's bottom bar; 0 where there is none) and `--phone-nav-h` (the room the views keep at their foot for it, or for the bar of picked rows, on a computer too).
  A block's text has no fixed height: `--block-pad`, 10 px above and below it on touch, makes one line a 44 px target and leaves the same room under a line that wrapped as under a short one.
- **The phone's top bar** (`AppHeader` in `App.tsx`, #7609) names the view, or holds the journal's controls.
  A view adds its own controls through `HeaderBar`, a portal into the bar's `HeaderBarSlot`: a journal day its bookmark and ⋮, an open page also its name while its title is off the screen.
  A page reached from somewhere has Back in the menu button's place (`PhoneBackButton`); the two never stand side by side.
  The journal's targets stand edge to edge, and what gives way goes in this order: under 412 px a week over two months shows numeric dates (9/28–10/4), under 400 px the bookmark moves into ⋮, under 380 px the mode loses its ▾, under 360 px the two arrows are 36 px wide, the one exception to the 44 px floor, the date is 12 px, and a week shows its days alone.
  A week over two years is numeric on every phone.
  A day is "Wed 25" in this month; in another it is "Tue, Oct 13" where the row has room for it, else "Oct 13".
  *Today* never goes.
  A window as narrow with a mouse has Back too, so its gaps give way first, then Forward (380 px), and at 360 px the date is as short as a phone's.
  A touch tablet keeps the whole date: its gaps go to 4 px, the date loses its icon, and a week over two months is numeric up to 820 px.
  On a phone on its side the bar hides while a block is typed in.
- **One place for a page's bookmark and ⋮** (`PageBar`, #7610).
  They stand beside the title, or in the top bar while the title is off the screen, never in both.
  A change of place mounts them anew, so it waits while their menu is open or the keyboard is on them.
- **The bottom bar** (`PhoneNavBar`, #7609) has Journal, Agenda, Capture, Pages and Search on a touch phone.
  The app's scroller pads its foot by `--phone-nav-h`, whether the bar shows or hides, so a view's last line clears it and nothing moves as it comes and goes; a list with a height of its own subtracts the same token.
  It hides while a text field has focus, which goes as the keyboard is put away with Back (`useLeaveFieldWithKeyboard`), and while a toolbar is pinned at the foot: a bar pinned there calls `usePinToolbar`, and two never share the place.
  A selection's actions (`SelectionBar`: blocks, pages, and the rows of Trash and History) take its place on a phone and set the token to their own height.
  Its names grow with Android's text size only as far as the longest still fits its cell.
  Tapping the lit cell scrolls the view to its top.
  On a phone on its side it is 48 px of icons that slides away on a scroll down.
- **`100dvh`, not `100vh`.**
  Mobile chrome makes `100vh` taller than the visible area.
- **Safe-area insets** matter on mobile — use them for any bottom-pinned element, and read `var(--safe-area-bottom)` rather than `env(safe-area-inset-bottom)` directly.
  `index.css` declares the four `--safe-area-*` variables with `env()` as their fallback, so going through the variable keeps one definition site; on Android the webview is inset natively (`MainActivity.kt`) and `env()` is legitimately `0px`.
- **DnD sensors split by pointer type.**
  Desktop = `PointerSensor`, distance threshold (start drag immediately on a few pixels of movement).
  Touch = `TouchSensor` on the whole block row, delay threshold (400 ms hold) — otherwise every scroll gesture would start a drag.
- **A day that takes a dragged task** is a `data-drop-date` element with `DROP_DAY_CLASS` (`src/hooks/useDropDay.ts`), inside a `RescheduleDragSourceProvider`.
  In a virtual list, `DropDayBoxes` draws the days behind the rows. `useDropHold` marks what a task opens or turns by staying on it, as the calendar button, or the arrows of Week and Month.
  The day is looked up under the pointer, so whatever follows the pointer is `pointer-events-none`.
- **One touch hold.**
  `useBlockTouchLongPress` (`src/components/block-tree/use-block-touch-long-press.ts`) owns the delay + move-tolerance constants the sensor shares: hold, then drag to move or let go for the block menu.
  A task row with a menu does the same through `NewTabTarget`.
  In the mounted editor's text, or a field in a row, a hold is the system's, which selects a word.
  Anywhere else no selection may start under the finger: Android takes a touch that selects away from the page, and the hold with it.
- **A row swipes only for a touch that is its own.**
  Something in a block that takes a sideways drag keeps the finger: a scroller wider than its box, or `touch-action: none` (`takesSidewaysDrag`, `src/lib/touch-press.ts`), so a new grip or slider sets `touch-none`.
- **A sideways slide turns the month** (`useSwipeSteps`), over a calendar's days and over Month's grid. Not over Day and Week: there it is the row's.
- **A finger pulls a sheet away** (`useSheetPull`, in `SheetContent`): a bottom sheet down, the drawer to the left, closed past a third of its size or by a flick.
  Content that is scrolled down, or takes the drag itself, keeps the finger; a reader's pages keep it at their top too (`overscroll-y-none`); no handle is drawn.
  An `onInteractOutside` that refuses a tap outside refuses the pull.
- **`onPointerDown`, never `onMouse*`.**
  Mouse events don't fire on touch.
  Toolbar/popover handlers must also `e.preventDefault()` so focus stays in the editor.
- **Mobile sidebar** = Sheet overlay only, no persistent rail — the full viewport width is content.
  The sidebar is the Sheet where `usePhoneLayout` is true.
  Opened from the header hamburger (`SidebarTrigger`) or `Ctrl+B`, never a left-edge swipe (Android's gesture Back); closed by the collapse toggle in its header or a pull to the left.
  Distinct from desktop's `SidebarRail` (resize handle).
  A narrow mouse window's holds the daily surfaces and a lower group (New page, Journal, Agenda, Pages, Search, Tags, Bookmarks, then Graph and Trash, Sync, Settings; Agenda opens the journal in agenda mode); a touch phone's leaves out the four the bottom bar has; the other views open from the Pages header or the Trash.
  Sheet auto-closes on nav-item tap.
