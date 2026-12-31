/**
 * i18n namespace: properties
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const properties: Record<string, string> = {
  // Translators: Query block (a saved search embedded in a page, showing live results):
  // empty state under its header when nothing matches.
  'query.noResults': 'No results',

  // Translators: Query block shown as a table: column headers. "State" = task state (TODO,
  // DONE…); "Page" = the page each result block is on. Keep short.
  // Table-mode column headers (`useQueryTableColumns`).
  'query.column.content': 'Content',
  'query.column.status': 'State',
  'query.column.priority': 'Priority',
  'query.column.dueDate': 'Due date',
  'query.column.scheduled': 'Scheduled',
  'query.column.page': 'Page',

  // Translators: Query block error messages, shown in place of its results. Keep `key:NAME`
  // and `target:ULID` verbatim: they are the query's own literal syntax.
  // {{type}} = the unknown query type the user wrote.
  // Inline-query validation/error text (`useQueryExecution.ts`,
  // `useAdvancedQuery.ts`), rendered inline in QueryResult's error state.
  // `key:NAME` / `target:ULID` are the inline-query mini-language's own
  // literal parameter syntax (not the search-DSL glossary) — kept verbatim.
  'query.propertyRequiresKey': 'Property query requires key:NAME parameter',
  'query.backlinksRequiresTarget': 'This query needs a page: add target: and pick one',
  'query.unknownType': 'Unknown query type: {{type}}',
  'query.expressionEmpty': 'Query expression is empty',
  'query.failed': 'Query failed',
  // A query block in the search syntax (`query-text.ts`): each token it
  // cannot run, joined into the block's error state.
  // Translators: One problem in a query block written in search syntax; problems are joined
  // with "; ". {{token}} = the filter as typed (e.g. "tag:#work"), {{message}} = the reason, e.g.
  // query.text.unknownTag (inserted, so no capital); {{name}} = the tag name typed.
  'query.text.problem': '{{token}}: {{message}}',
  'query.text.unknownTag': "no tag named '{{name}}' in this space",
  'query.text.noThisPage': 'there is no page for this-page to name here',
  'query.text.unknownPage': "no page titled '{{name}}' in this space",

  // Translators: Query block header: number of results. The "Partial" forms are used while more
  // results remain unloaded, so the count is only what has loaded so far.
  // Inline query result count. When more pages remain unloaded
  // (`hasMore`), the loaded-so-far count is NOT the true total, so it is
  // labelled as partial ("first N loaded…") rather than presented as the
  // final count (which would mislead vs. the AdvancedQueryView total).
  'query.resultCount_one': '{{count}} result',
  'query.resultCount_other': '{{count}} results',
  'query.resultCountPartial_one': 'first {{count}} loaded',
  'query.resultCountPartial_other': 'first {{count}} loaded',

  // Translators: Query block header badge for a query made in the advanced builder, whose text
  // cannot be shown. {{count}} = number of filter conditions.
  // Label for a structured (`v2:`) inline query, whose payload is opaque
  // base64 — show the condition count rather than the raw expression.
  'query.advancedQueryLabel_one': 'Advanced query · {{count}} condition',
  'query.advancedQueryLabel_other': 'Advanced query · {{count}} conditions',

  // Translators: Advanced Query view (the Query page opened from the Pages header): intro text
  // above the filter builder, empty state, and the total line above the results.
  // {{count}} = matching blocks, or result groups when the results are grouped.
  // Advanced-query surface.
  'advancedQuery.description':
    'Find blocks by any mix of tags, properties, dates and text. With no conditions, every block in this space is listed.',
  'advancedQuery.noResults': 'No blocks match these filters',
  'advancedQuery.totalCount_one': '{{count}} matching block',
  'advancedQuery.totalCount_other': '{{count}} matching blocks',
  'advancedQuery.groupCount_one': '{{count}} group',
  'advancedQuery.groupCount_other': '{{count}} groups',
  // Polite live-region announcement while a query is (re)fetching.
  // Translators: Screen-reader announcement (and loading label) while the results reload.
  'advancedQuery.searching': 'Searching…',

  // Translators: Advanced Query view, controls under the filter builder. "Query controls" is a
  // screen-reader group name; then the label and placeholder of the free-text search box.
  // Advanced-query controls (full-text / sort / group-by / aggregate).
  'advancedQuery.controlsLabel': 'Query controls',
  'advancedQuery.fulltext.label': 'Full-text search',
  'advancedQuery.fulltext.placeholder': 'Search block text…',

  // Translators: Advanced Query view, "Sort by" section: "Add sort" adds a row with a field
  // dropdown, a direction dropdown and an icon-only remove button (screen-reader labels).
  // "Relevance" = text-match ranking, offered only while the text search box is filled.
  'advancedQuery.sort.label': 'Sort by',
  'advancedQuery.sort.add': 'Add sort',
  'advancedQuery.sort.remove': 'Remove sort',
  'advancedQuery.sort.sourceLabel': 'Sort field',
  'advancedQuery.sort.dirLabel': 'Sort direction',
  'advancedQuery.sort.asc': 'Ascending',
  'advancedQuery.sort.desc': 'Descending',
  'advancedQuery.sort.relevance': 'Relevance',

  // Translators: Advanced Query view, options of the sort field dropdown. "Created" / "Last
  // edited" = dates; "Position" = the block's place in its page outline; "Page title" = the
  // page a block is on; "Text" = the block's own words. Choosing "Property" shows a drop-down of properties
  // (screen-reader label).
  'advancedQuery.sort.column.created': 'Created',
  'advancedQuery.sort.column.lastEdited': 'Last edited',
  'advancedQuery.sort.column.position': 'Position',
  'advancedQuery.sort.column.priority': 'Priority',
  'advancedQuery.sort.column.title': 'Page title',
  'advancedQuery.sort.column.content': 'Text',
  'advancedQuery.sort.column.taskState': 'State',
  'advancedQuery.sort.column.dueDate': 'Due date',
  'advancedQuery.sort.column.scheduledDate': 'Scheduled',
  'advancedQuery.sort.propertyKeyLabel': 'Property to sort by',

  // Translators: Advanced Query view, "Group by" dropdown and its options. "None" = no grouping;
  // "State" = task state; "Block type" = page, tag or ordinary block. Choosing "Property" shows
  // a drop-down of properties (screen-reader label).
  'advancedQuery.group.label': 'Group by',
  'advancedQuery.group.thenLabel': 'Then by',
  'advancedQuery.group.sortLabel': 'Sort groups by',
  'advancedQuery.group.sortDirLabel': 'Order of the groups',
  'advancedQuery.group.sortCount': 'Number of blocks',
  'advancedQuery.group.more_one': '{{count}} more group',
  'advancedQuery.group.more_other': '{{count}} more groups',
  'advancedQuery.group.showAll': 'Show all {{total}}',
  'advancedQuery.group.none': 'None',
  'advancedQuery.group.tag': 'Tag',
  'advancedQuery.group.page': 'Page',
  'advancedQuery.group.state': 'State',
  'advancedQuery.group.blockType': 'Block type',
  'advancedQuery.group.priority': 'Priority',
  'advancedQuery.group.property': 'Property',
  'advancedQuery.group.propertyKeyLabel': 'Property key to group by',

  // Translators: Advanced Query view, "Group by" › "Date": groups results by a date. Two dropdowns
  // follow (screen-reader labels): which date (due, scheduled, created, last edited) and the
  // size of each group (day, week, month).
  'advancedQuery.group.dateBucket': 'Date',
  'advancedQuery.group.dateSourceLabel': 'Date to group by',
  'advancedQuery.group.dateSource.due': 'Due',
  'advancedQuery.group.dateSource.scheduled': 'Scheduled',
  'advancedQuery.group.dateSource.created': 'Created',
  'advancedQuery.group.dateSource.lastEdited': 'Last edited',
  'advancedQuery.group.dateUnitLabel': 'Bucket size',
  'advancedQuery.group.dateUnit.day': 'Day',
  'advancedQuery.group.dateUnit.week': 'Week',
  'advancedQuery.group.dateUnit.month': 'Month',

  // Translators: Advanced Query view, "View" toggle: results as a list, a table or a board
  // (Kanban columns of cards). boardHint shows under it while Board is unavailable, tableHint
  // while a table is shown and "Group by" is set.
  'advancedQuery.view.label': 'View',
  'advancedQuery.view.list': 'List',
  'advancedQuery.view.table': 'Table',
  'advancedQuery.view.tableHint': 'A table shows no groups.',
  'advancedQuery.view.board': 'Board',
  'advancedQuery.view.boardHint': 'Group by State or by a choice property to see a board.',

  // Translators: Advanced Query board view (Kanban columns of cards). "No value" / "Other values"
  // are column titles for blocks with no value / a value outside the options; "No value" also heads
  // that group in a grouped list. {{column}} = a
  // column title; moved / moveFailed are toasts after moving a card. dragInstructions is read
  // by screen readers; its "Move to…" must match the card button text (board.moveTo).
  'advancedQuery.board.noValue': 'No value',
  'advancedQuery.board.other': 'Other values',
  'advancedQuery.board.emptyColumn': 'No blocks in “{{column}}”',
  'advancedQuery.board.moveTo': 'Move to…',
  'advancedQuery.board.moved': 'Moved to {{column}}',
  'advancedQuery.board.moveFailed': 'Could not move the card',
  'advancedQuery.board.dragInstructions':
    'Drag a card onto another column to move it there, or use the card’s Move to… button.',

  // Translators: Advanced Query view, "Summaries" section (totals computed over the results):
  // "Add summary" adds a row with a type dropdown, a target dropdown and an icon-only remove
  // button; "Summary type" / "Summarize" are the screen-reader names of the two dropdowns.
  'advancedQuery.aggregate.label': 'Summaries',
  'advancedQuery.aggregate.add': 'Add summary',
  'advancedQuery.aggregate.remove': 'Remove summary',
  'advancedQuery.aggregate.opLabel': 'Summary type',
  'advancedQuery.aggregate.targetLabel': 'Summarize',

  // Translators: Summary types (math aggregates): options of the type dropdown, and the start of
  // each result chip, as in "Sum: 42". Count = number of values; Average = mean.
  'advancedQuery.aggregate.op.count': 'Count',
  'advancedQuery.aggregate.op.sum': 'Sum',
  'advancedQuery.aggregate.op.avg': 'Average',
  'advancedQuery.aggregate.op.min': 'Minimum',
  'advancedQuery.aggregate.op.max': 'Maximum',

  // Translators: What a summary is computed over: options of the target dropdown. "Rows" = the
  // result rows themselves; "Position" = the block's place in its outline. "Property" shows a
  // drop-down of properties (screen-reader label).
  'advancedQuery.aggregate.target.none': 'Rows',
  'advancedQuery.aggregate.target.priority': 'Priority',
  'advancedQuery.aggregate.target.position': 'Position',
  // `AggregateTarget::Property`: sum/avg/min/max over a
  // named property's numeric value, not just the two fixed columns above.
  'advancedQuery.aggregate.target.property': 'Property',
  'advancedQuery.aggregate.propertyKeyLabel': 'Property to summarize',

  // Translators: Advanced Query, a summary by name: {{op}} = one of the op.* words above, {{name}} =
  // what it is worked out over, a property's name or a target.* word ("Sum of Cost").
  'advancedQuery.aggregate.named': '{{op}} of {{name}}',

  // Translators: Advanced Query summary chip suffix, after a chip like "Average: 2.5". Keep the
  // math notation "n="; {{n}} = how many numeric values were counted.
  // The contributing NUMERIC count beside a sum/avg/min/max
  // chip, when the request also asked for a matching Count over the same
  // target (`avg` divides by this, not the total row count).
  // Interpolated as `{{n}}`, deliberately NOT `{{count}}`. i18next keys its
  // plural machinery on the option name `count`, and this is a bare number in
  // mathematical notation with no surrounding noun to inflect — there is no
  // singular wording for it to select. Naming it `count` would opt into
  // pluralisation for a string that can never pluralise, and then need an
  // entry in `PRE_EXISTING_COUNT_EXEMPT` to say so.
  'advancedQuery.aggregate.contributingCount': '(n={{n}})',

  // Translators: Advanced Query results. summaryLabel / group.summaryLabel are screen-reader names
  // of the summary chips and the grouped list;
  // countLabel sits beside each group heading, {{count}} = blocks in that group.
  'advancedQuery.aggregate.summaryLabel': 'Summary results',
  'advancedQuery.group.summaryLabel': 'Group results',
  'advancedQuery.group.countLabel_one': '{{count}} block',
  'advancedQuery.group.countLabel_other': '{{count}} blocks',

  // Translators: Advanced Query view: the one-line summary of the query above the results, and the
  // button under which the query form folds away. {{term}} = a condition or a parenthesised group;
  // "and" / "or" join conditions mid-sentence (lowercase); {{text}} = the full-text term; {{keys}} =
  // sort fields, each followed by an arrow; {{key}} = what the results are grouped by.
  'advancedQuery.summary.not': 'NOT {{term}}',
  'advancedQuery.summary.and': 'and',
  'advancedQuery.summary.or': 'or',
  'advancedQuery.summary.text': 'text “{{text}}”',
  'advancedQuery.summary.sort': 'sorted by {{keys}}',
  'advancedQuery.summary.group': 'grouped by {{key}}',
  'advancedQuery.summary.groupSort': 'groups sorted by {{key}}',
  'advancedQuery.form.edit': 'Edit query',

  // Translators: Advanced Query filter builder (nested AND / OR groups of conditions), also in the
  // Build Query dialog's Advanced tab. "Filter" / "Filter group" are screen-reader names of the
  // top and nested groups; "Match" names the All / Any toggle (how a group combines its
  // conditions), whose explanations open from the ⓘ beside it ("About All and Any" is that ⓘ's
  // screen-reader label).
  // Nested And/Or/Not boolean filter builder.
  'advancedQuery.builder.rootLabel': 'Filter',
  'advancedQuery.builder.groupLabel': 'Filter group',
  'advancedQuery.builder.opLabel': 'Match',
  'advancedQuery.builder.op.and': 'All',
  'advancedQuery.builder.op.or': 'Any',
  'advancedQuery.builder.op.andTitle': 'Match ALL of the conditions in this group (AND)',
  'advancedQuery.builder.op.orTitle': 'Match ANY of the conditions in this group (OR)',
  'advancedQuery.builder.opInfoLabel': 'About All and Any',

  // Translators: Builder NOT toggle on each group and condition: "NOT" is the short button text
  // (shown in capitals); "About NOT" names the ⓘ beside a group's NOT, which opens the
  // explanation. kindGroup / kindLeaf are inserted mid-sentence (lowercase) as {{kind}}:
  // "group" = a nested group, "condition" = one filter.
  'advancedQuery.builder.negate': 'NOT',
  'advancedQuery.builder.negateInfoLabel': 'About NOT',
  'advancedQuery.builder.negateHelp':
    'NOT on a group or a condition matches the blocks it would otherwise leave out.',
  'advancedQuery.builder.kindGroup': 'group',
  'advancedQuery.builder.kindLeaf': 'condition',

  // Translators: Builder buttons. "Remove {{kind}}" is the remove button of a nested group and
  // the screen-reader label of a condition's remove icon. The empty texts show with no
  // conditions: emptyGroup in a group inside the query, the other two in the query itself.
  // "Clear conditions" takes every condition away and leaves the sort, groups and so on.
  'advancedQuery.builder.addFilter': 'Add filter',
  'advancedQuery.builder.clear': 'Clear conditions',
  'advancedQuery.builder.addGroup': 'Add group',
  'advancedQuery.builder.removeNode': 'Remove {{kind}}',
  'advancedQuery.builder.emptyGroup': 'No conditions yet: this group changes nothing',
  'advancedQuery.builder.emptyGroupAnd': 'No conditions yet: every block matches',
  'advancedQuery.builder.emptyGroupOr': 'No conditions yet: no block matches',

  // Translators: Advanced Query view, its "Saved views" menu (named queries saved in this space;
  // the menu's other texts are pageBrowser.savedViews.*): "New query" empties the form; toasts
  // when saving, renaming or applying a view fails, and the Rename row with its dialog. {{name}} =
  // the view name; nameIsDate: a name may not look like a date.
  'advancedQuery.savedViews.new': 'New query',
  'advancedQuery.savedViews.saveError': 'Could not save the view',
  'advancedQuery.savedViews.nameTaken':
    'A page or view named "{{name}}" already exists in this space',
  'advancedQuery.savedViews.nameIsDate': 'A view cannot be named like a date: "{{name}}"',
  'advancedQuery.savedViews.renameError': 'Could not rename the view',
  'advancedQuery.savedViews.loadError': 'Could not load this view',
  'advancedQuery.savedViews.rename': 'Rename',
  'advancedQuery.savedViews.renamePrompt': 'New name for this view:',

  // Translators: the same menu's "Copy as query block" row, which puts a view on the clipboard as
  // a {{query …}} line to paste into a page. copied / copiedWithout are the toasts after it;
  // {{parts}} = what the view has and the pasted query has not, joined with "and": the part.*
  // words (order = its sort, summaries = its totals, counts and averages, board = the columns view), lowercase in English.
  // copyUnfit / copyUnfitWords are the second line of the row when it is off; the second for a view whose search words are what cannot be saved.
  'advancedQuery.savedViews.copyAsBlock': 'Copy as query block',
  'advancedQuery.savedViews.copied': 'Copied. Paste it into an empty line.',
  'advancedQuery.savedViews.copiedWithout': 'Copied without its {{parts}}',
  'advancedQuery.savedViews.part.columns': 'columns',
  'advancedQuery.savedViews.part.order': 'order',
  'advancedQuery.savedViews.part.groups': 'groups',
  'advancedQuery.savedViews.part.summaries': 'summaries',
  'advancedQuery.savedViews.part.board': 'board',
  'advancedQuery.savedViews.copyUnfit': 'Search words and these conditions do not fit in one block',
  'advancedQuery.savedViews.copyUnfitWords': 'These search words do not fit in a block',
  'advancedQuery.savedViews.copyFailed': 'Could not copy the view',

  // Translators: Build Query dialog, Operator dropdown: description shown beside each math symbol
  // (=, ≠, <, >, ≤, ≥). Lowercase.
  'query.operator.eqDesc': 'equals',
  'query.operator.neqDesc': 'not equal',
  'query.operator.ltDesc': 'less than',
  'query.operator.gtDesc': 'greater than',
  'query.operator.lteDesc': 'less than or equal',
  'query.operator.gteDesc': 'greater than or equal',

  // Translators: Build Query dialog (creates or edits a query block in a page): title, subtitle,
  // and the query-type toggle (typeLabel = its screen-reader name). "Incoming links" = blocks
  // that link to a given page.
  'queryBuilder.title': 'Build query',
  'queryBuilder.description': 'Create an inline query to embed in your page.',
  'queryBuilder.typeLabel': 'Query type',
  'queryBuilder.type.tag': 'Tag',
  'queryBuilder.type.property': 'Property',
  'queryBuilder.type.backlinks': 'Incoming links',

  // Translators: Build Query dialog form fields (label, placeholder) for each query type.
  'queryBuilder.propertyKey': 'Property key',
  'queryBuilder.propertyOperator': 'Operator',
  'queryBuilder.propertyValue': 'Value',
  'queryBuilder.backlinkTarget': 'Target page',

  // Translators: Build Query dialog: checkbox to show the results as a table, and the heading of
  // the preview of the generated query.
  'queryBuilder.showAsTable': 'Show results as table',
  'queryBuilder.preview': 'Preview',

  // Translators: the query read out in plain words, in the Build Query dialog's preview and over a
  // query block's results. {{expr}} = tag names typed, {{key}} / {{value}} = property key / value,
  // {{target}} = a page's title or "This page" (a page ID in the preview), {{op}} = one
  // of the readable.op.* phrases below (inserted mid-sentence, lowercase).
  'queryBuilder.readable.tag': 'Blocks tagged with {{expr}}',
  'queryBuilder.readable.propertyKeyOnly': 'Blocks with property "{{key}}" set to anything',
  'queryBuilder.readable.propertyKeyValue': 'Blocks where property "{{key}}" {{op}} "{{value}}"',
  'queryBuilder.readable.backlinks': 'Blocks that link to {{target}}',
  'queryBuilder.readable.table': 'Display as a table.',
  'queryBuilder.readable.op.eq': 'is',
  'queryBuilder.readable.op.neq': 'is not',
  'queryBuilder.readable.op.lt': 'is less than',
  'queryBuilder.readable.op.lte': 'is at most',
  'queryBuilder.readable.op.gt': 'is greater than',
  'queryBuilder.readable.op.gte': 'is at least',

  // Translators: Build Query dialog footer buttons: Insert (new query) or Update (editing one).
  'queryBuilder.insertButton': 'Insert query',
  'queryBuilder.updateButton': 'Update query',
  'queryBuilder.cancelButton': 'Cancel',

  // Translators: Query block header: screen-reader label of the pencil button that opens the Build
  // Query dialog; propertiesFailed = error toast when the table's columns fail to load.
  'queryBuilder.editButton': 'Edit query',
  'queryBuilder.propertiesFailed': 'Failed to load query result properties',

  // Translators: Build Query dialog mode tabs: "Simple" form or "Advanced" nested-group builder
  // (mode.label = screen-reader name of the tabs); filterCount counts the conditions added.
  // notText / textOnly explain a query that is stored coded or can only be edited as text.
  'queryBuilder.mode.label': 'Builder mode',
  'queryBuilder.mode.simple': 'Simple',
  'queryBuilder.mode.advanced': 'Advanced',
  'queryBuilder.advanced.hint': 'Combine conditions with AND / OR / NOT and nested groups.',
  'queryBuilder.advanced.empty': 'Add at least one filter to build an advanced query.',
  'queryBuilder.advanced.filterCount_one': '{{count}} filter',
  'queryBuilder.advanced.filterCount_other': '{{count}} filters',
  'queryBuilder.advanced.notText':
    "This filter can't be written as text, so the block stores it in a coded form.",
  'queryBuilder.textOnly':
    'This query uses a filter the builder has no control for. It can only be edited as text, in the block itself.',

  // Translators: BlockPropertyDrawer (side panel listing a block's properties): title, subtitle,
  // loading text, empty state, and the error (toast, or the error state in Settings › Properties)
  // when properties fail to load.
  'property.drawerTitle': 'Block properties',
  'property.drawerDescription': 'View, edit and add properties for this block.',
  'property.loading': 'Loading...',
  'property.noProperties': 'No properties set',
  'property.loadFailed': 'Failed to load properties',

  // Translators: Block property editing: error toasts, the screen-reader label of a property's
  // remove button, the add button, and the title of the dialog that deletes the property itself. In
  // invalidBoolean, "true" and "false" are the literal values to type: keep them.
  'property.saveFailed': 'Failed to save property',
  'property.deleteFailed': 'Failed to delete property',
  'property.delete': 'Delete property',
  'property.addProperty': 'Add property',
  'property.invalidNumber': 'Invalid number value',
  'property.invalidBoolean': 'Not a yes or no: use true or false',
  'property.invalidDatetime': 'Invalid date and time — use YYYY-MM-DD HH:MM',
  'property.deleteConfirm': 'Delete the property “{{name}}”?',
  'property.createDefFailed': 'Failed to create the property',

  // Translators: Display names of built-in block properties (field labels). "Due" / "Scheduled" =
  // task dates; "Effort" = estimated work time; "Repeat" = the recurring-task setting.
  'property.dueDate': 'Due',
  'property.scheduledDate': 'Scheduled',
  'property.effort': 'Effort',
  'property.assignee': 'Assignee',
  'property.location': 'Location',
  'property.repeat': 'Repeat',
  'property.priority': 'Priority',

  // Translators: BlockPropertyDrawer fields and inline property chips: screen-reader labels of the
  // clear, value and checkbox controls ({{key}} = property name), the Yes / No a true/false
  // property shows, and openRefTarget on a chip linking to a page ({{title}} = page title).
  'property.clearDueDate': 'Clear due date',
  'property.clearScheduledDate': 'Clear scheduled date',
  'property.valueLabel': '{{key}} value',
  'property.booleanToggle': '{{key}}, yes or no',
  'property.booleanTrue': 'Yes',
  'property.booleanFalse': 'No',
  'property.openRefTarget': 'Open {{title}}',

  // Translators: A property holding several values (a list): screen-reader label and placeholder
  // of the add-item box ({{key}} = property name), and the remove label of each item chip
  // ({{item}} = the item's text).
  // The items of a property that holds several values.
  'property.addListItem': 'Add an item to {{key}}',
  'property.addListItemPlaceholder': 'Add an item',
  'property.removeListItem': 'Remove {{item}}',

  // Translators: A property value that doesn't fit its property's type. unfitReview = tooltip of
  // the warning icon (opens Settings › Properties); unfitChipLabel = screen-reader chip label.
  // {{key}} = property name, {{value}} = the stored value.
  'property.unfitReview': "{{value}} doesn't fit {{key}}: review its values",
  'property.unfitChipLabel': "{{key}}: {{value}}, doesn't fit",

  // Translators: Placeholder of a property dropdown (pick a property).
  'property.selectProperty': 'Select property...',

  // Translators: Settings › Properties: error toasts when loading, creating, editing the options
  // of, or deleting a property definition (a property's declared type and options).
  'property.errorCreate': 'Failed to create the property',
  'property.errorUpdate': 'Failed to update options',
  'property.errorDelete': 'Failed to delete the property',

  // Translators: Settings › Properties (the space's property definitions): search box, empty
  // state, and the create form: key box, type dropdown (screen-reader label "Type"), Create button.
  'propertiesView.search': 'Search properties...',
  'propertiesView.empty': 'No properties yet',
  'propertiesView.createKey': 'Property key',
  'propertiesView.createType': 'Type',
  'propertiesView.create': 'Create',

  // Translators: Settings › Properties delete confirmation (title + body) and toasts. In
  // deleteRefusedInUse, {{reason}} = the app's full sentence saying the property is still in use.
  // inUse… = the dialog shown instead while blocks have the property; its buttons are Close and
  // propertiesView.mergeAction.
  'propertiesView.deleteDesc':
    "A property still in use in this space can't be deleted. Remove it from every block that uses it first.",
  'propertiesView.inUseTitle': '“{{name}}” is in use',
  'propertiesView.inUseDescription_one':
    '{{count}} block has it. Take it off that block before you delete it.',
  'propertiesView.inUseDescription_other':
    '{{count}} blocks have it. Take it off those blocks before you delete it.',
  'propertiesView.inUseTrashNote':
    'Blocks in the Trash that have it are not counted here; permanently delete those too.',
  'propertiesView.deleted': 'Property deleted',
  'propertiesView.deleteRefusedInUse':
    '{{reason}} Blocks in the Trash count too, until you permanently delete them.',

  // Translators: Settings › Properties, badge beside each property: how many blocks use it.
  'propertiesView.usageCount_one': '{{count}} use',
  'propertiesView.usageCount_other': '{{count}} uses',

  // Translators: Settings › Properties toasts after a change (each offers Undo), and the error
  // toasts when a description cannot be saved or that Undo fails.
  'propertiesView.created': 'Property created',
  'propertiesView.optionsSaved': 'Options saved',
  'propertiesView.descriptionSaved': 'Description saved',
  'propertiesView.descriptionFailed': 'Failed to save the description',
  'propertiesView.undoFailed': 'Could not undo the change to the property',

  // Translators: Settings › Properties: error under a key box (a new property's, or the Name of a
  // property's sheet) when that key already exists.
  'propertiesView.duplicateKey': 'A property with this key already exists',

  // Translators: Settings › Properties: screen-reader label of a user property's row, which opens
  // its sheet; the line under the sheet's title (the property's name), its field labels, the hint
  // inside its empty Description box, and its buttons. {{key}} = property key. The … buttons each
  // open a dialog of their own.
  'propertiesView.editLabel': 'Edit property {{key}}',
  'propertiesView.editDescription':
    'Rename or describe it, change its type or options, or merge, copy or delete it.',
  'propertiesView.nameLabel': 'Name',
  'propertiesView.descriptionLabel': 'Description',
  'propertiesView.descriptionPlaceholder': 'What this property is for',
  'propertiesView.typeLabel': 'Type',
  'propertiesView.optionsLabel': 'Options',
  'propertiesView.changeTypeAction': 'Change type…',
  'propertiesView.mergeAction': 'Merge into another property…',
  'propertiesView.copyAction': 'Copy to another space…',
  'propertiesView.deleteAction': 'Delete property',

  // Translators: Settings › Properties: lock badge on a built-in (fixed) property, and the label
  // before the space dropdown that picks whose definitions are listed ("Properties in [space]").
  'propertiesView.builtIn': 'Built-in',
  'propertiesView.builtInHeading': 'Built-in properties',
  'propertiesView.definitionsIn': 'Properties in',

  // Translators: the names of the built-in properties, wherever a property is named: on a block, in
  // History, in a table's columns, in Settings › Properties. repeatSeq = how often the task has
  // repeated so far; repeatOrigin = the first task of the series.
  'propertiesView.builtinName.todoState': 'Todo State',
  'propertiesView.builtinName.priority': 'Priority',
  'propertiesView.builtinName.dueDate': 'Due Date',
  'propertiesView.builtinName.scheduledDate': 'Scheduled Date',
  'propertiesView.builtinName.createdAt': 'Created At',
  'propertiesView.builtinName.completedAt': 'Completed At',
  'propertiesView.builtinName.repeat': 'Repeat',
  'propertiesView.builtinName.repeatUntil': 'Repeat Until',
  'propertiesView.builtinName.repeatCount': 'Repeat Count',
  'propertiesView.builtinName.repeatSeq': 'Repeat Seq',
  'propertiesView.builtinName.repeatOrigin': 'Repeat Origin',
  'propertiesView.builtinName.space': 'Space',
  'propertiesView.builtinName.isSpace': 'Is Space',
  'propertiesView.builtinName.listStyle': 'List Style',
  'propertiesView.builtinName.meetingDate': 'Meeting Date',

  // Translators: Settings › Properties, the line under each built-in property's name saying what
  // it is for. Leave the values a user types as they are: TODO, DOING, DONE, CANCELLED, 1, 2, 3,
  // +1w, .+1w and daily.
  'propertiesView.builtinDescription.todoState':
    'The task state: TODO, DOING, DONE or CANCELLED. A block with one is a task, which the Agenda lists.',
  'propertiesView.builtinDescription.priority':
    'How urgent a task is: 1 is the highest, then 2 and 3. The Agenda can sort and filter by it.',
  'propertiesView.builtinDescription.dueDate':
    'The day a task must be done by. The Agenda shows it, and its flag turns red once the day has passed.',
  'propertiesView.builtinDescription.scheduledDate':
    'The day you plan to work on a task. The Agenda shows the task on that day.',
  'propertiesView.builtinDescription.createdAt':
    'The day the block first became a task. Set by the app.',
  'propertiesView.builtinDescription.completedAt':
    'The day the task was marked DONE. Set by the app.',
  'propertiesView.builtinDescription.repeat':
    'How a task repeats, such as +1w, .+1w or daily. Marking it DONE creates its next occurrence.',
  'propertiesView.builtinDescription.repeatUntil': 'The last day a repeating task can fall on.',
  'propertiesView.builtinDescription.repeatCount':
    'How many times a repeating task repeats after its first occurrence.',
  'propertiesView.builtinDescription.repeatSeq':
    'How many times a repeating task has repeated so far. Counted only when the task has a repeat count. Set by the app.',
  'propertiesView.builtinDescription.repeatOrigin':
    'The first task of this repeating series, which later ones link back to. Set by the app.',
  'propertiesView.builtinDescription.space': 'The space the block belongs to. Set by the app.',
  'propertiesView.builtinDescription.isSpace': 'Marks a page as a space. Set by the app.',
  'propertiesView.builtinDescription.listStyle':
    'Whether the block is a bulleted or a numbered list item.',
  'propertiesView.builtinDescription.meetingDate':
    'The date of a meeting page, so queries can find meetings by date.',

  // Translators: Settings › Properties, the menu of the other spaces that a property's "Copy to
  // another space…" opens, and its toasts. {{key}} = property key, {{space}} = space name,
  // {{type}} = the type already defined there, its name (`pageProperty.numberType`).
  'propertiesView.copyToSpaceMenuLabel': 'Spaces to copy {{key}} to',
  'propertiesView.copiedToSpace': 'Copied {{key}} to {{space}}',
  'propertiesView.copyKeptExisting':
    '{{space}} already has {{key}} as {{type}}; it was left as it is',
  'propertiesView.copyFailed': 'Failed to copy the property',

  // Translators: Settings › Properties, renaming a property in its sheet: the hint under its Name
  // and toasts. {{key}} / {{from}} / {{to}} = property keys; reservedKey = error for a key the
  // app keeps for itself.
  'propertiesView.renameDescription':
    'Every block in this space that has {{key}}, the Trash included, gets the new key.',
  'propertiesView.keySigns':
    'A name holds only the letters a to z, digits, “-” and “_”, 64 at most',
  'propertiesView.reservedKey': '{{key}} is used by the app',
  'propertiesView.renamed': 'Renamed {{from}} to {{to}}',
  'propertiesView.renameFailed': 'Failed to rename the property',

  // Translators: Toasts after renaming one option of a select property. {{from}} / {{to}} = option
  // names, {{key}} = property key.
  'propertiesView.optionRenamed': 'Renamed {{from}} to {{to}} in {{key}}',
  'propertiesView.renameOptionFailed': 'Failed to rename the option',

  // Translators: Settings › Properties, the dialog of a property's "Merge into…": pick another
  // property; counts preview what moves and what is dropped. {{key}} / {{from}} = the property
  // merged away, {{into}} = the target property; mergeCountsChanged = alert when the counts
  // changed meanwhile.
  'propertiesView.mergeTitle': 'Merge {{key}} into another property',
  'propertiesView.mergeDescription':
    '{{key}} is removed from this space; its values move to the property you pick.',
  'propertiesView.mergeTargetLabel': 'Property to merge into',
  'propertiesView.mergeTargetPlaceholder': 'Pick a property',
  'propertiesView.mergeMoves_one': '{{count}} value moves to {{into}}.',
  'propertiesView.mergeMoves_other': '{{count}} values move to {{into}}.',
  'propertiesView.mergeDrops_one':
    '{{count}} block already has {{into}}; its {{from}} value is removed (Undo brings it back).',
  'propertiesView.mergeDrops_other':
    '{{count}} blocks already have {{into}}; their {{from}} value is removed (Undo brings it back).',
  'propertiesView.mergeTrashNote': 'Blocks in the Trash count too.',
  'propertiesView.mergeCountsChanged': 'The counts changed; check and confirm again.',
  'propertiesView.mergeConfirm': 'Merge',
  'propertiesView.merged': 'Merged {{from}} into {{into}}',
  'propertiesView.mergeFailed': 'Failed to merge the properties',
  'propertiesView.mergePreviewFailed': 'Could not count the values to merge',

  // Translators: Settings › Properties, the dialog of a property's "Change type…": title, body, and the
  // screen-reader label of the new-type dropdown. {{key}} = property key.
  'propertiesView.typeChangeTitle': 'Change the type of {{key}}',
  'propertiesView.typeChangeDescription':
    "Each value of {{key}} in this space is converted to the new type. A value that doesn't fit is kept as it is and no longer counts as that type: the Agenda, for example, skips a value that isn't a date.",
  'propertiesView.typeChangeTypeLabel': 'New type',

  // Translators: Change type dialog, when values become lists or lists become one value: a question
  // label and three short toggle buttons choosing the separator.
  'propertiesView.typeChangeSplitLabel': 'Split each value into items',
  'propertiesView.typeChangeSplitComma': 'Split at commas',
  'propertiesView.typeChangeSplitSemicolon': 'Split at semicolons',
  'propertiesView.typeChangeSplitNone': "Don't split",
  'propertiesView.typeChangeJoinLabel': 'Join the items of each list into one value',
  'propertiesView.typeChangeJoinComma': 'Join with commas',
  'propertiesView.typeChangeJoinSemicolon': 'Join with semicolons',
  'propertiesView.typeChangeJoinNone': "Don't join",

  // Translators: Change type dialog preview and result. {{count}} = values; {{type}} = the new
  // type, its name (`pageProperty.dateType`).
  // The two tabs list values that don't fit / that convert. typeChangeCountsChanged is also the
  // alert of the other value dialogs when the counts changed before confirming.
  'propertiesView.typeChangeConverts_one': '{{count}} value is converted.',
  'propertiesView.typeChangeConverts_other': '{{count}} values are converted.',
  'propertiesView.typeChangeUnfit_one':
    "{{count}} value isn't a {{type}}: it is kept as it is and no longer counts as one.",
  'propertiesView.typeChangeUnfit_other':
    "{{count}} values aren't a {{type}}: they are kept as they are and no longer count as one.",
  'propertiesView.typeChangeTrashNote': 'Blocks in the Trash count too.',
  'propertiesView.typeChangeValuesLabel': 'Values the change touches',
  'propertiesView.typeChangeUnfitTab_one': "Don't fit ({{count}})",
  'propertiesView.typeChangeUnfitTab_other': "Don't fit ({{count}})",
  'propertiesView.typeChangeConvertedTab_one': 'Converted ({{count}})',
  'propertiesView.typeChangeConvertedTab_other': 'Converted ({{count}})',
  'propertiesView.typeChangeCountsChanged': 'The values changed; check and confirm again.',
  'propertiesView.typeChangeConfirm': 'Change type',
  'propertiesView.typeChanged': 'Changed {{key}} to {{type}}',
  'propertiesView.typeChangeFailed': 'Failed to change the property type',
  'propertiesView.typeChangePreviewFailed': 'Could not count the values to change',

  // Translators: Settings › Properties, warning badge beside a property whose values don't all fit
  // its type ({{count}} = such values; keep the badge short), and its screen-reader label.
  'propertiesView.unfitBadge_one': "{{count}} doesn't fit",
  'propertiesView.unfitBadge_other': "{{count}} don't fit",
  'propertiesView.unfitLabel_one': "{{count}} doesn't fit: review the value of {{key}}",
  'propertiesView.unfitLabel_other': "{{count}} don't fit: review the values of {{key}}",

  // Translators: "Values that don't fit" dialog: title, body and counts. {{key}} = property key,
  // {{type}} = its type's name (`pageProperty.dateType`).
  'propertiesView.unfitTitle': "Values of {{key}} that don't fit",
  'propertiesView.unfitDescription':
    "These values don't fit {{key}}'s type or options, so they don't count as a {{type}}. Remove takes them off their blocks, the Trash included; Undo puts them back.",
  'propertiesView.unfitCount_one': "{{count}} value doesn't fit.",
  'propertiesView.unfitCount_other': "{{count}} values don't fit.",
  'propertiesView.unfitInTrash_one': '{{count}} more in the Trash.',
  'propertiesView.unfitInTrash_other': '{{count}} more in the Trash.',

  // Translators: That dialog's list: the reason shown beside each value. {{form}} = how the value
  // is stored, a type's name (`pageProperty.numberType`);
  // {{type}} likewise.
  // unfitNone = empty state when no such values remain.
  'propertiesView.unfitNotAnOption': 'Not one of the options',
  'propertiesView.unfitForm': '{{form}}, not {{type}}',
  'propertiesView.unfitNotAList': 'One value, not a list',
  'propertiesView.unfitAList': 'A list, not one value',
  'propertiesView.unfitItem': "An item isn't a {{type}}",
  'propertiesView.unfitItemNotAnOption': 'An item is not one of the options',
  'propertiesView.unfitNone': "No values left that don't fit",

  // Translators: That dialog's buttons (Remove, Add to options) and toasts. {{count}} = values,
  // {{key}} = property key. "Options" = the fixed choices of a select property.
  'propertiesView.unfitRemove': 'Remove',
  'propertiesView.unfitAddToOptions': 'Add to options',
  'propertiesView.unfitRemoved_one': "Removed {{count}} value of {{key}} that didn't fit",
  'propertiesView.unfitRemoved_other': "Removed {{count}} values of {{key}} that didn't fit",
  'propertiesView.unfitAddedToOptions': 'Added the values to the options of {{key}}',
  'propertiesView.unfitNothingToAdd': 'Nothing to add: only a text can become an option',
  'propertiesView.unfitRemoveFailed': "Failed to remove the values that don't fit",
  'propertiesView.unfitAddFailed': 'Failed to add the values to the options',

  // Translators: "Convert…" step of that dialog: a replacement for each value. {{type}} = a
  // type's name; per value, block counts (convertBlocks, convertInTrash, joined by ", ")
  // and a replacement field whose convertLeave choice keeps the value; then the button and toasts.
  'propertiesView.convertOpen': 'Convert…',
  'propertiesView.convertIntro':
    'Give each value a replacement that fits a {{type}}. A value left empty stays as it is.',
  'propertiesView.convertIntroList':
    'Give each value a replacement: its items, each a {{type}}, separated by commas. A value left empty stays as it is.',
  'propertiesView.convertBlocks_one': '{{count}} block',
  'propertiesView.convertBlocks_other': '{{count}} blocks',
  'propertiesView.convertInTrash_one': '{{count}} in the Trash',
  'propertiesView.convertInTrash_other': '{{count}} in the Trash',
  'propertiesView.convertReplacementLabel': 'Replacement for {{value}}',
  'propertiesView.convertLeave': 'Leave as it is',
  'propertiesView.convertAllDaysTimeLabel': 'Time for every day',
  'propertiesView.convertAllDaysConfirm_one': 'Set {{count}} day to this time',
  'propertiesView.convertAllDaysConfirm_other': 'Set all {{count}} to this time',
  'propertiesView.convertAllDaysSkipped_one':
    '{{count}} day left as it is: that time does not exist on {{days}}',
  'propertiesView.convertAllDaysSkipped_other':
    '{{count}} days left as they are: that time does not exist on {{days}}',
  'propertiesView.convertSummary_one': '{{count}} block will change.',
  'propertiesView.convertSummary_other': '{{count}} blocks will change.',
  'propertiesView.convertConfirm_one': 'Convert {{count}}',
  'propertiesView.convertConfirm_other': 'Convert {{count}}',
  'propertiesView.convertDone_one': 'Converted {{count}} value of {{key}}',
  'propertiesView.convertDone_other': 'Converted {{count}} values of {{key}}',
  'propertiesView.convertFailed': "Failed to convert the values that don't fit",

  // Translators: "Move to…" step of that dialog: move the values to another property on the same
  // blocks. {{key}} = this property, {{into}} = the target property, {{count}} = values.
  'propertiesView.moveOpen': 'Move to…',
  'propertiesView.moveIntro':
    "Move them to another property, on the same blocks. A value moves where that property's type takes it; it stays on {{key}} when it doesn't, or when its block already has that property.",
  'propertiesView.moveTargetLabel': 'Property to move them to',
  'propertiesView.moveTargetPlaceholder': 'Pick a property',
  'propertiesView.moveMoves_one': '{{count}} value moves to {{into}}.',
  'propertiesView.moveMoves_other': '{{count}} values move to {{into}}.',
  'propertiesView.moveOccupied_one': '{{count}} stays: its block already has {{into}}.',
  'propertiesView.moveOccupied_other': '{{count}} stay: their blocks already have {{into}}.',
  'propertiesView.moveUnfitThere_one': "{{count}} stays: it doesn't fit {{into}} either.",
  'propertiesView.moveUnfitThere_other': "{{count}} stay: they don't fit {{into}} either.",
  'propertiesView.moveConfirm_one': 'Move {{count}}',
  'propertiesView.moveConfirm_other': 'Move {{count}}',
  'propertiesView.moveDone_one': 'Moved {{count}} value from {{key}} to {{into}}',
  'propertiesView.moveDone_other': 'Moved {{count}} values from {{key}} to {{into}}',
  'propertiesView.moveFailed': "Failed to move the values that don't fit",
  'propertiesView.movePreviewFailed': 'Could not count the values to move',

  // Translators: Settings › Properties: screen-reader label of the search box's clear button,
  // and the no-match empty state.
  'propertiesView.clearSearch': 'Clear search',
  'propertiesView.noFilterResults': 'No properties match your search',

  // Translators: Settings › Properties, screen-reader label of the ⓘ beside the built-in task-state
  // property, and the explanation it opens. Keep TODO, DOING, DONE and CANCELLED as they are: they
  // are the task states shown. {{keys}} is a key combination.
  'propertiesView.taskCycleHelpLabel': 'Task cycle help',
  'propertiesView.taskCycleHelpContent':
    'A click on a task’s checkbox marks it DONE, and opens a DONE or CANCELLED one again. Right-click the checkbox, or hold it on touch, to pick any state. {{keys}} steps through a fixed order: TODO → DOING → DONE → CANCELLED → none. CANCELLED closes a task without completing it.',

  // Translators: Page picker of a property that links to a page: empty state (title + hint) and a
  // button creating a page with the searched name ({{name}}).
  'properties.refPickerEmptyTitle': 'No pages found',
  'properties.refPickerEmptyDescription': 'Try a different search term.',
  'properties.createNewPageAction': 'Create new page "{{name}}"',
  'properties.refPagesTagged': 'Tagged {{tag}}',
  'properties.refOtherPages': 'Other pages',
  'properties.createTaggedPageAction': 'Create new page "{{name}}" tagged #{{tag}}',
  'properties.createdPageUntagged': 'The page is made, but the tag could not be added',

  // Translators: BlockPropertyDrawer while loading: screen-reader label of the loading placeholder
  // and the tooltip of the disabled add-property button.
  'properties.loadingPropertiesTitle': 'Loading properties\u2026',
  'properties.loadingPropertiesDisabled': 'Properties loading\u2026',

  // Translators: Options editor of a select property (popover): badge counting its options.
  'properties.optionsCount_one': '{{count}} option',
  'properties.optionsCount_other': '{{count}} options',

  // Translators: Add-property popover: hint after the button that creates a new property, naming
  // its default type. Keep the parentheses.
  'properties.createNewTypeHint': '(text)',

  // Translators: Options editor rows: screen-reader labels and tooltips of each option's move,
  // rename, save and cancel buttons ({{option}} = option name); optionTaken = error for a name
  // already in the list.
  'properties.moveOptionUp': 'Move option {{option}} up',
  'properties.moveOptionDown': 'Move option {{option}} down',
  'properties.renameOption': 'Rename option {{option}}',
  'properties.renameOptionInput': 'New name for {{option}}',
  'properties.saveOptionName': 'Save option name',
  'properties.cancelOptionRename': 'Cancel rename',
  'properties.optionTaken': 'Already an option',

  // Translators: Page picker of a property that links to a page: screen-reader label of the spinner
  // while the picked page is saved.
  'properties.savingRefValue': 'Saving\u2026',

  // Translators: Property create forms (Settings › Properties, add-property popover, Change type):
  // placeholder of the options box of a select, and the "several values" checkbox.
  // severalValuesType = type badge, {{type}} = a type's name (`pageProperty.selectType`).
  'properties.newSelectOptions': 'Options, comma-separated',
  'properties.holdsSeveralValues': 'Holds several values',
  'properties.severalValuesType': '{{type}} · several values',

  // Translators: Linked references › Add filter › Source page: the list of the pages the references
  // come from. Its title when it opens as a phone sheet, its search box (placeholder, screen-reader
  // label) and the text when no page matches.
  'sourceFilter.filterLabel': 'Filter by source page',
  'sourceFilter.searchPlaceholder': 'Search pages...',
  'sourceFilter.searchLabel': 'Search source pages',
  'sourceFilter.noPagesFound': 'No pages found',

  // Translators: Property chip on a block ("key: value"): toast when renaming its key fails,
  // screen-reader label of the key button (renames the key), and the chip's screen-reader label.
  'property.rename': 'Rename property',
  'property.lineHasProperty': 'This line already has {{key}}.',
  'property.renameFailed': 'Failed to rename property',
  'property.editKeyLabel': 'Edit property {{key}}',
  'property.selectValue': '{{key}}: {{value}}',

  // Translators: BlockPropertyDrawer: screen-reader announcements after a change.
  'property.saved': 'Property saved',
  'property.deleted': '“{{name}}” deleted',
  'property.dateCleared': 'Date cleared',
  'property.dateUpdated': 'Date updated',

  // Translators: Date fields of properties: placeholder listing input examples, and status lines
  // under the field. The date reader understands English only: keep the examples as they are.
  'property.dateParseError': 'Could not parse date',
  'property.datetimeDateLabel': '{{label}}, date',
  'property.datetimeTimeLabel': '{{label}}, time',

  // Translators: Help popover beside the "repeat" property field (recurring tasks): screen-reader
  // label of its ⓘ button (it also names the popover), its title, and the two rule prefixes it
  // explains ("++", ".+").
  'property.repeatHelpLabel': 'Repeat syntax help',
  'property.repeatHelpTitle': 'Repeat syntax',
  'property.repeatHelpCatchup': 'Reschedule from the original date plus the interval (catch-up).',
  'property.repeatHelpFromCompletion': 'Reschedule from the moment of completion.',
  // No space inside the interval: the recurrence parser splits `++ 1d` to the
  // interval `" 1d"`, whose count fails to parse, and `set_property` enforces
  // the grammar, so the copy must be a rule that works.
  // Translators: Keep `++1d` and `.+1w` exactly: they are the syntax to type.
  'property.repeatHelpExample':
    'Example: `++1d` repeats daily catching up; `.+1w` waits a week from when you marked it done.',

  // Translators: Linked references filters: words combined into each filter pill, e.g. "due is
  // set" or 'tag prefix "proj"'. Lowercase, mid-phrase; "filter" = generic pill text.
  'filter.operatorContains': 'contains',
  'filter.operatorStartsWith': 'starts with',
  'filter.isSet': 'is set',
  'filter.isEmpty': 'is empty',
  'filter.tagPrefix': 'tag prefix',
  'filter.default': 'filter',

  // Translators: More filter-pill words, e.g. "state = TODO", "created after 2025-01-01",
  // "has tag work". Lowercase.
  // Dimension nouns + chip aria-labels routed through i18n so applied
  // filter pills no longer render mixed-language under a non-English locale.
  'filter.summary.type': 'type',
  'filter.summary.status': 'state',
  'filter.summary.priority': 'priority',
  'filter.summary.hasTag': 'has tag',
  'filter.summary.created': 'created',
  'filter.summary.after': 'after',
  'filter.summary.before': 'before',

  // Translators: Filter pills of a source page, "is" or "is not" as picked in Add filter;
  // {{page}} = the page's title. Lowercase, like the pills above.
  'filter.summary.sourcePageIs': 'source page is {{page}}',
  'filter.summary.sourcePageIsNot': 'source page is not {{page}}',

  // Translators: Filter pill screen-reader labels; {{summary}} = the pill text.
  'filter.remove': 'Remove filter {{summary}}',
  'filter.group': 'Filter: {{summary}}',
  // Translators: The button after a row of filter chips, or of a query's conditions; it removes
  // all of them.
  'filter.clearAll': 'Clear all',

  // Translators: Linked references and search results: screen-reader label and tooltip of a page
  // group's chevron button.
  'group.collapseGroup': 'Collapse group',
  'group.expandGroup': 'Expand group',

  // Translators: Selection toolbar of Trash, History and Pages: hint about range selection.
  'list.rangeSelectHint': 'Tip: Shift+click to select a range',

  // Translators: Query block: screen-reader name of its results list.
  'query.resultsListLabel': 'Query results',

  // Translators: Query block table: screen-reader label of a column header that sorts by that
  // column. {{column}} = column name.
  'queryResult.sortBy': 'Sort by {{column}}',
  // The same header when several columns sort the table. {{place}} = which of them orders the
  // rows first, second and so on, {{total}} = how many there are.
  'queryResult.sortByNth': 'Sort by {{column}}, {{place}} of {{total}}',

  // Translators: Table heading menu: {{column}} = the column's name. "menu" is the screen-reader
  // label of its button; "sortAlso" adds this column under the ones that sort already; "moved" is
  // read out after a move ({{place}} = its new position from the left, {{total}} = how many).
  'queryResult.heading.menu': 'Options for {{column}}',
  'queryResult.heading.sortAscending': 'Sort ascending',
  'queryResult.heading.sortDescending': 'Sort descending',
  'queryResult.heading.sortAlso': 'Also sort by this',
  'queryResult.heading.sortRemove': 'Remove from the sort',
  'queryResult.heading.filter': 'Filter…',
  'queryResult.heading.moveLeft': 'Move left',
  'queryResult.heading.moveRight': 'Move right',
  'queryResult.heading.hide': 'Hide',
  'queryResult.heading.moved': '{{column}} is column {{place}} of {{total}}',

  // Translators: Filter of one column of a table. In the form, "op.*" are the choices of what to
  // ask, then a value; a chip above the table reads column, op, value: "Rating is between 3 and
  // 5", "Finished is in this week", "Shelf is any of read, reading". "op.within" is followed by one
  // of "date.*" only.
  'queryResult.filter.title': 'Filter by {{column}}',
  'queryResult.filter.applied': 'Filters of this table',
  'queryResult.filter.opLabel': 'What to ask',
  'queryResult.filter.value': 'Value',
  'queryResult.filter.from': 'From',
  'queryResult.filter.to': 'To',
  'queryResult.filter.range': '{{from}} and {{to}}',
  'queryResult.filter.op.contains': 'contains',
  'queryResult.filter.op.is': 'is',
  'queryResult.filter.op.isNot': 'is not',
  'queryResult.filter.op.starts': 'starts with',
  'queryResult.filter.op.between': 'is between',
  'queryResult.filter.op.on': 'is on',
  'queryResult.filter.op.before': 'is before',
  'queryResult.filter.op.after': 'is after',
  'queryResult.filter.op.within': 'is in',
  'queryResult.filter.op.any': 'is any of',
  'queryResult.filter.op.none': 'is none of',
  'queryResult.filter.op.checked': 'is checked',
  'queryResult.filter.op.unchecked': 'is not checked',
  'queryResult.filter.op.set': 'has a value',
  'queryResult.filter.op.empty': 'is empty',
  'queryResult.filter.date.today': 'today',
  'queryResult.filter.date.yesterday': 'yesterday',
  'queryResult.filter.date.thisWeek': 'this week',
  'queryResult.filter.date.nextWeek': 'next week',
  'queryResult.filter.date.thisMonth': 'this month',
  'queryResult.filter.date.overdue': 'the past, before today',
  'queryResult.filter.date.older': 'the time before the last 30 days',

  // Translators: Query block table cells (task state, properties): screen-reader label of an
  // editable cell ({{column}} = column name, {{value}} = its value), and the toast after an edit.
  'queryResult.cell.edit': 'Edit {{column}}: {{value}}',
  'queryResult.cell.set': 'Set {{column}}',
  'queryResult.cell.updated': '{{column}} updated',

  // Translators: Query block table: column picker button (screen-reader label), move up / down
  // buttons per column, and a button going back to columns taken from the results.
  'queryResult.columns.trigger': 'Choose columns',
  'queryResult.columns.moveUp': 'Move {{column}} up',
  'queryResult.columns.moveDown': 'Move {{column}} down',
  'queryResult.columns.automatic': 'Columns from the results',

  // Translators: Agenda, add-filter menu: tooltip describing each filter type. Keep TODO, DOING,
  // DONE, CANCELLED and "#tag" as they are.
  'filter.dimension.status.description': 'Task workflow state — TODO, DOING, DONE, CANCELLED',
  'filter.dimension.priority.description': 'P1 (highest) to P3',
  'filter.dimension.dueDate.description': 'Hard due date — overdue if past',
  'filter.dimension.scheduledDate.description': 'Soft scheduled start — not overdue if past',
  'filter.dimension.completedDate.description': 'When the task was marked done',
  'filter.dimension.createdDate.description': 'When the block was first created',
  'filter.dimension.tag.description': 'Match blocks carrying a specific #tag',
  'filter.dimension.property.description': 'Match a custom property key/value pair',

  // Translators: A tag's suggested properties. `property.suggestedFrom` heads the
  // empty property rows a block is offered because its tag (`{{tag}}`, a tag name) lists them. The
  // `tagProperties.*` strings are the "Fields and bulk edit" section on a tag's page, which opens to
  // "Properties for tagged blocks" ("fields" are these properties): the keys listed as removable chips, toasts for adding or removing one, and "Set on tagged
  // blocks": pick a key (`{{key}}`, a property name) and a value, two checkboxes, a confirmation
  // counting the blocks that get the value (`{{added}}`) and the values it replaces
  // (`{{changed}}`), and the toast after the write (`{{n}}` blocks written). `tagProperties.default*`:
  // the value beside each key that a block is given when it gets the tag ("Day tagged" is that day).
  // `tagProperties.pages*`: the tag whose pages a key whose value is a page is chosen from.
  'property.suggestedFrom': 'From #{{tag}}',
  'tagProperties.section': 'Fields and bulk edit',
  'tagProperties.title': 'Properties for tagged blocks',
  'tagProperties.description':
    'Blocks tagged with this tag are offered these properties as empty rows. A default is written on a block when it gets the tag and has no value; blocks already tagged stay as they are.',
  'tagProperties.removeKey': 'Remove {{key}}',
  'tagProperties.default': 'Default',
  'tagProperties.defaultLabel': 'Default for {{key}}',
  'tagProperties.defaultToday': 'Day tagged',
  'tagProperties.noDefault': 'No default: a list takes none',
  'tagProperties.pages': 'Pages',
  'tagProperties.pagesLabel': 'Pages {{key}} takes',
  'tagProperties.anyPage': 'Any page',
  'tagProperties.pagesOfTag': '{{key}} now offers pages tagged #{{tag}} first',
  'tagProperties.pagesOfAny': '{{key}} now offers every page alike',
  'tagProperties.removeDefault': 'Remove the default for {{key}}',
  'tagProperties.defaultSaved': 'Blocks that get this tag now get the default for {{key}}',
  'tagProperties.defaultRemoved': 'Blocks that get this tag no longer get a default for {{key}}',
  'tagProperties.keyAdded': 'Blocks tagged with this tag are now offered {{key}}',
  'tagProperties.keyRemoved': 'Blocks tagged with this tag are no longer offered {{key}}',
  'tagProperties.loadFailed': 'Failed to load the properties for tagged blocks',
  'tagProperties.saveFailed': 'Failed to save the properties for tagged blocks',
  'tagProperties.setTitle': 'Set on tagged blocks',
  'tagProperties.keyLabel': 'Property to set',
  'tagProperties.includeNested': 'Also blocks tagged with nested tags',
  'tagProperties.overwrite': 'Overwrite existing values',
  'tagProperties.setButton': 'Set on tagged blocks…',
  'tagProperties.valueNeeded': 'Enter a value to set first',
  'tagProperties.nothingToSet': 'No tagged block needs {{key}} set',
  'tagProperties.confirmTitle': 'Set {{key}} on tagged blocks?',
  'tagProperties.confirmDescription': 'Blocks that will get it: {{added}}.',
  'tagProperties.confirmWithOverwrite':
    'Blocks that will get it: {{added}}. Values that will change: {{changed}}.',
  'tagProperties.confirmButton': 'Set',
  'tagProperties.setDone': '{{key}} set on tagged blocks: {{n}}',
  'tagProperties.countsChanged': 'The tagged blocks changed meanwhile; check the new counts',
  'tagProperties.setFailed': 'Failed to set the property on tagged blocks',
}
