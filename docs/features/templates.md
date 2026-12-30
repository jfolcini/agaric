# Templates

Pages marked as templates, that is, whose `template` property is `true`, and the space's journal template.

- **Browse**: each template is a page; the row shows a preview of its first child block, rendered as text without its Markdown.
  A search field narrows the list, and each row is badged *Journal template* or *Page template*; a narrow phone shows only the first, and the ⓘ beside it says which a row is.
  The whole row opens the template; `Ctrl`+click or a middle click opens it in a tab behind, `Shift`+click in the side pane, and the arrow keys go from row to row, down from the search field too.
  Below the templates, the first two placeholders a template can use (`<% today %>`, `<% time %>`) and a count of the rest; the ⓘ beside them lists all of them, `{{cursor}}` too, each with what it does.
- **Create** a template from the name field and its *Create template* button beside it, which opens it; a name the space already has is refused under the field. *Stop using … as a template* on a row keeps the page. On the journal template's row it ends that use too, so new days start empty.
- **Make a page a template**: the page menu's *Use as template*; *Stop using as template* undoes it. A tag's own page does not offer it.
  A template says so at the end of the tag row under its title, *Page template* or *Journal template*, which opens this view.
- **Start a page from a template**: *Start from* in the [New page dialog](pages.md).
  The page opens with the template's blocks, their task states, dates and properties included, and the caret where the template says `{{cursor}}`; the template page's own properties, tags and icon are not copied.
  One `Ctrl+Z` takes the blocks away and leaves the page; if they cannot be put in, the page opens empty and says so.
- **Insert a template**: in any block, type `/template`, then part of a template's name, and press `Enter`; the list opens at the caret, or on a phone in a sheet, and its last row, *Manage templates…*, opens this view. With no templates yet, a message says how to make one.
  The template's blocks, with their task states, priorities, dates and properties, go right after the current block, or in its place when it is empty; a failed insert adds nothing and says so, and one `Ctrl+Z` removes a whole insert.
- **Variables**: `<% today %>`, `<% time %>`, `<% datetime %>`, `<% page title %>`, `<% weekday %>`, `<% month %>`, `<% isoweek %>` and `<% date+N %>` / `<% date-N %>` are filled in as the template is inserted.
  A date or time name takes a `:FORMAT`, such as `<% today:EEEE, MMMM d %>`, in date-fns or Moment tokens; with `{{date}}`, `{{time}}` and `{{title}}` also read, Obsidian templates work.
  In a journal day the dates are that day's, not today's, and day and month names are in English.
  A journal day or a meeting is made without a value its property no longer takes, such as text under a property that holds a link now, and a message names it.
- **Journal template**: the template page new daily pages in the space copy, nesting included.
  A space has one: setting another page takes the place of the last.
  Set it from the page menu (*Set as journal template*) or Settings › General › *Journal template* — see [spaces.md](spaces.md).
