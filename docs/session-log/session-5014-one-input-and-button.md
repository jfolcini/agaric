# Session 5014 — one small input, one busy button, one action row

PR 1 of the design-system sweep (#7602): the small text field, the button that is busy and the button of an empty screen each have one owner, and the hand-made copies are gone.

- `Input` and `SearchInput` take `size="sm"`: 28 px and 12 px text with a mouse, 36 px and 16 px on touch, as `SelectTrigger` has. A field that stands beside `sm` selects or `xs` buttons takes it; a field on its own at the top of a picker, or beside a 36 px control, takes the default. The native `size` attribute is out of the props type.
- The three bare text fields of the property chip's editor and the date field of the pages batch bar were hand-made copies of the same thing, so they are `Input` now. `SidebarInput` set a height of its own and nothing used it: deleted.
- `Button loading` disables, sets `aria-busy` and spins in the leading icon's place, or over the label. The label stays in the DOM at `opacity: 0`, not `visibility: hidden`, which would take the button's name away. `Spinner size={null}` takes the button's icon size, or an `xs` button would grow by 4 px.
- `AlertDialogAction` is a `Button`, so a confirm dialog's action takes `variant` and `loading` too.
- Labels that changed while busy (*Checking…*, *Rebuilding…*, *Creating…*, and seven copies of *Loading…* on *Load more*) made the button change width. They are gone, in five languages. *Load more* keeps its spoken name while loading.
- `EmptyState` lays out its action's row and gives it the ordinary text colour: a ghost or outline button inherits its colour, and there it inherited the muted one.

Shown red on the old code: the eight new unit tests of `button`, `input`, `search-input` and `EmptyState`.
In the browser, `e2e/filter-bar-layout.spec.ts` measures the fields of a filter's form and of *Page properties* with a mouse and on a phone, and goes red without `coarse:h-9` (28 px where it expects 36). `e2e/button-loading-width.spec.ts` measures each gallery button at rest and busy, and goes red when the busy button drops its label.

`just ui-review` changed 53 of 445 pictures. The ones a person would notice: fields on a phone's property sheets are 36 px instead of 28, the type filter of History is 36 px with a mouse like the fields of other views, the fields of the link popover are smaller, and the button of an empty screen is in the ordinary text colour.

An independent review found six small things, all fixed in this PR: a leftover margin on the *Clear filters* button of a search that finds nothing, *Saving…* as a button label in the voice note dialog, a hand-made `aria-busy` on *Create* for an agent (two *Retry* buttons of query results had the same), a 36 px field beside 32 px buttons in the quick capture setting, and translators' notes and a test comment that described what is gone.
