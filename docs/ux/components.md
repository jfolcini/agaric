# UI primitives & shared components

Before you create a new component, look in `src/components/ui/` (shadcn-style primitives) and `src/components/` (domain primitives + feature components).

The cross-feature primitives most worth knowing (not exhaustive — see `src/components/ui/` for the full set):

- **Badge** (`src/components/ui/`) — a word or a number about the thing beside it: `tone="secondary"` for a plain one, `"tag"`, `"property"` and `"metadata"` for what they say, `"priority"` for a level.
- **IconButton** (`src/components/ui/`) — mandates `tooltip` + `ariaLabel`.
  Use instead of `<Button size="icon">` + bare Lucide icon.
- **InfoPopover** (`src/components/ui/`) — text the user must be able to read (an explanation, why a control is off, what blocks a task, a footnote no block defines) behind a trigger that opens it on a click, tap, Enter or Space; a tooltip opens on hover and on a focus that Tab, an arrow, Home or End moved (not one a closing menu gives back), so a phone never shows it.
  `label` makes the text itself the trigger; `icon` is an ⓘ, or the glyph passed as `icon`, named by `ariaLabel`.
- **`hover-reveal`** (utility, `src/index.css`) — a row's secondary control that a mouse finds by hovering the row (`group`): shown at rest on touch (`coarse`), otherwise revealed by hover or by keyboard focus in the row.
  A control that must show regardless (a set bookmark) leaves it off.
- **Button** (`src/components/ui/`) — `loading` while its action runs: it disables the button, marks it `aria-busy` and spins in the icon's place, or over the label when there is no icon, so the button keeps its width.
  Leave the label as it is; never put a `Spinner` in a button by hand.
  A button that is on takes `aria-pressed` and nothing else: the primitive draws it. One of several values is a `ToggleGroup`.
- **Alert** (`src/components/ui/`) — a message that stays in the page: `tone="info" | "warning" | "error" | "note"` fixes its tint, its icon and its live role (`error` interrupts, the others wait their turn), then an optional `title`, the body and an `action` at the end (`<Button variant="alert" size="sm">`).
  `size="sm"` is one line above a list; `live={false}` is for a box inside another live region, or one that holds a list to work through.
  A list that failed to load uses `ListErrorState`, which is an Alert with a Retry. An event that is over is a toast, not an Alert.
- **Input** (`src/components/ui/`) — 36 px, or `size="sm"` (28 px with a mouse, 36 px on touch) beside `sm` selects and `xs` buttons; higher only where Android's text size makes its line higher.
  A call site sets a width, never a height, padding or text size.
- **FieldError** (`src/components/ui/`) — the red line under a field, or what a dialog's action failed on: 12 px (14 px on touch), 4 px below the field, announced when it appears.
  Give it an `id`, point the field's `aria-describedby` at it and set `aria-invalid`, which paints the border; never paint one by hand.
  In a `gap` or `space-y` stack, wrap the field and its error in one plain `<div>`.
  An error that shows from the first letter of a value still being typed takes `role={undefined}`.
- **SearchInput** (`src/components/ui/`) — input with built-in clear button, in the same two sizes; `Escape` empties it and keeps the focus, except in a dialog or popover, which it closes.
- **MenuPopoverContent** (`src/components/ui/`) — canonical popover content for menu-style popovers.
  Prefer this over plain `PopoverContent` for menu surfaces.
