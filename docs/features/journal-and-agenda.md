<!-- markdownlint-disable MD060 -->
# Journal & Agenda

The **Journal** is the default landing view.
It is your daily writing surface and the home of the agenda.
Open it from the sidebar's *Journal* row.

The Journal has five **modes**, switched with the tabs in its header (a menu named after the mode, *Day ▾*, on narrow screens):

| Mode | What you see |
| --- | --- |
| **Day** | One day's blocks, its open tasks (*Tasks*), what was finished that day (*Completed*), and its linked references and outgoing links, as a page shows them. |
| **Week** | The seven days of the week, starting on your *Week starts on* day (Settings › General), each day's blocks under its date and, under those, its open tasks from other pages and the [repeating tasks to come](#projected-future-occurrence-entries). In a wide window, a column for each day, whose name stays at the top as you scroll. |
| **Month** | A calendar grid; clicking a day, one of the months beside it too, opens it. Where it has room (720 px, and not on a phone), it fills the window's height and a day shows the first words of its page and as many of the open tasks [under that day](#which-day-a-task-is-under) as its height has room for, two at least, a late one in red, with "2 more" for the rest; a repeating task to come follows them, dashed, unless it comes back every day. A narrower grid marks a day with something written on it with a small grey square, as a wide one does when the page's first block has no words, and one with dated entries or links with coloured dots and a count; a wide one keeps dots only for what it does not write out: a dated line that is not a task, other dates and links. |
| **Stream** | One continuous column, today at the top and older days loading in as you scroll down; the days loaded stay so until a restart. Where days cannot be read, a card with *Retry* stands in their place. |
| **Agenda** | A flat task list across a date range, with filters and grouping. |

Stream and Agenda are not tied to a date, so they hide the previous / next stepper; the date picker stays available.
*Journal* in the sidebar goes from the Agenda to the mode the journal was in before it.

Two switches in Settings › General shape Stream. *Hide empty days in the stream* leaves out the days with nothing written on them, so today is followed by the last day you wrote; today always shows. *Stream: day headers* opens each day with a title-sized date and a line under it.

