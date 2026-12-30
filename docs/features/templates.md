# Templates

Pages marked as templates, that is, whose `template` property is `true`, and the space's journal template.

- **Browse**: each template is a page; the row shows a preview of its first child block, rendered as text without its Markdown.
  A search field narrows the list, and each row is badged *Journal template* or *Page template*.
  Below the templates, the first two placeholders a template can use (`<% today %>`, `<% time %>`) and a count of the rest; the ⓘ beside them lists all of them, each with what it fills in.
- **Create** a template from the name field and its *Create template* button beside it; *Stop using … as a template* on a row keeps the page. On the journal template's row it ends that use too, so new days start empty.
- **Make a page a template**: the page menu's *Use as template*; *Stop using as template* undoes it.
- **Start a page from a template**: *Start from* in the [New page dialog](pages.md).
  The page opens with the template's blocks, their task states, dates and properties included, and the caret where the template says `{{cursor}}`; the template page's own properties, tags and icon are not copied.
  One `Ctrl+Z` takes the blocks away and leaves the page; if they cannot be put in, the page opens empty and says so.
- **Insert a template**: in any block, type `/template`, then part of a template's name, and press `Enter`; the list opens at the caret, or on a phone in a sheet, and its last row, *Manage templates…*, opens this view.
  The template's blocks, with their task states, priorities, dates and properties, go right after the current block, or in its place when it is empty; a failed insert adds nothing and says so, and one `Ctrl+Z` removes a whole insert.
- **Variables**: `<% today %>`, `<% time %>`, `<% datetime %>`, `<% page title %>`, `<% weekday %>`, `<% month %>`, `<% isoweek %>` and `<% date+N %>` / `<% date-N %>` are filled in as the template is inserted.
  A date or time name takes a `:FORMAT`, such as `<% today:EEEE, MMMM d %>`, in date-fns or Moment tokens; with `{{date}}`, `{{time}}` and `{{title}}` also read, Obsidian templates work.
  In a journal day the dates are that day's, not today's, and day and month names are in English.
  A journal day or a meeting is made without a value its property no longer takes, such as text under a property that holds a link now, and a message names it.
- **Journal template**: the template page new daily pages in the space copy, nesting included.
  A space has one: setting another page takes the place of the last.
  Set it from the page menu (*Set as journal template*) or Settings › General › *Journal template* — see [spaces.md](spaces.md).
