/**
 * i18n namespace: search
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const search: Record<string, string> = {
  // Translators: in-page find toolbar (Ctrl+F, searches the open page only): screen-reader name of
  // the toolbar, placeholder and screen-reader label of its search field.
  'findInPage.toolbarLabel': 'Find in page',
  'findInPage.inputPlaceholder': 'Find in page\u2026',
  'findInPage.inputLabel': 'Find in page',

  // Translators: in-page find toolbar icon buttons (tooltip and screen-reader label).
  'findInPage.previousMatch': 'Previous match',
  'findInPage.nextMatch': 'Next match',
  'findInPage.close': 'Close',

  // Translators: in-page find match counter, must stay short; {{current}} = number of the current
  // match, {{total}} = number of matches.
  'findInPage.counter': '{{current}} of {{total}}',
  'findInPage.counterEmpty': '0 of 0',

  // Translators: error under the find field when the regular-expression pattern cannot be used;
  // {{message}} = the browser's error text (English).
  'findInPage.regexTooLong': 'Pattern is too long (max 1 KB).',
  'findInPage.regexInvalid': 'Invalid regex: {{message}}',
  'findInPage.regexTooSlow': 'Pattern is too slow — try a simpler expression.',

  // Translators: note under the find toolbar: very long passages were not searched;
  // {{count}} = number of passages.
  'findInPage.skippedLongPassages_one': '{{count}} long passage skipped',
  'findInPage.skippedLongPassages_other': '{{count}} long passages skipped',

  // Translators: in-page find, Replace row: the toggle button, the replacement field (also in the
  // Search view), Replace / Replace all buttons, and a spinner's screen-reader label.
  'findInPage.toggleReplace': 'Replace',
  'findInPage.replaceInputLabel': 'Replace with',
  'findInPage.replacePlaceholder': 'Replace with\u2026',
  'findInPage.replaceOne': 'Replace',
  'findInPage.replaceAll': 'Replace all',
  'findInPage.replacing': 'Replacing',

  // Translators: status text of the Replace row (also in the Search view's replace bar);
  // {{count}} = number of matches. "… replaced" and "… left as it is" are joined with " · ".
  'findInPage.replaceUnavailable': 'Replace is not available in this view',
  'findInPage.unreplaceable_one':
    '{{count}} match is in a link, tag or block reference and will be left as it is',
  'findInPage.unreplaceable_other':
    '{{count}} matches are in a link, tag or block reference and will be left as they are',
  'findInPage.replaced_one': '{{count}} replaced',
  'findInPage.replaced_other': '{{count}} replaced',
  'findInPage.replaceSkipped_one': '{{count}} in a link, tag or reference left as it is',
  'findInPage.replaceSkipped_other': '{{count}} in links, tags or references left as they are',
  'findInPage.replaceFailed_one': 'A save failed: stopped after {{count}} replaced',
  'findInPage.replaceFailed_other': 'A save failed: stopped after {{count}} replaced',

  // Translators: desktop header button that opens the command palette (Ctrl+K): its short visible
  // label and screen-reader label.
  // Desktop header button that opens the Ctrl+K palette; the shortcut shows in its tooltip.
  'headerSearch.label': 'Go to…',

  // Translators: phone search sheet (a panel sliding up from the bottom) with two tabs: the open
  // page or all pages. Screen-reader label of the header icon that opens it, hidden title and
  // description, the tab names, and the message (with button) shown when no page is open.
  // Mobile unified search sheet. The single touch entry point
  // collapses Ctrl+F (in-page find) + Cmd+K (palette) + Ctrl+Shift+F
  // (find-in-files) into one sheet with two segments. The in-page
  // Segment embeds the toolbar; the all-pages segment embeds
  // The palette with its existing escalation footer routing
  // to the find-in-files view.
  'searchSheet.openButton': 'Search',
  'searchSheet.title': 'Search',
  'searchSheet.dialogDescription':
    'Search within the current page or across all pages. Use the segment toggle to switch scope.',
  'searchSheet.segmentInPage': 'This page',
  'searchSheet.segmentAllPages': 'All pages',
  'searchSheet.emptyInPage': 'No page open yet — try All pages instead.',
  'searchSheet.emptyInPageSwitchCta': 'Switch to All pages',

  // Translators: phone search sheet, "All pages" tab: two-line button that opens the full Search
  // view (title on line 1, hint on line 2), and its screen-reader label.
  // The mobile escalation is a prominent, two-line
  // CTA (title + hint) rather than a muted footer row, so touch users
  // discover that filters / regex / history live in the full search
  // view. `escalateLabel` is the descriptive aria-label for the button;
  // `escalateCtaTitle` / `escalateCtaHint` are the visible two lines.
  'searchSheet.escalateCtaHint': 'Open full search',
  'searchSheet.escalateCtaTitle': 'Filters & regex',
  'searchSheet.escalateLabel': 'Open full search for filters, regex, and history',

  // Translators: phone search sheet: long-pressing a tab makes it the default. Screen-reader hint,
  // toasts ({{scope}} = "This page" or "All pages"), and the pin icon's screen-reader label.
  // Long-press a scope to pin it as the default; aria hint + toasts.
  'searchSheet.scopePinHint': 'Long-press a scope to pin it as your default',
  'searchSheet.scopePinnedBadge': 'Pinned default',

  // Translators: phone search sheet, list of recent search terms: heading, a Clear button that
  // empties the list (verb), and each row's screen-reader label ({{term}} = the search text).
  // Recent searches empty-state list.
  'searchSheet.recentSearchesTitle': 'Recent searches',
  'searchSheet.recentSearchesClear': 'Clear',
  'searchSheet.recentSearchRunLabel': 'Search again for “{{term}}”',

  // Translators: Search result: the page the block is on; {{title}} = page title.
  'search.parentPage': 'in: {{title}}',

  // Translators: Search result: stands for a block that is a query, in place of its code.
  'search.queryBlock': 'Query',

  // Translators: Error toasts: a search request failed (Command palette, suggestions); opening a
  // Search result failed to load its page; the clicked result is not on any page.
  'search.failed': 'Failed to search',
  'search.loadResultsFailed': 'Failed to load search results',
  'search.noParentPage': 'This block has no parent page',

  // Translators: Search view input: placeholder (normal and regex mode), aria-label, and the
  // screen-reader description in regex mode. tag: and path: are filter syntax and must stay as
  // written.
  'search.searchPlaceholder': 'Search blocks...',
  'search.searchPlaceholderRegex': 'Search with a regular expression...',
  'search.searchLabel': 'Search blocks',
  'search.regexModeHint':
    'Free-text is matched as a regular expression. Filters like tag: and path: still apply.',

  // Translators: Search view: heading above the recently opened pages, shown while the input is
  // empty.
  'search.recentTitle': 'Recent',

  // Translators: Search view: empty state headline when nothing matches a search by filters alone
  // (words get palette.noResults).
  'search.noResultsHeadline': 'No results',

  // Regex mode scans only a bounded window of the newest blocks,
  // so an empty regex result set does NOT mean the pattern is absent from the
  // vault. Deliberately quotes no row count: the bound is a backend constant
  // (`REGEX_PRE_FILTER_CAP`) and a number duplicated here would drift.
  // Translators: Search view in regex mode: empty-state description, and an info box shown while
  // regex mode is on. tag: and path: are filter syntax and must stay as written.
  'search.noResultsRegexScope':
    'No matches in the scanned range. Regex search only scans your most recent blocks, so older matches are not looked at — add a tag: or path: filter to narrow the scan.',
  'search.regexScopeNotice':
    'Regex search scans only your most recent blocks. Matches in older blocks are not included — add a tag: or path: filter to narrow the scan.',

  // Translators: Search view: button in the empty state that removes all filter chips.
  'search.clearFilters': 'Clear filters',

  // Translators: Search view: loading text and the "Load more" button under the results.
  'search.loadingMessage': 'Loading...',
  'search.loadMoreButton': 'Load more',

  // Translators: Search view live announcements (screen reader only) after a search; {{count}} =
  // number of results.
  'search.resultsCount_one': '{{count}} result found',
  'search.resultsCount_other': '{{count}} results found',
  'search.statusNoResults': 'No results',
  'search.statusCleared': 'Search cleared',

  // Translators: Search view filter chip row: its screen-reader name.
  'search.filtersActive': 'Filters active',

  // Inline filter syntax + helper popover.
  // Translators: Search view: "Add filter" button beside the input and its popover. The categories
  // are menu items, each shown beside example syntax (tag:#name, path:2026-01-*, …), and headings
  // of their forms. In the tip, `tag:` and `path:` are syntax: keep them and the backticks.
  'search.filterCategory.tag': 'Tag',
  'search.filterCategory.pathInclude': 'Page path (include)',
  'search.filterCategory.pathExclude': 'Page path (exclude)',
  // Structural filter builder categories.
  'search.filterCategory.state': 'State',
  'search.filterCategory.priority': 'Priority',
  'search.filterCategory.due': 'Due date',
  'search.filterCategory.scheduled': 'Scheduled date',
  'search.filterCategory.lastEdited': 'Last edited',
  'search.filterCategory.prop': 'Property',
  'search.filterCategoryTip': 'Type `tag:` or `path:` directly to skip this menu',

  // Translators: Search view: aria-label of a filter chip's remove button; {{token}} = the chip
  // text, e.g. "tag:#work".
  'search.removeFilter': 'Remove filter {{token}}',

  // Translators: Search view: screen-reader name of the suggestion list under the input.
  'search.autocompleteListLabel': 'Filter suggestions',

  // Translators: Search view, invalid filter chip. invalidGlob only passes {{message}} (an error
  // text) through: keep it as is.
  'search.invalidGlob': '{{message}}',
  'search.invalidFilter': 'Invalid filter token',
  // Accessible name for an invalid filter chip — carries the parser error so
  // screen-reader users get the reason, not just "invalid".
  // Translators: Screen-reader name of an invalid chip, and one line of the error text under the
  // chips (several are joined with "; "). {{label}} = chip text; {{error}} = the reason
  // (searchQuery.* keys).
  'search.invalidFilterWithError': 'Invalid filter: {{label}} — {{error}}',
  // One line per invalid chip in the shared row-level alert region.
  'search.invalidFilterError': '{{label}}: {{error}}',

  // Parser-level validation strings from `search-query/register.ts`.
  // `{{prefix}}`/`{{noun}}` carry search-DSL glossary tokens (`tag:`,
  // `state:`, `prop`, …) verbatim — these tokens are NEVER
  // translated (queries are persisted verbatim and sync across devices), so
  // only the surrounding sentence is localized.
  // Translators: Search query errors for an invalid filter chip, inserted as {{error}} after the
  // chip text and a colon, so they start lowercase. tag:, under:, #tag, OR, NOT, not-, key=value
  // and YYYY-MM-DD are literal query syntax: keep them as written. {{prefix}} = a filter prefix
  // such as "path:" or "prop" (literal); {{value}} = what the user typed (unknownState after
  // state:, unknownPriority after priority:); {{op}} = an operator such as ">="; {{rest}} = the
  // text after it. content, page, tag and todo (unknownBlockType) are literal too; pageExpected's
  // {{prefix}} is the filter so far, such as "links-to:".
  'searchQuery.valueRequired': '{{prefix}} value required',
  'searchQuery.unknownState': "unknown state '{{value}}'",
  'searchQuery.unknownPriority': "unknown priority '{{value}}'",
  'searchQuery.dateExpectedAfterOperator': "expected YYYY-MM-DD after '{{op}}', got '{{rest}}'",
  'searchQuery.unknownDate': "unknown date '{{value}}'",
  'searchQuery.unknownEdited':
    "unknown value '{{value}}': use today, this-week, this-month, older, a number of days (7d) or a date (2026-01-31, >=2026-01-01)",
  'searchQuery.propKeyValueRequired': '{{prefix}}: key=value required',
  'searchQuery.propExpectedKeyEqualsValue': "{{prefix}}: expected 'key=value'",
  'searchQuery.propKeyEmpty': '{{prefix}}: key cannot be empty',
  'searchQuery.propKeyParens': 'no property is named {{key}}',
  'searchQuery.tagBesideUnder':
    'tag: and #tag cannot be combined with under:; use under: for every tag',
  'searchQuery.unbalancedParen': 'this parenthesis has no partner',
  'searchQuery.orMissingSide': 'OR needs a filter on each side',
  'searchQuery.textBesideFilterOr':
    'free text cannot be part of an OR of filters or a group of them; put the filters, or all the words, in parentheses of their own',
  'searchQuery.wordGroupNotAlone': 'words in parentheses must be every word of the query',
  'searchQuery.notBeforeWords': 'NOT cannot negate words in parentheses',
  'searchQuery.relatedNeedsQuery':
    "write a filter in parentheses after '{{word}}:', as in {{word}}:(tag:#client)",
  'searchQuery.wordsInRelated': "'{{words}}' is not a filter, and {{word}}:(…) takes filters only",
  'searchQuery.relatedNotInSearch': '{{word}}:(…) works in a query block, not in the search box',
  'searchQuery.thisPageNotInSearch': 'this-page works in a query block, not in the search box',
  'searchQuery.unknownBlockType': "unknown block type '{{value}}': use content, page, tag or todo",
  'searchQuery.pageExpected': "expected a page in [[double brackets]] after '{{prefix}}'",
  'searchQuery.orderedValueExpected':
    "'{{op}}' compares numbers and YYYY-MM-DD dates, not '{{value}}'",
  'searchQuery.rangeInvalid':
    "'{{value}}' is not a range: write two numbers or two dates, the first one first",
  'searchQuery.emptyGroup': 'empty parentheses',

  // Translators: Search view: hint line under the search field. tag:#name and path:2026-01-* are
  // syntax (keep); "Add filter" names the button. filterHelpKey follows it where there is a
  // keyboard; ? is the key that opens help.
  'search.filterSyntaxIntro': 'Filter with tag:#name or path:2026-01-*, or use Add filter.',
  'search.filterHelpKey': 'Press ? for help.',

  // Translators: Search › Add filter popover, tag and page pickers: search placeholders and empty
  // results. moreTags: under a tag list that shows only the first 50 of the tags that match.
  'search.searchTags': 'Search tags...',
  'search.searchPages': 'Search pages...',
  'search.noTagsFound': 'No tags found',
  'search.moreTags': 'There are more tags. Type more of the name to find them.',

  // Filter-helper popover navigation + path-entry strings.
  // Translators: Search › Add filter popover forms: "Back" returns to the category menu, "Add" adds
  // the filter; the tag list's screen-reader name; an example page-path pattern as placeholder
  // (keep it exactly as written: it matches the path: examples in the search help).

  // Structural filter builder form strings.
  // Translators: Search › Add filter forms (State, Priority, Due/Scheduled date, Property).
  // Include/Exclude toggle: keep or drop the matching blocks. Date forms choose a "Named range"
  // (today, this-week, …) or a "Comparison" (operator + date). Most *Label keys are screen-reader
  // labels.
  'search.filterHelper.matchMode': 'Match mode',
  'search.filterHelper.include': 'Include',
  'search.filterHelper.exclude': 'Exclude',
  'search.filterHelper.stateValueLabel': 'State value',
  'search.filterHelper.priorityValueLabel': 'Priority value',
  'search.filterHelper.dateShapeLabel': 'Date filter shape',
  'search.filterHelper.dateShapeBucket': 'Named range',
  'search.filterHelper.dateShapeOp': 'Comparison',
  'search.filterHelper.dateBucketLabel': 'Named date range',
  'search.filterHelper.dateOpLabel': 'Comparison operator',
  'search.filterHelper.dateValueLabel': 'Date',
  'search.filterHelper.daysValueLabel': 'Number of days',
  'search.filterHelper.daysInvalid': 'Enter a whole number of days, from 1',
  'search.filterHelper.propKeyLabel': 'Property key',
  // Translators: Example property key in an empty input; may be localized.
  'search.filterHelper.propValueLabel': 'Property value',
  'search.filterHelper.propValuePlaceholder': 'value',
  // Round-trip guards: the forms reject keys/values
  // they can't serialise back unambiguously. Values are quoted, so
  // spaces are fine in VALUES; a literal `"` still has no escape syntax.
  // Translators: Inline validation errors; = and quotes are literal characters. "Page path" = a
  // page-name pattern with * wildcards.
  'search.filterHelper.propValueInvalid': "Value can't contain quotes",
  // Same rule for the page path form (a path quotes like a property value).
  'search.filterHelper.pathValueInvalid': "A page path can't contain quotes",

  // Translators: Search › Add filter: page picker empty result.
  'search.noPagesFound': 'No pages found',

  // Translators: Search view: line on a result card when the query matched a page alias ({{alias}}
  // = the alias), and the card's screen-reader name.
  'search.aliasMatch': 'via alias: {{alias}}',
  // Accessible name for the alias-match card region.
  'search.aliasMatchRegion': 'Alias match',

  // Translators: Search view: indicators beside the input while the user types and while the search
  // runs; "Searching…" is also a live announcement.
  'search.typing': 'Typing\u2026',
  'search.searching': 'Searching\u2026',

  // Translators: Search view: submit button beside the input (verb).
  'search.searchButton': 'Search',

  // Translators: Search view: screen-reader name of the results area.
  'search.resultsRegionLabel': 'Search results',

  // Translators: Search view: summary line above the results; {{count}} = matching blocks;
  // {{pages}} = the search.pageCount text (e.g. "3 pages"). firstMatches stands there while more
  // can be loaded. The *InGroup* keys are the small count
  // beside each page group heading.
  'search.matchCount_one': '{{count}} match in {{pages}}',
  'search.matchCount_other': '{{count}} matches in {{pages}}',
  'search.firstMatches_one': 'First {{count}} match',
  'search.firstMatches_other': 'First {{count}} matches',
  'search.pageCount_one': '{{count}} page',
  'search.pageCount_other': '{{count}} pages',
  'search.matchCountInGroupSingular': '1 match',
  'search.matchCountInGroupPlural': '{{count}} matches',
  /**
   * Page-name-only hits surface as
   * "1 match (in name)" so users understand why a content-less group
   * appears. Used when a group has exactly one block that is a
   * page-type hit on the title rather than the content.
   */
  // Translators: Group count when the only match is the page's title, not its content.
  'search.matchCountInGroupNameOnly': '1 match (in name)',

  // Translators: Search view: tooltip and aria-label of the ? button beside the input; also the
  // title of the Search help dialog.
  'search.helpButtonLabel': 'Search help',

  // Search help dialog (structural strings; the dense
  // token reference inside each section is monospace code, not prose).
  // Translators: Search help dialog: description under the title, what each of the
  // three example searches at the top finds, then the section headings.
  'search.help.description': 'Finds text in your blocks and pages.',
  'search.help.examples.tagState': 'Open tasks tagged work.',
  'search.help.examples.phrase': 'These two words, side by side.',
  'search.help.examples.none': 'Lines that are not tasks.',
  'search.help.section.filterSyntax': 'Filter syntax',
  'search.help.section.toggles': 'Toggles',
  'search.help.section.regexSyntax': 'Regex syntax',
  'search.help.section.booleanOperators': 'AND, OR, NOT',
  'search.help.section.tips': 'Tips',

  // Toggle row (`Aa` / `Ab|` / `.*`) + search history.
  // The abbreviation is rendered as always-visible text
  // on each toggle, so it is dropped from the accessible name here to
  // avoid a doubled "Case-sensitive A a" screen-reader announcement.
  // Translators: Search view: full names of the three mode toggle buttons beside the input
  // (aria-label and hover tooltip; the buttons show Aa / Ab| / .*), and the toolbar's screen-reader
  // name.
  'search.toggle.caseSensitive': 'Case-sensitive',
  'search.toggle.wholeWord': 'Whole word',
  'search.toggle.regex': 'Regex',
  'search.toggle.toolbarLabel': 'Search modes',

  // Translators: Search view, replace across pages: tooltip and aria-label of the icon button that
  // shows the replace row.
  'search.replace.toggle': 'Replace across pages',

  // Translators: Inserted as {{blocks}} and {{pages}} in search.replace.run, confirmTitle and done.
  'search.replace.blocks_one': '{{count}} block',
  'search.replace.blocks_other': '{{count}} blocks',
  'search.replace.pages_one': '{{count}} page',
  'search.replace.pages_other': '{{count}} pages',

  // Translators: Replace row button, with counts (e.g. "Replace in 3 blocks across 2 pages") or
  // idle. Then the confirmation dialog: {{find}} = searched text, {{replacement}} = new text;
  // "ticked" = matches whose checkbox is checked.
  'search.replace.run': 'Replace in {{blocks}} across {{pages}}',
  'search.replace.runIdle': 'Replace',
  'search.replace.confirmTitle': 'Replace in {{blocks}} across {{pages}}?',
  'search.replace.confirmBody':
    'Every ticked match of \u201C{{find}}\u201D becomes \u201C{{replacement}}\u201D.',
  'search.replace.confirmDelete': 'Every ticked match of \u201C{{find}}\u201D is deleted.',
  'search.replace.confirm': 'Replace',

  // Translators: aria-label of the checkbox on a page group in replace mode; {{pageTitle}} = page
  // title.
  'search.replace.tickPage': 'Replace in {{pageTitle}}',

  // Translators: Status line under the replace field; several notes can be joined with " · ".
  // {{count}} = page titles or tag names that match but are never replaced.
  'search.replace.loading': 'Finding every match\u2026',
  'search.replace.none': 'Nothing to replace',
  'search.replace.noRegex': 'Replace across pages does not take a regex. Turn regex mode off.',
  'search.replace.noText': 'Type the text to replace across pages.',
  'search.replace.tooMany':
    'Too many blocks match to replace them at once. Narrow the search with a filter or a longer text.',
  'search.replace.namesSkipped_one':
    '{{count}} page title or tag name matches and will be left as it is',
  'search.replace.namesSkipped_other':
    '{{count}} page titles or tag names match and will be left as they are',

  // Translators: Toasts after a replace. done and changedSince can be joined with " · ", followed
  // by an Undo button; {{count}} = blocks edited since the search, left unchanged. failed and
  // undoFailed are error toasts.
  'search.replace.done': 'Replaced in {{blocks}} across {{pages}}',
  'search.replace.changedSince_one':
    '{{count}} block changed since the search and was left as it was',
  'search.replace.changedSince_other':
    '{{count}} blocks changed since the search and were left as they were',
  'search.replace.failed': 'Replace failed. Nothing was changed.',

  // Translators: Search history dropdown under the input: heading, empty state, buttons, and an
  // entry's screen-reader label and remove tooltip ({{query}} = a past search).
  'search.history.title': 'Recent searches',
  'search.history.empty': 'No recent searches',
  'search.history.clear': 'Clear history',
  'search.history.entryLabel': 'Run search: {{query}}',
  'search.history.disable': 'Disable search history',
  'search.history.enable': 'Enable search history',
  'search.history.disabledNotice': 'Search history is off',

  // Translators: Search view: screen-reader name of a valid filter chip; {{value}} = the chip text.
  'search.filterGroupLabel': 'Filter: {{value}}',

  // Translators: Search view, regex mode: only passes {{message}} (the error text) through; keep it
  // as is.
  'search.invalidRegex': '{{message}}',

  // Generic (non-regex) search failure: announced in the live
  // region and shown as a visible inline error state.
  // Translators: Search view errors: live announcement, then an inline error box with a title, body
  // and retry button.
  'search.statusError': 'Search failed',
  'search.errorTitle': 'Search failed',
  'search.errorBody': 'Something went wrong running your search. Try again.',
  'search.errorRetryButton': 'Try again',

  // Result cap notice (the 5000-item ceiling was hit silently).
  // Translators: Search view: notice above the results when the result limit was reached.
  'search.cappedNotice': 'Showing the first results — refine your search to narrow them down.',

  // Search help body
  //
  // Prose for the five SearchHelpDialog body sections (Filter syntax,
  // Toggles, Regex syntax, Boolean operators, Tips). Monospace code
  // identifiers (filter prefixes, regex syntax, examples) stay verbatim
  // inside `<mono>…</mono>` tags so they render as code regardless of
  // locale; only the surrounding prose is translatable. Tags map to the
  // inline elements supplied via `<Trans components={{…}}>`.
  // -- Filter syntax --
  // Translators: Search help dialog, Filter syntax section. Keep <mono>, <strong> and {{…}} markup.
  // Text in <mono> is query syntax and stays as written, except "Add filter" here, which should
  // match the button's translated label.
  'search.help.filter.intro':
    'Type filters in the search field or add them with the <mono>Add filter</mono> button. Results match your words and every filter.',

  // Translators: Column headings of the filter syntax table: the syntax typed in the query, and
  // what it does.
  'search.help.filter.col.token': 'You type',
  'search.help.filter.col.meaning': 'It finds',

  // Translators: Meaning column of the filter syntax table; each row's syntax (tag:#name,
  // path:GLOB, state:VALUE, …) is shown beside it. `name`, NAME, VALUE, KEY, none, TODO, OR and
  // the other words of the syntax are literal: keep them.
  'search.help.filter.cell.tagName':
    'Blocks with the tag `name` or one nested under it (`name/sub`). Written twice, both tags.',
  'search.help.filter.cell.bareTag': 'The same as tag:#name.',
  'search.help.filter.cell.underTag':
    'The same, and also blocks that get the tag from their page or a parent block.',
  'search.help.filter.cell.notTag':
    'Blocks that tag:#name does not find. Written twice, blocks with neither tag.',
  'search.help.filter.cell.path':
    'On pages whose name matches, such as Work/*. With commas between names, any of them.',
  'search.help.filter.cell.notPath': 'Not on those pages.',
  'search.help.filter.cell.state':
    'Tasks in a state: TODO, DOING, DONE, CANCELLED. none finds lines that are not tasks. Written twice, either state.',
  'search.help.filter.cell.priority':
    'A priority: 1, 2 or 3. none finds what has no priority. Written twice, either one.',
  'search.help.filter.cell.due':
    'Due then: today, this-week, overdue, …, a day (2026-01-01), from a day on (>=2026-01-01) or between two days (2026-01-01..2026-01-31).',
  'search.help.filter.cell.scheduled': 'The same, for the day a task is scheduled.',
  'search.help.filter.cell.edited':
    'Blocks last changed then: today, this-week, this-month (the last 24 hours, 7 and 30 days), older (before that), 7d, a day (2026-01-01) or from a day on (>=2026-01-01).',
  'search.help.filter.cell.created':
    'Blocks made then: a day (2026-01-01), from a day on (>=2026-01-01) or between two days (2026-01-01..2026-01-31).',
  'search.help.filter.cell.prop':
    'Blocks whose property KEY is VALUE. With nothing after the =, any value.',
  'search.help.filter.cell.propCompare':
    'The value compares so: <, <=, >, >=, ~= (contains) or ^= (starts with). prop:KEY=1..5 is from 1 to 5, prop:KEY=[[NAME]] a page and prop:KEY=true a ticked checkbox.',
  'search.help.filter.cell.notProp': 'Blocks that prop: does not find.',
  'search.help.filter.cell.blockType': 'page, tag or content (any other block).',
  'search.help.filter.cell.linksTo': 'Blocks with a link to the page NAME.',
  'search.help.filter.cell.linkedFrom': 'Blocks that something on the page NAME links to.',
  'search.help.filter.cell.phrase': 'These exact words, in this order.',
  'search.help.filter.cell.boolean': 'cats OR dogs, meeting NOT cancelled.',
  'search.help.filter.cell.booleanFilters':
    'Also between filters: tag:#a OR tag:#b, NOT due:overdue, NOT (state:DONE OR tag:#b).',

  // Translators: Filter syntax notes. Keep <mono>/<strong> tags; words inside <mono> are syntax. In
  // globs, {{brace}} = "{a,b}".
  'search.help.filter.datePredicates':
    '<strong>Dates</strong>: <mono>today</mono>, <mono>yesterday</mono>, <mono>overdue</mono>, <mono>this-week</mono>, <mono>this-month</mono>, <mono>next-week</mono>, <mono>older</mono>, <mono>none</mono>. Weeks start on the day set in Settings › Week starts on.',
  'search.help.filter.propertyFilters':
    "<strong>Properties</strong>: <mono>prop:KEY=</mono> finds every block that has the property. <strong>Capital letters count</strong> in a property's name.",
  'search.help.filter.globs':
    '<strong>Page names</strong>: capital letters do not count. <mono>path:Journal</mono> finds Journal anywhere in the name. With <mono>*</mono> (any letters), <mono>?</mono> (one letter) or <mono>[...]</mono> (one of these letters) the whole name has to match. <mono>{{brace}}</mono> means one or the other.',

  // Translators: Filter syntax examples: the query inside <mono> stays as written (Journal, Notes,
  // Archive are page names); translate the description after the dash. {{brace}} =
  // "{Journal,Notes}".
  'search.help.filter.examplesIntro': 'More examples:',
  'search.help.filter.example.todo':
    '<mono>TODO path:2026-01-* tag:#urgent</mono> — TODOs on journal pages from January 2026 tagged urgent.',
  'search.help.filter.example.meeting':
    '<mono>tag:#meeting not-path:Archive/**</mono> — meetings outside the archive.',
  'search.help.filter.example.brace':
    '<mono>path:{{brace}}/*</mono> — match pages in either Journal or Notes.',

  // -- Toggles --
  // Translators: Search help dialog, Toggles section: intro, table column headings, mode names (as
  // on the toggle buttons) and notes. tag: and path: are
  // syntax.
  'search.help.toggles.intro':
    'Three buttons beside the search field change how it matches. Your choice is remembered on this device.',
  'search.help.toggles.col.icon': 'Icon',
  'search.help.toggles.col.mode': 'Mode',
  'search.help.toggles.col.notes': 'Notes',
  'search.help.toggles.mode.caseSensitive': 'Case-sensitive',
  'search.help.toggles.mode.wholeWord': 'Whole word',
  'search.help.toggles.mode.regex': 'Regex',
  'search.help.toggles.notes.caseSensitive': 'A and a count as different.',
  'search.help.toggles.notes.wholeWord': 'Only the word on its own: caf does not find café.',
  'search.help.toggles.notes.regex':
    'Search by pattern: slower. Filters such as tag: and path: still apply.',

  // -- Regex syntax --
  // Translators: Search help dialog, Regex syntax section. Keep <mono>, <strong>, <lnk> tags; each
  // self-closing <m0/>, <m1/>… is replaced by a code token and must appear exactly once. Text in
  // <mono> (regex, Ctrl+F, patterns) stays as written.
  'search.help.regex.intro': 'Patterns are written as in the programming language Rust.',
  // The `(?<=…)`, `(?<!…)`, `\k<name>` and `(?u:\b)` code tokens contain
  // angle brackets / backslashes that the `<Trans>` HTML parser would
  // mangle if written as inline text. They are supplied verbatim via
  // self-closing placeholder tags (`<m0/>`, `<m1/>`, …) whose React
  // children carry the literal token; only the surrounding prose is here.
  'search.help.regex.noLookaround':
    '<strong>No lookaround</strong>: <m0/>, <m1/>, <m2/>, <m3/> are not supported.',
  'search.help.regex.noBackrefs':
    '<strong>No backreferences</strong>: <m0/>, <m1/> are not supported.',
  'search.help.regex.asciiBoundaries':
    '<strong>ASCII boundaries by default</strong>: <m0/> only asserts between ASCII word chars. Use <m1/> for Unicode word boundaries.',
  'search.help.regex.inlineFlags':
    'Inline flags <mono>(?i)</mono> / <mono>(?m)</mono> / <mono>(?s)</mono> / <mono>(?x)</mono> are supported.',
  'search.help.regex.bypassesFts':
    'A pattern is <strong>slower</strong> and looks only through the newest blocks that fit the filters beside it, so a filter helps. So does saying where the match stands: <mono>^foo</mono> (at the start), <mono>bar$</mono> (at the end), <mono>\\bword\\b</mono> (a word on its own).',
  // `lnk` (not `link`) is intentional: `<link>` is a void HTML element,
  // so the Trans HTML parser would self-close it and drop the inner text. <keys/> is drawn as a key
  // chip.
  'search.help.regex.seeAlso':
    'All of it: <lnk>Rust regex syntax</lnk>. Finding in a page (<keys/>) reads patterns as JavaScript does, so some work in only one of the two.',
  // Translators: Screen-reader label of the <lnk> link in seeAlso.
  'search.help.regex.seeAlsoLinkLabel': 'Rust regex syntax documentation',

  // -- Boolean operators --
  // Translators: Search help dialog, Boolean operators section. AND, OR, NOT are literal operators:
  // keep them in uppercase English. Sample queries in <mono> may translate their words but keep the
  // operators and quotes.
  'search.help.boolean.intro': 'Put these between words, in capital letters or not:',
  'search.help.boolean.and':
    '<mono>AND</mono> finds both words. It is the same as writing nothing between them.',
  'search.help.boolean.or': '<mono>OR</mono> finds either word: <mono>cats OR dogs</mono>.',
  'search.help.boolean.not':
    '<mono>NOT</mono> leaves out the second word: <mono>meeting NOT cancelled</mono>.',
  'search.help.boolean.phrases':
    'Quotes also find words of one or two letters: <mono>"plan B"</mono>.',
  'search.help.boolean.regexNote':
    'They do not work while Regex is on: everything is the pattern then.',

  // -- Tips --
  // Translators: Search help dialog, Tips section, about the search history dropdown. Keep <kbd>
  // and <strong> tags; ↑ / ↓ are arrow keys.
  'search.help.tips.recall':
    '<strong>Recall recent queries with</strong> <kbd>↑</kbd> / <kbd>↓</kbd> when the input is empty; <kbd>Delete</kbd> removes the recalled query from the history.',
  'search.help.tips.dedupe': 'Searching for the same thing again moves it to the front.',
  'search.help.tips.perSpace': 'Each space remembers its own searches.',
  'search.help.tips.dropdown':
    'The list shows your last 20 searches. Going past the newest one empties the field.',
  'search.help.tips.clear': 'The button below the list clears the searches of this space only.',
}