- **menuRowVariants** (`src/components/ui/menu-row.tsx`) — the one menu row: the page ⋮ menu, `PopoverMenuItem`, the block menu and `ContextMenuItem` draw their rows with it (pressed fill, 44 px on a coarse pointer, icons sized as an icon button's).
  Icon and label are 8 px apart by themselves, so a row's icon takes no class. `tone="destructive"` is the row that deletes, in every menu; `checked` is the choice in force, with a check at its end. A line between groups is `Separator`.
  A row that opens a submenu ends in `MenuRowChevron`.
- **ColorSwatchPicker** (`src/components/ui/`) — every row of colours: tags, canvas, spaces, highlights. The picked colour has a ring and a check.
  `onClear` adds the *no colour* swatch, `onCustomColor` the custom colour; the accents come from `accentTokenSwatches` (`src/lib/tag-colors.ts`).
- **Select**, **Checkbox** (`src/components/ui/`) — never a bare `<select>` or `<input type="checkbox">`. A bare `<button>` that no primitive fits takes `focus-ring-visible`.
- **Tabs** (`src/components/ui/`) — for a control that swaps one panel for another: `underline` (the default) or `vertical` (the Settings rail).
  It is not for picking a value, and not for independent `aria-pressed` toggles.
- **ToggleGroup** (`src/components/ui/`) — the segmented control for picking one of a few values (`type="single"`): a `radiogroup` whose arrow keys move the selection.
  `variant="cards"` with `ToggleGroupCard` picks by picture, as the theme cards do; its `description` is a line under the name.
  Its `sm` size is 28 px on a fine pointer, for a row of `xs` buttons and `sm` selects (the Incoming links controls); both sizes are 36 px on a coarse one.
  On a phone (`useIsTouch() && usePhoneLayout()`) a group of up to four segments fills the room its row leaves it, in equal segments; elsewhere segments hug their labels (#7155).
  A lone on/off choice is a `Switch`.
- **SettingRow** / **ToggleRow** (`src/components/ui/`) — one setting: its label, a description and its control.
  The description is one sentence of about 15 words that says what changes for you; anything more goes in `info`, behind an ⓘ.
  A setting that does nothing on this device is not rendered, and its row in `src/lib/settings-index.ts` is `desktopOnly`.
- **SectionHeading** (`src/components/ui/`) — the title of a part of a view, a dialog or a settings panel: `size="section"` (16 px) or `"sub"` (14 px), with an optional `count` and an `action` at the end of its row.
  `level` is its place in the outline, not its look.
  The header of a list stays `listHeaderVariants` or `SectionGroupHeader`, which takes an `action` too.
- **ListItem** / **listRowVariants** / **listCardVariants** / **listHeaderVariants** (`src/components/ui/`) — every table-like list (Pages, Trash, History, Search results, Tags, Templates, Properties, Agenda) is one card (`listCardVariants`: `--card`, 1px `--border`, `lg` radius) on its scroll container, only while it has rows, never one per row.
  Rows inside sit flush and square, separated by a full-width hairline (`list-row`) with none after the last; hover fills, and the keyboard cursor, painted only once a key has moved it (at rest it would read as a selection), adds a 2px `--ring` edge bar so it holds in dark and high contrast. 44px on a coarse pointer.
  A section header is the card's own header row (`listHeaderVariants`), never a heading above it; a grouped list (Search) is one card per group.
  A list that is the view's content takes the card; a list nested inside another panel (the journal day's Due / Scheduled panels) keeps the rows without one.
  A virtualized list estimates the row it renders and passes no `gap`.
- **FilterPill** (`src/components/ui/`) — a chip that can be taken away: a filter, a tag of a page or block, a page's alias, a value of a list. Its × is a 24 px target.
  With `onClick` its text is a button too, and `<PopoverTrigger asChild>` can wrap the pill (the Agenda's filters).
- **FilterBar** (`src/components/filters/`) — the chips of a view, then *Add filter*, *Clear all* (`onClearAll`, drawn by the bar) and the view's own controls on the same wrapping row; on touch the chips have a row of their own.
  Search has *Add filter* in its header.
- **AddFilterMenu** (`src/components/filters/`) — the one *Add filter*: the button and its menu, a popover or a phone's bottom sheet.
  A view passes its rows (`AddFilterItem`: an icon from `FILTER_ICONS`, a label, an example of the value); a row adds its filter at once (`onSelect`) or turns into its form (`form`) with an arrow back, which a phone's Back takes too.
  A form is built from `filters/forms/`: `FilterForm` (fields and *Add*), `ChoiceRows` (one value, added when pressed), `ValuesForm` (several), `PropertyForm`, `PathForm`, `CreatedForm`, `TextForm`.
- **PropertyKeySelect** (`src/components/filters/forms/`) — a property is picked from the space's list, never typed.
- **ChevronToggle** (`src/components/ui/`) — animated chevron; for expand/collapse triggers.
- **BlockListItem** (`src/components/editor/`) — the one task row (#7040): checkbox, then title, then its chips (priority, due, scheduled) and its source page, on one line from `sm` up and with the chips under the title below it.
  The Due panel's lists (on today's page under time tabs, *All* heading each tab's rows, Overdue's in the overdue red) and the Agenda all render it; a row never puts a chip before its title or a card around itself.
  A list of tasks takes its rows through `useRowsInPlace` (`src/hooks/pressed-rows.ts`), so a row just pressed stands still until two seconds after the last press.
  A control in a row does not stop its click: the row's own handler asks `isRowClick` (`src/components/ui/list-item.tsx`), and an open popover hears the press and closes.
- **DateChip** (`src/components/common/`) — the one drawing of a due or a scheduled date: on a block and in a task row.
  It says the date in words near today (*9d ago*, *Tomorrow*, *Friday*) and the full date in its tooltip and name.
  Where a heading already says the date, leave the chip out (`headingDate`, `RestingDayContext`).
  Each kind has one glyph (`DATE_ICONS`, `src/lib/date-icons.ts`: a flag for due, a calendar-clock for scheduled, also on the toolbar buttons, slash commands and drawer fields that set them) and one colour: a due date is red once past (with a solid flag), amber today and neutral later; a scheduled date is neutral, told apart by its glyph alone, since colour is for urgency.
- **PriorityBadge** (`src/components/editor/`) — the priority a click steps to the next one, from 3 back to 1: on a block and in a task row. *No priority* is in the block's and the row's menu.
- **NewTabTarget** (`src/components/common/`) — the right-click menu of a row that opens a page: *Open in new tab*, and above it the `items` the row gives it, each with its icon; a phone shows a menu with items as a bottom sheet, with the row's name above them (`MenuSheet`'s `subject`), since the sheet covers the row.
  A row that opens no page (a folder) passes `pageId={null}` and has its `items` alone.
- **metaChipVariants** (`src/components/ui/meta-chip.ts`) — the small chips of a block or a task row: priority, date, repeat, a PDF's place, `+N`. One height, 20 px at Medium text and growing with it. The neutral one is a wash of the text's colour (`--chip`), so it shows on a hovered row.
- **Badge** chip tones (`src/components/ui/`) — a chip says what it is by its shape: `tag` is a tint (the tag's own colour where it has one), `property` an outline around `key: value` (a page's aliases too), `metadata` plain muted text for a type label or a count.
- **FeaturePageHeader** (`src/components/ui/`) — every view's title, in its content: the `<h1>` with the view's actions on the same row, and under it a muted `subtitle` where the view has one; 16 px stand between it and what follows.
  The desktop top bar shows no view name, so the title appears once; a phone's top bar names the view and the `<h1>` stays for assistive tech.
  A phone screen opened from a list (a Settings section) puts its Back arrow and its name in that bar through `HeaderBar`, in place of the menu button and the view's name; it never adds a second bar.
  The page editor's title is its own (`PageTitleEditor`).
  A journal title (`JournalHeader`) takes `large` (30 px, a page title's size) in every mode that shows one, and no hairline under it: the day is its weekday over *Today · date*, the week and month are their range with the year muted.
- **Column widths** (`src/index.css`) — three: `max-w-reading` (about 84 characters a line at every *Note text size*: 574, 656 or 738 px) for the page editor, the journal and whatever follows the notes; `max-w-settings` (736 px, whatever the text size) for Settings (`settings-column` puts its panel on the page editor's axis, the tab rail to its left); `max-w-list` (960 px) for Pages, Tags, Templates, History, Trash, Search and Query.
  In a pane of 1200 px and more (`usePaneAtLeast`), the journal's Day keeps `--side-room` (408 px) free at the right for its tasks (`tasks-beside:`), and its title, formatting toolbar and notes centre in what is left.
  From 1312 px, its Week leaves the reading column for seven day columns and a 240 px task list (`WeekColumns`), as wide as the pane like Month's grid.
  Month and Graph run full width, as canvases.
  A view's title starts its column's edge.
- **ListViewState** (`src/components/common/`) — wraps list + empty + loading + error states.
- **FeatureErrorBoundary** (`src/components/common/`) — wrap each view inside the dispatcher so a crashed view doesn't take down the shell.
- **InlinePicker** (`src/components/editor-toolbar/`) — keyboard-navigable value picker.
