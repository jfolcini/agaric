# Settings

Tabbed configuration view.
On desktop the tabs sit in a vertical rail, bucketed into four groups, which stays in view while the panel scrolls, and the open section's name heads its panel.
A phone opens on the same groups as a list of sections; tapping one opens it, with its name and an arrow back to the list in the top bar, where Android's Back also goes.
`Ctrl+,` (`⌘,` on macOS) opens Settings from anywhere in the app.
*Find a setting*, above the sections, finds one by its name or by an everyday word for it ("dark" the theme, "backup" the daily snapshot).
Each result shows its section; Enter or a click opens that section, scrolls to the setting and tints it for a moment.
Settings are rows, with the label and one sentence on what changes for you on the left and the control on the right (stacked on a phone); an ⓘ holds what more there is to know.
A setting that does nothing on this device is not shown.

- **Workspace**
  - **General** — language, *View at startup* (where the app left off, which is the default, or the journal on today as a day, the stream or the agenda), *Space at startup* (the space: last used or one space), launch at login and *Keep running when I close the window* (desktop); under *Journal*, week start, journal date format, the space's journal template, *Hide empty days in the stream* and day headers.
    The journal date format changes how journal pages are named everywhere a title is shown.
    The page is still stored and searched as `YYYY-MM-DD`, and a link already in a block's text keeps the title it was written with.
    *Keep running when I close the window* is off by default and set per device: closing the window then hides it, and reminders, Quick Capture and sync go on.
    An icon in the system tray opens the window, *Quick capture* or *Today*, and quits Agaric; the first time the window hides, a notification says so.
    Starting Agaric again also brings the window back, which is the way on a desktop that shows no tray icons, such as GNOME without an extension.
    *Quit Agaric* in the palette, or `Ctrl+Q` on Linux, quits it from the window.
  - **Appearance** — theme (the palette's *Toggle theme* changes it too), look, note text size, note and code typeface, zoom (desktop), animations, tooltip delay (desktop) and custom CSS (see [appearance.md](appearance.md)).
  - **Editor** — *Edit pages as* blocks or one page (see [editor.md](editor.md#page-mode)), *Show Markdown syntax around the cursor*, the `:` emoji picker, *Tab indents blocks* (with a keyboard), external images (always, ask each time, or never, with a list of allowed domains; a block being edited loads its images whatever the setting), link previews on hover (desktop).
  - **Keyboard** — the system-wide Quick Capture hotkey (desktop), then full shortcut customisation (see [keyboard.md](keyboard.md)); on a touch device it shows once a hardware keyboard has been used.
  - **Tasks & reminders** — *Remind me about due tasks* (off by default, per device) announces each open task once on its due date at the reminder time, in the app's language, while Agaric is running or minimised, and on Android while it is closed too; also a test notification, and on a phone the system's permission, which turning them on asks for.
    If the stored setting cannot be read, the tab says so with *Retry*, and the switch and the time stay off until it is.
  - **Spaces** — create, rename, recolour or delete spaces (see [spaces.md](spaces.md)).
    The space switcher's *Manage spaces…* opens it.
  - **Properties** — the properties of the space picked in *Properties in* (the active space by default); see [properties.md](properties.md#where-to-manage-definitions).
- **Integrations**
  - **Agent access** (not on Android) — one switch for the MCP socket, which shows its path and connections while it is on, and the agents, each with its token, mode and spaces.
    The agent activity feed, with its revert controls, is a separate card, shown whether or not access is on (see [agent-access.md](agent-access.md)).
  - **GitHub & GitLab** — the services whose links show an issue's or pull request's state (see [editor.md](editor.md#issue-and-pull-request-status)).
    GitHub needs a token, and a read-only one is enough: read access to your repositories, plus Projects for *Issue in progress*.
    GitLab takes gitlab.com or a self-hosted server, with a token, or without one for public projects only.
    A saved token shows the account it belongs to; *Disconnect* forgets GitHub's, and *Remove* forgets a GitLab server and its token.
    Tokens stay on the device that saved them and are never synced.
- **Data & sync**
  - **Sync & devices** — once a device is paired, a status card (state, last sync, paired devices) that shows status only; then pair / unpair / rename peers, *Sync all* and per-device *Sync now* (the way to retry), manual addresses, the internet fallback, and this device's ID (see [sync.md](sync.md)).
  - **Data** — import, export, the Markdown mirror (desktop), and the daily snapshot (see [import-export.md](import-export.md)).
- **Help**
  - **About** — the version with a copy button; *Shortcuts and syntax*, which opens the [*Quick reference*](keyboard.md) (*Writing guide*, the syntax alone, on a touch device with no keyboard), *Guides*, which opens [the guides](../guides/README.md) in the browser, *Report a bug*, debug mode, show the welcome again, update check.
    On Android, which does not update itself, Agaric looks once a day for a newer release, announces one with a toast whose button opens the releases page, and names it in this row.
    A copy a store or package manager installed (Microsoft Store, Snap, Google Play) has no update check: the row says updates come from there.
  - **App health** — one sentence, *No work is waiting.* or how many changes are still being worked through, then the integrity check (see [Diagnostics and bug report](#diagnostics-and-bug-report)).
    *Details for a bug report*, closed at first, holds the counters: queue depths, work done since the app started, and the writes the sync engine missed.
    Those last two stay at zero; otherwise the sentence says that changes may not reach your other devices, and to run the check.
    A tap, click or Enter on a metric's name explains it.

Open a tab directly with `agaric://settings/<tab>`; the ids are `general`, `appearance`, `editor`, `keyboard`, `notifications`, `spaces`, `properties`, `agent`, `integrations`, `sync`, `data`, `help` (About) and `status` (App health).
Settings reopens on the last-used tab; a phone left on its section list opens there again.

## Diagnostics and bug report

*Report a bug* in Settings › About opens a bug-report dialog that shows the exact Markdown body before it is shared.
What you wrote is kept when the dialog closes, until you open the issue or press *Cancel* (a phone has only the ×, which keeps it).
The dialog copies the body, opens a prefilled GitHub issue form, and with *Include diagnostic logs* saves a ZIP of the logs to attach.
*Redact file paths and device ID* is on by default.
If one panel fails, it alone is replaced by a card saying your data is safe, with *Retry* and *Report this crash*, which opens the same dialog, prefilled.

The **integrity check** in Settings › App health runs only when you press *Run check*.
It rebuilds the derived data from your notes and compares your notes with the sync engine's copy, then sorts what it finds into out-of-date caches (with *Rebuild caches*), records of attachment files and spaces that no rebuild rewrites, disagreements with the sync engine, and blocks with a non-standard id; *Copy for a bug report* copies the result, and *Copy these rows* in each group copies that group alone.
A bug report filed from Settings › About after a run, before you leave Settings, carries the result: keys only (ids, hashes, dates), never your text, because the issue is public.

A vault that will not open stops boot.
On desktop a native dialog links [the recovery steps](../TROUBLESHOOTING.md#8-agaric-failed-to-start-the-vault-will-not-open) and offers *Open data folder* and *Copy details*, which copies the version, the platform, the error and that link.
Android only logs the error.