The Day view is titled by its weekday, over its date in the *Journal date format* (Settings › General).
Within six days of today, that line opens with how far off the day is: *Today*, *Yesterday*, *In 5 days*.
Its row works like a page's, with the *Blocks | Page* switch, the bookmark and *Page actions* (*Properties…*, *Move to Trash*).
The Week view is titled by its range and the Month view by its month.
The days in Week's list leave the year out, unless the week crosses New Year or you chose a date format in Settings.
On a phone the top bar names the date instead, *Wed 25* in this month and *Tue, Oct 13*, or *Oct 13* where that does not fit, in another; it has the day's bookmark and ⋮ too, and on a narrow phone the bookmark is the first row of ⋮.
A window as narrow says *Wed, Nov 25*.
In every look but Plain each day has a picture at its top right (see [appearance.md](appearance.md#look)).

The day opens in blocks or as one document per Settings › Editor › *Edit pages as*, and the switch or `Ctrl+E` changes it for the day on screen ([editor.md](editor.md#page-mode)).
The Week and Stream views always edit in blocks.

In the Week and Stream views, the ⋮ at the right of a saved day's header holds *Bookmark* and *Move to Trash*, and a line down its left side marks today.
The dates of days with a page are set in bold, and those of this year leave the year out, unless you chose a date format of your own.
The `↑` and `↓` keys go on from the first or last line of one day into the next day that has one.
A click on a day's date opens the day; in these views and in the Month view a middle click or `Ctrl+click` opens it in a background tab and `Shift+click` in the side pane.

In the Week view, a day lists the open tasks from other pages that are [under that day](#which-day-a-task-is-under), below its own notes.
Its header counts the entries dated by any other date property or by a date tag (`#date/2026-06-15`), and an *N refs* badge counts the blocks that link to it; clicking one opens that day at the matching panel.
In a wide window (about 1540 px with the sidebar open, less with it folded) the week has seven columns instead, one a day.
A column has the first words of the day's notes and the open tasks under that day, those in its own notes too; its header or the words open the day, and its "+" opens it with a new empty block.
Under the tasks of a day gone by, and of today, *Completed* counts the tasks finished on it; it opens onto the list.
*Overdue* and *No date* stand at the right of the columns, open, and stay in view while the week scrolls.
With the keyboard, the seven headers are one stop: `←` / `→` go between them, and `↓` into the day's tasks.
Notes are not edited in the columns, and the two counts of the list's day headers are not there.

In the Month view, each day of a wide window has its first words and open tasks. With a mouse you can tick a task there, or right-click it for the menu of a task's row.
The arrow keys go from day to day and on into the next month, `PageUp` / `PageDown` go a month back or on, and `Home` / `End` to the ends of the week.
On a phone a tap on a day lists its first words and its tasks under the grid, where at first those of the day you come from are; a second tap, or a tap on the list's title, opens the day.
A finger that slides left or right over the grid turns the month.

The list opens on today in the week that holds it, and at its top in any other week, or when the arrows go to it. Coming back to it with Back, you are where you left it.
After the seven days come *Overdue* (tasks from before the week and before today) and *No date*, each folded, with its count.
*No date* is there whenever the space has an open task, in either layout, so a task can go there.

Every space has its own date and mode, so switching spaces returns you to where you left off.
A space left on today is on the new today the next day, in an app left open as after a start; a space left on another day stays there.
If you are writing as midnight passes, the page stays until you have not typed for a minute.

A new day starts from the space's journal template (Settings › General › *Journal template*), whichever way it is created: the journal, Quick Capture, a date typed as the title of a *New page*, a date link or picker, or an agent ([spaces.md](spaces.md)).
An existing day is never filled in after the fact.
Without a template, the Day view creates today's page when you arrive.
With one, it shows the template, and the day becomes a page once you write in it: click into it, type, or press `Enter`.
The caret then stands where the template says `{{cursor}}`, or else on the day's first line.
On any day without a page, just type: the first letter starts it and is in it.
*Today* puts the caret in today's blank line, if it has one.
In Week and Month, *Today* first goes to the week or month that holds today, and from there opens today.
Any other day you only look at is never saved, so it stays out of page lists, search and sync.

## Navigation

| Action | Trigger |
| --- | --- |
| Previous day / week / month | `Alt+←` |
| Next day / week / month | `Alt+→` |
| Jump to today | `Alt+T` from any view, or *Today* in the Journal header (muted while the Day view is on today), or *Journal* in the sidebar or the phone's bottom bar, pressed again |
| Day, Week, Month, Stream, Agenda | Its tab in the Journal header, or `Alt+D`, `Alt+W`, `Alt+M`, `Alt+S`, `Alt+A` from any view |
| Pick a date | Calendar icon → date picker |
| Open the Agenda | The *Agenda* tab, or the sidebar's *Agenda* row |

A day whose only line is empty does not count as written on, unless the day itself has a property or a tag, in Month, in the date picker or for *Hide empty days*.

The date picker marks days that have content with coloured dots, one per kind (page, due, scheduled, property), explained by a legend beneath it.
Clicking a week number in the picker opens that week.
Opened with the keyboard, it starts on the chosen day: the arrow keys walk the days and `Enter` opens one. Choosing the day already chosen opens it too.

In every calendar (the date picker, a block's date picker, *Reschedule*) the month name and the year at the top are buttons that open a month grid and a year list.
Both open on the month or year shown; the arrow keys go between them, and `Escape` goes back to the days.
On a touch screen, swiping left or right over the days changes the month.
The names of the months and days are in the app's language.

## Which day a task is under

The Agenda, *Tasks*, Week and Month put an open task under one day, the same in all of them, and count it there once.

- **Late**, when its due date has passed, or its scheduled date when it has no due date: *Overdue*, or the day it was due in a week or a month that shows that day.
- **Planned for one day and due on another**: the first of the two from today on.
  Once the planned day has passed and the due date has not, it is under today.
- **Without a date, on the page of today or a later day**: that day. Nothing is written to the task, and once the day has passed it is under *No date*.
- **Without a date, anywhere else**: *No date*.

A finished or cancelled task is never late: it is under the first of its dates from today on, or else its due date.
The coloured dots in the date picker follow the same rule.

## Dragging a task or a line to another day

Dragging a task changes its date, with a mouse or with a finger that holds it until it lifts. The day under the pointer is outlined, and the view scrolls at its edges.

| View | What you drag | Where it can go |
| --- | --- | --- |
| **Week** | A row of a list, or a task in the notes | A day, or *No date*, folded or open |
| **Agenda**, grouped by date | A row | The heading or a row of a date, or *No date* |
| **Day** | A row of *Tasks*, or a task in the notes | The tab or the heading of the day shown, *No date*, or the ‹ › arrows for the day before and after |
| **Month**, where it lists tasks | A task's line in a day | Any day, those of the months beside it too |
| **Stream** | A task in the notes | A day on screen |
| Each of them | The same | The calendar button: stay on it and the calendar opens, stay on its arrows and the month turns, then let go on a day |
| **Week** and **Month** | A row or a line of a list | The ‹ › arrows: stay on one and the week or the month turns, then let go on a day |

A row is dragged from anywhere on it, a task in the notes by its grip, which inside its own day still reorders the notes; tasks selected in the notes go together.
Letting go on a day moves the date that put the task where it was, or both when both did; a task that no date put there gets a due date, or moves its scheduled date when it has only that.
A planned task dragged to a day after its due date is then under its due date, the first of the two.
Out of *Overdue*, every date that has passed moves. *No date* clears both dates.
`Escape`, letting go anywhere else (*Overdue*, *This week* and *Later* are not one day), and dropping a task on the day it came from change nothing; nor does *No date* change a task that has none.
A toast names the task and its new date, and offers *Undo*. When a drop changes both dates and the scheduled one cannot be saved, it says so, and its *Undo* takes back the due date.

A line of the notes that is no task has no date to change. Dragged by its grip to another day, it moves there with the lines under it, to the end of that day's notes; a day without a page gets one.
*No date* does not take it. The toast says where it went, and *Undo* or one `Ctrl+Z` brings it back.

## Tasks panel (Day view)

The Day view's *Tasks* panel lists the day's open tasks.
A day that opens shows its notes first, then what stands under them, and *Completed* once the tasks are there.
It shows only when there are some, and leaves out tasks written on the day's own page, which the page already shows.
Open tasks on template pages and on the journal template are not listed, here or in Week, Month and the Agenda, whether they have a date, repeat or neither.

Where the view is at least 1200 px wide, without the sidebar and the side pane, *Tasks* and *Completed* stand in a column beside the notes and stay in view while the notes scroll.
There the tabs take two rows and each task two lines, and a day with none says *No tasks from other pages.*, so the notes keep their place from day to day.
In a narrower view both panels are under the notes, and scroll with them.

- **Tabs**: from today on, *All · Overdue · Today · This week · Later · No date*, each with its count.
  A task is under one tab at most.
- **Overdue**: what is late today, on every page: its due date has passed, or its scheduled date when it has no due date.
- **A coming day**: the day's own tab is named after it, "Tomorrow", then "Friday", then "Dec 31".
  A task under a day between today and that day is on its own day's page, and *All* does not count it.
- **The day's own tab** also lists the day's other dated blocks and the repeating tasks projected onto it, which stand right under the day's tasks on *All* too.
- **A past day**: no tabs, just the open tasks under that day, which are the late ones.
- **Order**: by date, then priority.
  *Group* (None / Page, kept per device) puts each page's tasks under its heading.
- Each row is the Agenda's: the task's [checkbox](editor.md#markdown-surface), the text, priority and date chips, and its page; clicking the row opens the task in its page.
  What a row changes, and how to take it back: [Task rows](#task-rows).

## Task rows

A task is the same row in the Agenda, *Tasks*, *Completed* and the Week view's lists, and changes there without opening its page.

- `Ctrl+Enter` or `Ctrl+L` on the row the keyboard is on, or on its checkbox, gives the task its next state, as in the text. When the task leaves the list, the next row has the keyboard; on any other row, the keyboard stays where it is.
- A row whose checkbox or priority you just pressed stays in its place, changed, until about two seconds after your last press, and the rows around it stay too; then each goes where it belongs.
  So a second press lands on the row you see, and pressing the same checkbox again takes the tick back. The same holds in Month, a query's results and a board.
- A link in the text opens its page, and `Ctrl+click` opens it in a background tab, as in a page.
- A click on the checkbox ticks it or opens it again, one on the priority goes to the next (1, 2, 3, then 1 again), and one on a date opens its editor.
  With a mouse, a press just beside the checkbox counts as one on it.
- A finished or cancelled task is struck through and muted, as on its page.
- The rows of [a tag's page and of the references](tags-and-links.md) and of [query results](query.md) show a task's priority and dates in the same order and change them there too. Search results and board cards only show them.
- Under a heading that names the page, a row does not name it again.
- A right-click, or on touch a hold let go without moving, opens the row's menu: *Due today*, *Tomorrow*, *Next week*, each with its day beside it, *Pick a date…*, *No date* on a task that has one, the next priority, *No priority*, *Cancel task* on an open one, and *Open in new tab* where there are tabs.
  Its days move the date the row is listed by; elsewhere the due date, or the scheduled date of a task that has only that, and the first row then says *Today*.
- A middle click or `Ctrl+click` anywhere on a row opens its task's page in a background tab, on the task, and `Shift+click` opens the page in the side pane.
- A toast names the task and the result ("“Submit report” is due tomorrow") and offers *Undo*; `Ctrl+Z` takes the change back too.
  Ticking a task that repeats, it also says when the task is next.
- *Move to today*, at the right of the *Overdue* heading in *Tasks*, the Agenda (grouped by date) and the Week view, gives the tasks listed there today's date in place of the one that has passed, due or scheduled.
  The arrow beside it moves them to *Tomorrow*, *Next week* or a date you pick instead.
  Tasks that repeat move too, and keep their repeat. The toast says how many moved, and its *Undo*, or `Ctrl+Z`, takes all of them back.

## Completed panel (Day view)

The *Completed* panel, right under *Tasks*, lists the tasks finished on the day shown, grouped by page.
Like the *Tasks* panel, it shows only when it has something to list.
A click on a row's checkbox opens the task again.

## Agenda mode

A flat task list across a date range, with filtering, sorting and grouping.
The arrow keys go through it as soon as it opens.
The filters are chips; the *View ▾* button beside them sets *Group by* (Date, Priority, State, Page, None) and *Sort by* (Date, Priority, State, Page).

- **State filter**: opens on TODO and DOING.
  Edit or remove the State chip, or press *Clear all*, to see DONE and CANCELLED too.
  A chip whose last choice you clear filters nothing, and goes when its menu closes.
  When no task matches, *Show open tasks* brings the default view back.
  Adding a *Completed date* while the chip is as it opened sets it to DONE.
- **How many**: with only TODO and DOING asked for, every task is read before the list is drawn, so the order and the counts are of all of them.
  A list with finished tasks in it comes in pages, with *Load more*, and says that its order and counts are of the tasks loaded so far.
- **Left out**: tasks with no words, and tasks on template pages.
- **Default grouping**: by date: *Overdue*, *Today*, *Tomorrow*, then each day.
  A row leaves out the date its heading says; under *Overdue* it says it.
  The groups move on at midnight.
- **Default sort**: by priority, then by date.
  The sort also orders the tasks inside each group.
- **Task checkbox**: each row carries the block's own [checkbox](editor.md#markdown-surface): a click ticks the task or opens it again, and a right-click or a hold opens the menu of its states. The rest of the row: [Task rows](#task-rows).

Grouped by page, tasks without a page collect in a "No page" group at the end.
The list scrolls with the page.

Grouping and sorting are kept per device, and the filters per device and space, so opening a task and coming back changes none of them.

### Filter dimensions

You can stack any combination of:

- **State** (TODO / DOING / DONE / CANCELLED)
- **Priority** (P1 / P2 / P3)
- **Due date** preset (today, this week, this month, overdue, next 7 / 14 / 30 days); *overdue* leaves out tasks that are done or cancelled
- **Scheduled date** preset (same choices as due date)
- **Completed date** preset
- **Created date** preset
- **Tag** (one or more; a task with any of them matches)
- **Property** (`key:value`)

### Projected (future-occurrence) entries

For repeating tasks, the Agenda lists their future occurrences in a *Projected* list below the tasks, as the *Tasks* panel does for its day.
Week and Month list them on the days they come back on, from today on, a task with two dates by [the first of them](#which-day-a-task-is-under): Week under the day's tasks, Month where a day has room for words and without the tasks that come back every day.
A task marked DONE or CANCELLED has none.
Each row is dashed, labelled *Projected* and shows its date; the list keeps date order whatever the sort and grouping, has its own *Load more*, and stays out of the result count.
A row opens its task's page; it has no task actions, since it is not a block of its own.

Without a due or scheduled date filter, the list covers the next 7 days; with one, it covers that filter's span from today on.
State and priority filters apply to the repeating task; a tag, property, completed-date or created-date filter hides the list.
The occurrences follow the task's repeat rule, its mode and its end ([Repeating tasks](#repeating-tasks)).

## Date chips

A due or a scheduled date is one chip with its own glyph wherever it shows: on a block and in a task row.
The due date's glyph is a flag and the scheduled date's a calendar with a clock (see [properties.md](properties.md#inline-display)).
On a finished or cancelled task the due date is neutral, however long past.

A chip says how near its day is: *9d ago*, *Yesterday*, *Today*, *Tomorrow*, a weekday for the next few days, then "Dec 2".
Its tooltip has the full date.
A finished task shows the day itself once it is past.

Today's page does not repeat today's date: a block's chip for today shows only while you edit the block or reach its row with the keyboard, and a row under *Today* leaves it out, with a calendar button to change it.
In the Week view a task leaves out the day it is listed under, from today on.

## Inline date editing

The due and scheduled chips on a task row are clickable, except in Search and on a board card.
Clicking one opens the date editor: a field to type in, *Today*, *Tomorrow*, *Next week* and *Clear*, and the calendar.
It opens beside the chip, and a second click on the chip closes it; from a menu, a command or a key it is a dialog, whose title says what it sets.
The down arrow goes from the field to the calendar.
On a phone it is a sheet, and the keyboard stays away until you tap the field, so the whole month shows.
The second press of a double click or double tap picks nothing in the editor that has just opened, and a press on another row's date, checkbox or priority closes it.
A block's dates, a date property, a date in a query's table, the date of a filter, of *New meeting* and of the Pages selection's *Set property* open the same editor.

*Next week* is the first day of the next week, by the *Week starts on* setting, here, in the row's menu and typed.

The field takes `today`, `tom`, `fri`, `next week`, `next fri`, `3d`, `3 days`, `a week`, `15th`, `eow` (the end of the week), `eom` (the end of the month), `Apr 15`, `Apr 15th`, `2026-04-15` and `15.4.2026` (with dots the day comes first; `15.4.` is the next one), and says which day it read, *Thu, Dec 24, 2026 · Enter*, as the calendar turns to it; Enter applies it, Escape cancels.
A weekday or a day of the month is the next one, today included; *next* before a weekday is that day of the next week, so on a Wednesday `fri` is in two days and `next fri` in nine.
Where the editor offers *Clear*, `no date` or `none` clears the date.
An open task with no date shows a calendar button instead, when you point at its row or reach it with the keyboard; on a touch screen it always shows.

## Repeating tasks

A task repeats through its `repeat` property, whose rule, modes and end conditions are in [properties.md](properties.md#repeat-properties-recurring-tasks).
The chip on the task says the rule, *every 2 weeks*, and a click on it opens the block's properties on it.
Marking it DONE creates its next occurrence as a new task right after it, with a copy of the lines under it whose steps are open again and whose dates moved along; the finished one stays in the *Completed* panel and the History view.
A step left open under the finished task stays in the Agenda, beside its fresh copy.
Marking it CANCELLED asks whether to end the series or skip this occurrence.
A repeating task with neither a due nor a scheduled date makes no next occurrence, and a toast says so.

## Quick capture

Quick capture jots a note into today's journal of the active space without leaving what you are doing.
Open it:

- with `Ctrl+Alt+N` (`⌘⌥N` on macOS) on desktop, from anywhere, even while Agaric is in the background (on Linux under Wayland only while Agaric is in front); change the keys, or take them away, in the first row of Settings › Keyboard;
- with *Quick capture* in the menu of the tray icon, when Agaric [keeps running with its window closed](settings.md) (desktop);
- with the red pen button in the middle of a phone's bottom bar, or *Quick capture* under *New page* in a touch tablet's sidebar;
- by holding Agaric's icon on Android and choosing *New note*;
- with the *Quick capture* tile in Android's quick settings, once you have [added it](agent-access.md#what-you-can-do);
- by sharing or selecting text in another app on Android, or with an `agaric://capture` link ([agent-access.md](agent-access.md#agaric-deep-links)); the dialog opens holding the text.

The line under the title says where the note goes, naming the space once you have two.
Type your note (Enter starts a new line; the field grows with it), then press *Capture* or `Ctrl+Enter` (`⌘Enter` on macOS).
Text pasted from a web page keeps its links, lists and formatting as Markdown.
The note is read as a paste is ([editor.md](editor.md#edit-as-markdown)) and goes at the end of today's page, above a last line that is still blank; the page is created with its journal template if it does not exist yet: one line is one block, a list is a block for each item, `#tag` and `[[Page]]` are the tag and the page, made if they are new.
A line that starts with a checkbox (`- [ ]`, or `[x]`, `[/]`, `[-]` for done, doing and cancelled) becomes a task with that state; the lines the note opens with need no `-` before it.
The *Task* button under the field writes that checkbox before the line you are on, or takes it off again.
Nothing is saved until you capture.
Closing it gives the caret back to the line you were writing; opened with the keys or from the tray while Agaric's window was hidden or minimised, it leaves the window so again.
The message that it was captured offers *Open*, which goes to the first line of it, and *Undo*, the last one's when you capture several in a row; `Ctrl+Z` on the same screen takes it back too.
Escape, the × and a click outside keep what you typed for the next time you open it, also after the app was closed; *Cancel* throws it away, and *Undo* on its message brings it back.

## Reminders

Agaric can send an OS notification for each open task on its due date; the tasks on a template page or the journal template send none.
Turn it on in Settings › *Tasks & reminders* with *Remind me about due tasks*, and set the *Reminder time*, typed as in [Date & time](properties.md) properties; it is off by default and set per device.
On desktop reminders fire while Agaric is running, minimised included, never while it is closed.
On desktop, closing the window quits Agaric unless *Keep running when I close the window* is on ([settings.md](settings.md)); while it is off, a line under the reminders switch says that reminders stop, and its *Keep running* link turns it on.
On Android they also come while Agaric is closed and after the phone was restarted, for tasks due in the next 14 days (the 100 nearest).
A task written just before you swipe Agaric away from the recent apps counts once they have been open for a couple of seconds.
Android may deliver one up to an hour late, and later in battery saver; a change made on another device counts after Agaric has been opened on the phone.
Each task is announced once on its due date; opening Agaric later that day still announces it.
A reminder whose day has passed is not sent any more.
On GNOME, reminders still in the notification list leave it when Agaric quits.
The same tab sends a test notification.
On Android, turning the reminders on asks for the permission to show notifications when it is not given yet, and so does *Request permission*; refused, a message says so and the reminders stay on, unseen until it is given.
Not built: reminders for scheduled dates, reminders ahead of time, per-task reminders, and snoozing.

## Inline tasks in the editor

Any block can be a task: `Ctrl+Enter` or `Ctrl+L` cycles none → TODO → DOING → DONE → CANCELLED → none, and a click on its checkbox marks it DONE or opens it again ([editor.md](editor.md#markdown-surface)); the priority and date keys are in [keyboard.md](keyboard.md#editor--block-operations).
