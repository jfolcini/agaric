/**
 * i18n namespace: journal
 *
 * Flat dotted keys merged into the `en.translation` resource
 * by `src/lib/i18n/index.ts`. Do not import this file directly
 * from app code; use `t('namespace.key')` via the index.
 */

export const journal: Record<string, string> = {
  // Translators: Journal (JournalPage) header: "Today" is the button that jumps to today's date,
  // also shown as "(Today)" after today's date heading.
  'journal.today': 'Today',

  // Translators: Journal day's "Page actions" menu: opens the day page's properties in a dialog.
  'journal.dayProperties': 'Properties…',
  // Translators: the ⋮ menu of a day in the week and stream lists, and the tasks listed under a day.
  'journal.dayActions': 'Actions for {{date}}',
  'journal.dayBookmark': 'Bookmark',
  'journal.dayRemoveBookmark': 'Remove bookmark',
  'journal.dayMoveToTrash': 'Move to Trash',
  'journal.dayTasks': 'Tasks for {{date}}',
  'journal.fromOtherPages': 'From other pages',
  // Translators: on the card under the pointer while several tasks are dragged to a day.
  'journal.tasksLifted_one': '{{count}} task',
  'journal.tasksLifted_other': '{{count}} tasks',

  // Translators: Journal header: the view-mode tabs (on narrow screens, items of a mode menu and the
  // word on its button). Must be short, the tabs sit side by side. Day / Week / Month show one day,
  // week or month; Stream is a continuous scroll of past days; Agenda is the task list, and also
  // names it as a Sidebar item and as its title.
  'journal.dayTab': 'Day',
  'journal.weekTab': 'Week',
  'journal.monthTab': 'Month',
  'journal.streamTab': 'Stream',
  'journal.agendaTab': 'Agenda',

  // Translators: Screen-reader names (aria-label) of the same Journal view-mode tabs, never seen;
  // "Continuous stream view" also names the Stream view itself.
  'journal.dailyView': 'Daily view',
  'journal.weeklyView': 'Weekly view',
  'journal.monthlyView': 'Monthly view',
  'journal.streamView': 'Continuous stream view',
  'journal.agendaView': 'Agenda view',

  // Translators: Journal Stream view: end-of-list message under the oldest day, when no earlier
  // journal day exists.
  'journal.streamReachedStart': "You've reached the earliest journal date.",

  // Translators: Empty state of a journal day that has no note yet: message, button, and hint under
  // it. {{date}} = a localized date like "Mon, Jun 17, 2026". In the hint, "/" is the key the user
  // types; journal templates are pages copied into each new day, chosen per space (a separate
  // collection of pages).
  'journal.noBlocks': 'Nothing written on {{date}}.',
  'journal.addFirstBlock': 'Add your first block',
  'journal.templatePreviewHint': 'Click to start writing. The day is saved once you do.',
  'journal.emptyHint': 'Type / for commands · journal templates configurable per space',

  // Translators: Screen-reader name (aria-label) of one day's section in the Journal. {{date}} = a
  // localized date like "Mon, Jun 17, 2026".
  'journal.dayAriaLabel': 'Journal for {{date}}',

  // Translators: Week and Stream journal views: very short lowercase badge word after a number on a
  // day heading, e.g. "3 refs" = 3 references (links to that day from other pages). "due" = tasks
  // due that day.
  'journal.dueBadge': 'due',
  'journal.refsBadge': 'refs',

  // Translators: Error toast (brief pop-up message) when adding a block to a journal day fails.
  'journal.addBlockFailed': 'Failed to add block',

  // Translators: Settings › General › Journal template: the button that creates a journal template
  // page. journal.templatePageTitle is the title given to the page it creates, so it becomes a real
  // page title.
  'journal.newTemplate': 'New journal template',
  'journal.templatePageTitle': 'Journal template',

  // Translators: Toast (pop-up message) after a new journal day or meeting page was made from a
  // template without a property value that its property no longer accepts, for example text where the property
  // now holds a link. {{key}} = the property's name, {{value}} = the value; {{count}} = how many.
  'journal.templateValuesLeftOut_one':
    'Left out “{{value}}” from the template: the property no longer takes that value.',
  'journal.templateValuesLeftOut_other':
    'Left out {{count}} values from the template: their properties no longer take them.',

  // Translators: Journal header navigation: tooltips and aria-labels of the previous / next arrows
  // (which one depends on the current mode), the Today button's tooltip and aria-label, and the
  // date button that opens the calendar picker (read after the date, e.g.
  // "Mon, Jun 17, 2026 · Open calendar picker").
  'journal.prevDay': 'Previous day',
  'journal.prevWeek': 'Previous week',
  'journal.prevMonth': 'Previous month',
  'journal.nextDay': 'Next day',
  'journal.nextWeek': 'Next week',
  'journal.nextMonth': 'Next month',
  'journal.goToToday': 'Go to today',
  'journal.openCalendar': 'Open calendar picker',

  // Translators: Journal Month view: screen-reader name (aria-label) of the month grid. The two
  // "Failed to load" strings are error toasts when the calendar's per-day counts or its dates could
  // not be loaded.
  'journal.monthlyCalendarLabel': 'Monthly calendar',
  'journal.loadCountsFailed': 'Failed to load calendar counts',
  'journal.loadCalendarFailed': 'Failed to load calendar',

  // Translators: Toast when giving a task a new date, picked or dragged onto a day, fails.
  'journal.rescheduleFailed': 'Failed to reschedule task',

  // Translators: Week and Stream journal views, day heading: screen-reader labels of the clickable
  // date (opens that day in the Day view) and of the count badges beside it (a click jumps to the
  // list). {{date}} = a localized date like "Mon, Jun 17, 2026"; {{count}} = number of items;
  // {{label}} = a property name, or one of the two names below.
  'journal.goToDailyView': 'Go to daily view for {{date}}',
  'journal.agendaCountBadge_one': '{{count}} {{label}} item, click to view',
  'journal.agendaCountBadge_other': '{{count}} {{label}} items, click to view',
  // Translators: The {{label}} of those counts for the date of a meeting (a property the app comes
  // with), and for blocks tagged with a day, such as #date/2026-06-15.
  'journal.countMeetingDate': 'Meeting date',
  'journal.countDateTag': 'Date tag',
  'journal.backlinkCountBadge_one': '{{count}} reference, click to view',
  'journal.backlinkCountBadge_other': '{{count}} references, click to view',

  // Screen-reader density suffix appended to a monthly day cell's aria-label
  // when the day has a journal page, agenda items and/or backlinks. The decorative
  // mark/dots/badge are aria-hidden, so these would otherwise be silent.
  // Translators: Journal Month view: screen-reader suffix after a day cell's full date, e.g.
  // "Monday, June 17, 2026, has notes, 2 agenda items, 1 reference". Starts lowercase; joined
  // with commas. "has notes" = the day has a journal page.
  // Agenda items = tasks for that day and other lines dated that day; references = links to that day.
  'journal.dayCellHasNotes': 'has notes',
  'journal.dayCellAgendaCount_one': '{{count}} agenda item',
  'journal.dayCellAgendaCount_other': '{{count}} agenda items',
  'journal.dayCellBacklinkCount_one': '{{count}} reference',
  'journal.dayCellBacklinkCount_other': '{{count}} references',
  // Translators: Journal Month view: under the two tasks a day shows, how many more it has.
  'journal.dayCellMoreTasks_one': '{{count}} more',
  'journal.dayCellMoreTasks_other': '{{count}} more',

  // Translators: Journal: "Date picker" is the title and screen-reader name of the calendar picker
  // (also of a block's date picker); the mode labels name the view-mode tabs and the phone mode
  // menu ({{mode}} = the current mode, e.g. "Week"). "Type a date" is the aria-label of a field
  // where a date can be typed in words. In the calendar, the month name and the year are buttons
  // that open a month or a year picker ("Choose month" / "Choose year" follow the month or year in
  // their screen-reader names, and name the picker), and each week number opens that week
  // ({{weekNum}} = the week number).
  'journal.datePickerLabel': 'Date picker',
  'journal.viewModeLabel': 'Journal view mode',
  'journal.viewModeMenuLabel': 'Journal view mode: {{mode}}',
  'journal.chooseMonth': 'Choose month',
  'journal.chooseYear': 'Choose year',
  'journal.goToWeek': 'Go to week {{weekNum}}',

  // Translators: Every calendar, for screen readers: a day's whole date ({{day}}, e.g. "Tuesday,
  // October 6th, 2026"), with "Today" before it and "selected" after it where they hold; the arrows
  // that show another month; the name of a row ({{weekNum}} = the week number).
  'calendar.dayToday': 'Today, {{day}}',
  'calendar.daySelected': '{{day}}, selected',
  'calendar.previousMonth': 'Go to the previous month',
  'calendar.nextMonth': 'Go to the next month',
  'calendar.week': 'Week {{weekNum}}',

  // Translators: Legend under the Journal's calendar picker: short labels next to colored dots.
  // Page = the day has a journal page; Due / Scheduled = tasks due or scheduled that day; Property
  // = other date properties. legendLabel is its screen-reader name.
  'journal.legendLabel': 'Calendar dot legend',
  'journal.legendPage': 'Page',
  'journal.legendDue': 'Due',
  'journal.legendScheduled': 'Scheduled',
  'journal.legendProperty': 'Property',
}
