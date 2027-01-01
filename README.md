<p align="center">
  <img src="src-tauri/icons/128x128.png" alt="Agaric logo" width="128" height="128">
</p>

<p align="center">
  <a href="https://github.com/jfolcini/agaric/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/jfolcini/agaric/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/jfolcini/agaric/releases"><img alt="Release" src="https://img.shields.io/github/v/release/jfolcini/agaric?include_prereleases&sort=semver"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-GPL--3.0--or--later-blue"></a>
  <a href="PRIVACY.md"><img alt="Privacy policy: no telemetry" src="https://img.shields.io/badge/privacy-no%20telemetry-brightgreen"></a>
  <a href="https://snapcraft.io/agaric"><img alt="Get it from the Snap Store" src="https://snapcraft.io/agaric/badge.svg"></a>
  <a href="https://apps.microsoft.com/detail/9PNX580F5GPB?mode=direct"><img alt="Download from the Microsoft Store" src="https://get.microsoft.com/images/en-us%20dark.svg" height="20"></a>
  <a href="https://appimage.github.io/Agaric/"><img alt="Download from AppImageHub" src="https://img.shields.io/badge/AppImageHub-download-1f6feb"></a>
  <a href="https://securityscorecards.dev/viewer/?uri=github.com/jfolcini/agaric"><img alt="OpenSSF Scorecard" src="https://api.securityscorecards.dev/projects/github.com/jfolcini/agaric/badge"></a>
  <a href="https://www.bestpractices.dev/projects/12870"><img alt="OpenSSF Best Practices" src="https://www.bestpractices.dev/projects/12870/badge"></a>
  <a href="https://slsa.dev"><img alt="SLSA 3" src="https://slsa.dev/images/gh-badge-level3.svg"></a>
  <a href="https://v2.tauri.app"><img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-FFC131?logo=tauri&logoColor=white"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Linux%20%7C%20Windows%20%7C%20macOS%20%7C%20Android-lightgrey">
</p>

# Agaric

Agaric is a note-taking app for one person and their own devices. Notes are blocks in an outline, the default view is a daily journal, and everything lives in a local database that syncs directly between your devices over your own network. There is no account, no server and no cloud copy. It runs on **Linux**, **Windows**, **macOS** and **Android**, and takes its ideas from Org-mode and Logseq.

It is free software (GPL-3.0-or-later) and has [one maintainer](GOVERNANCE.md).

<p align="center">
  <img src="docs/screenshots/desktop-day.png" alt="A day in the journal on desktop, Light theme in the Spore print look: notes linking pages, tasks with priorities, and the tasks from other pages beside them" width="49%">
  <img src="docs/screenshots/desktop-page.png" alt="A page on desktop, Dark theme in the Spore print look: an icon and a tag, headings, nested blocks, tasks with dates, a tip and a table" width="49%">
  <img src="docs/screenshots/desktop-week.png" alt="The week on desktop, Light theme in the Spore print look: seven columns, each with the first words of the day and its tasks" width="49%">
  <img src="docs/screenshots/desktop-looks.png" alt="Two more looks in one picture of the day: Fly agaric in light on the left, with a deep red sidebar, and Foxfire in dark on the right, with glowing mushrooms above the tasks" width="49%">
</p>

<p align="center">
  <img src="docs/screenshots/phone-day.png" alt="A day in the journal on a phone, Light theme in the Spore print look" width="24%">
  <img src="docs/screenshots/phone-agenda.png" alt="The agenda on a phone, Dark theme in the Spore print look: overdue tasks first, then day by day" width="24%">
  <img src="docs/screenshots/phone-page.png" alt="A page on a phone, Solarized Light theme" width="24%">
  <img src="docs/screenshots/phone-search.png" alt="Search on a phone, Dracula theme: matches grouped by page" width="24%">
</p>

## Who it is for

Someone who thinks in outlines, keeps a daily journal, tracks tasks beside their notes, and wants a phone and a computer to hold the same notes without a subscription or a third party in between.

## What it does not do

- **No cloud.** Devices pair on one local network, or by QR code or pairing code through the relay below. After that they can sync from anywhere while both apps are open, through an off-by-default relay run by a third party (n0, iroh's maintainers); it is not a hosted service.
- **No iOS build**, and none is planned for now.
- **No plugins or scripting.** What you can change is the keyboard shortcuts, the theme, its look and accent colour, the typefaces of your notes and code, a custom stylesheet, and what an agent does through MCP.
- **No collaboration, sharing or publishing.** One user, their devices.
- **Your notes are not Markdown files.** They are rows in a SQLite database. A Markdown export, an import and an optional desktop mirror folder are the routes to and from files; the mirror can keep an existing Obsidian vault in place, but the database stays the source of truth.
- **No encryption at rest.** The database is a plain file; use your operating system's disk encryption (LUKS, FileVault, BitLocker).
- **No built-in AI.** An agent connects from outside, through MCP, if you turn that on.
- **Five interface languages, and no right-to-left interface.** English, German, Spanish, French and Portuguese (Brazilian). Adding a language is a folder of translations: [docs/TRANSLATING.md](docs/TRANSLATING.md).

## What you can do

**New here?** [The guides](docs/guides/README.md) show, one page each, how to use the parts together: keep a journal, link your notes, plan your tasks, read and research.

**Outline.** Every paragraph, heading, task or code snippet is a block with its own id. Blocks nest (to `MAX_BLOCK_DEPTH`), fold, drag, zoom and multi-select, and a heading folds the section under it. A page is a block that holds blocks; page titles can be namespaced (`work/meetings/standup`).

**Write.** *Block mode* edits one block at a time, with the Markdown syntax shown around the cursor. *Page mode* (off by default; `Ctrl+E`, or Settings › Editor) edits the whole page as one document while each block keeps its id. *Edit as Markdown* opens the page as plain Markdown text, with a preview and a diff before you save. All three write the same blocks.

**Format.** Bold, italic, strikethrough, highlight, underline, inline code, headings, bulleted, numbered and task lists, quotes and callouts, tables, footnotes, code blocks with highlighting, math (KaTeX) and Mermaid diagrams. Pasted Markdown or HTML becomes blocks.

**Link.** `[[page]]` links and `#tags` are stored by id, so a rename breaks nothing. Tags nest by name (`#work/meetings`), and a tag's page holds your notes on it and the properties its blocks should have. `((block))` references show as a chip with a peek; `/embed` shows a block or a page live inside another page. Each page lists what links to it, and what mentions it without linking. A graph shows pages and their links.

**Journal.** One page per day, made from your journal template, shown as a day, a week, a month, a continuous stream, or an agenda of tasks.

**Tasks.** A block can be `TODO`, `DOING`, `DONE` or `CANCELLED` (`Ctrl+Enter` cycles), with a priority, due and scheduled dates, and a repeat rule. The Agenda filters, sorts and groups tasks and lists the future occurrences of repeating ones. An optional reminder notifies you of tasks on their due date: on desktop while the app is running, on Android also while it is closed.

**Properties.** Typed values on any block or page: text, number, date, date and time, choice, page, yes/no, URL. Definitions belong to a space and can be renamed, merged and retyped.

**Query.** A `{{query tag:#work state:TODO}}` block lists the matching blocks live inside a page, as a list or as a table with the columns you pick. The Advanced Query view filters by tags, properties, task state, dates and links with nested AND / OR / NOT, sorts, groups and summarises, and can lay the results out as a table that sorts and filters from its headings, or as a board with one column per task state or choice, where a card moves by dragging or from its *Move to…* menu. A query can be saved as a view.

**Search.** Full-text search over every block (SQLite FTS5) with filters such as `tag:`, `state:` and `due:`; find and replace in the open page; replace across pages with a preview and an undo. See [docs/SEARCH.md](docs/SEARCH.md).

**Spaces.** Separate contexts such as Personal and Work in one database, each with its own journal, pages, tags, property definitions, tabs and accent colour. `Alt+1` … `Alt+9` switch between them.

**Files and media.** Attach files to blocks. Images show inline; audio plays inline, and `/voice` records a voice note. A PDF opens in a reader whose highlights and pinned comments become blocks under the PDF's block when you save. Where the operating system has a voice (macOS, Windows, Android), Agaric reads a block or a page aloud.

**Capture.** A system-wide Quick Capture hotkey on desktop (`Ctrl+Alt+N`), and `agaric://` links that open a page, a block, or Quick Capture with text (desktop only). On Android, a button in the bottom bar, a Quick Settings tile, the app icon's *New note*, the share sheet and the text selection menu open the same Quick Capture. On desktop, Agaric can keep running in the tray with its window closed.

**History and undo.** Every change is an operation in a log. Undo takes back the last thing you did since the view opened, on whichever page; the History view shows who changed what, reverts older changes and can restore a page to an earlier point, and deleted blocks wait in the Trash before they are purged.

**Fast on a large vault.** Interactive commands are held to latency budgets on a vault of `FIXTURE_SIZE` blocks, checked weekly by [`src-tauri/benches/interactive_slo.rs`](src-tauri/benches/interactive_slo.rs): reading a block within a millisecond, saving an edit or creating a block within a few, loading a page within tens, and the heaviest reads within the product target of 200 ms. The budgets are the `BUDGET_MS` constants in that file; [docs/architecture/operations.md](docs/architecture/operations.md#product-slo) says what the gate measures and which commands it leaves out.

**Templates, tabs, bookmarks, back and forward, a command palette, rebindable shortcuts, themes with several looks, an accent colour and typefaces for notes and code, page icons, Focus mode, a custom stylesheet and printing** are there too. [docs/FEATURE-MAP.md](docs/FEATURE-MAP.md) indexes the full inventory in `docs/features/`.

## Getting notes in and out

- **Import** Markdown files and folders, an Obsidian vault, a Logseq graph, Org files, a Notion export, Evernote (`.enex`), Joplin (`.jex`) and BibTeX / CSL-JSON bibliographies. Importing a file again updates its page in place.
- **Export** one page as Markdown, or a space or every space as a ZIP of Markdown files with their attachments. A folder import of that ZIP, unzipped, restores the spaces. It does not restore history or the Trash.
- **Markdown mirror** (desktop, off by default): keeps every page as a `.md` file in a folder you choose, and reads edits made there back into the page. *Open a folder of notes…* does the same for an Obsidian vault or a folder of Markdown files where it already is: its notes become a new space, and a file is rewritten only where its page changes. The database stays the source of truth.

Details and limits: [docs/features/import-export.md](docs/features/import-export.md).

## Sync

Two of your devices pair once, by QR code or a four-word passphrase, and then sync whenever both are running: on the same local network, or anywhere with the internet fallback on. An edit reaches the other device a few seconds after you stop typing.

- **Direct.** Devices discover each other by mDNS and talk over QUIC ([iroh](https://www.iroh.computer/)), each identified by its own key. Nothing is stored anywhere else.
- **No conflicts to resolve.** Edits merge through a CRDT ([Loro](https://loro.dev/)): text, the block tree, properties, tags and attachments converge without a dialog.
- **Limits.** Both devices must be on one network to pair by passphrase, and to pair by QR code or pairing code, or sync, unless the internet fallback is on. Android syncs only while the app is in the foreground. Some updates change how devices sync; two devices then sync again once both have the update. Some VPNs leave sync working as it is; behind others it needs the internet fallback, below. A network that isolates its clients stops it; [docs/features/sync.md](docs/features/sync.md) lists the cases and the fixes.
- **Internet fallback** (off by default, set on both devices): when the direct path fails, as across two networks or behind some VPNs, traffic goes through a relay run by n0, iroh's maintainers, which forwards encrypted data it cannot read but sees which devices talk and when.

## How your notes are stored

Three layers, each with one job ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)):

1. **The op log** is the history: an append-only, hash-chained list of typed operations. Undo, the History view and attribution read it.
2. **The Loro engine** is the merge truth: one CRDT document per space holding text, the block tree and properties. Sync exchanges its changes, and recovery rebuilds from it.
3. **The SQLite tables** are the query view: what every list, search, agenda and backlink reads, derived from the engine and rebuilt from it in recovery.

All three live in one SQLite file, `notes.db`.

Safety nets: a daily snapshot of the database kept beside it, a copy before each update that changes the schema, an integrity check in Settings › App health, and, when the vault will not open, a dialog that links the [recovery steps](docs/TROUBLESHOOTING.md#8-agaric-failed-to-start-the-vault-will-not-open). None of these is a backup on another disk; the export ZIP and a second paired device are.

The data folder holds `notes.db`, the attachments, the snapshots and the log:

| Platform | Data folder |
| --- | --- |
| Linux | `~/.local/share/com.agaric.app/` (under `$XDG_DATA_HOME` when set) |
| macOS | `~/Library/Application Support/com.agaric.app/` |
| Windows | `%APPDATA%\com.agaric.app\` |
| Android | `/data/data/com.agaric.app/`, private to the app |

**What leaves your device.** No telemetry and no analytics. Besides sync with your paired devices, the app asks GitHub, at most once a day, whether a newer release exists (on Android it only announces it; a copy from a store does not ask), and a web link in your notes is fetched from its own site for a preview when you paste or hover it (Settings › Editor turns the hover fetch off). Once you connect GitHub or GitLab (Settings › GitHub & GitLab), the app also asks them for the state of the issues and pull requests your notes link to. The [privacy policy](PRIVACY.md) has the full list.

## Install

Download the installer for your system from [**GitHub Releases**](https://github.com/jfolcini/agaric/releases).

| System | Needs | File |
| --- | --- | --- |
| **Linux** (x86-64) | A distribution at least as new as the one releases are built on (Ubuntu 22.04, Debian 12, Fedora 37) and `libwebkit2gtk-4.1`, which the `.AppImage` carries itself | `.deb`, `.rpm` or `.AppImage` |
| **Windows** (x64) | Windows 10 or 11, 64-bit. The installer fetches WebView2 when it is missing | `-setup.exe` or `.msi` |
| **macOS** | macOS 13 Ventura or later, with Safari's updates installed (Agaric draws with the system's WebKit, which they update), Apple Silicon or Intel | `.dmg` (`aarch64` or `x64`) |
| **Android** | Android 11 (API 30) or later, 64-bit ARM (`arm64-v8a`) only | `.apk` |

The desktop app updates itself from GitHub Releases. Agaric is also in the [Snap Store](https://snapcraft.io/agaric) (`sudo snap install agaric`) and the [Microsoft Store](https://apps.microsoft.com/detail/9PNX580F5GPB), whose copies update through their store, and [AppImageHub](https://appimage.github.io/Agaric/) lists the AppImage from GitHub Releases.

Desktop installers carry **no developer signature** ([docs/BUILD.md § Signing posture](docs/BUILD.md#signing-posture)), so the system warns on first launch:

- **macOS (Gatekeeper):** try to open the app once, then open *System Settings* → *Privacy & Security*, scroll to *Security*, click *Open Anyway*, and click *Open* when the warning returns ([Apple's steps](https://support.apple.com/en-us/102445)). Or clear the quarantine flag: `xattr -dr com.apple.quarantine /Applications/Agaric.app`.
- **Windows (SmartScreen):** click *More info* → *Run anyway*.

The Android `.apk` is signed but distributed outside the Play Store:

- Enable *Install unknown apps* for the browser or file manager you open the `.apk` with, then tap the file. [Obtainium](https://obtainium.imranr.dev/) can track the releases and tell you about updates.
- Updates must carry the same signature. If one is rejected with a signature error, **sync the phone with a computer first: uninstalling deletes every note on the phone**, and Agaric keeps its data out of Android backups. Then uninstall, install the new build and pair again; the first sync brings the notes back.
- A new phone is set up the same way, by installing and pairing. Android's backup and phone-to-phone transfer carry neither the notes nor the device's identity.

### Code signing policy

Windows releases are to be signed through SignPath Foundation's free programme for open source projects: free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org). The application is pending, and until it is approved the Windows installers stay unsigned as described above.

- Signed files are built by GitHub Actions ([`release.yml`](.github/workflows/release.yml)) from this repository's source, and each release's signing is approved by hand.
- Committers and approvers: [@jfolcini](https://github.com/jfolcini), the maintainer.
- Reviewers: the maintainer, helped by an automated reviewer ([`claude-code-review.yml`](.github/workflows/claude-code-review.yml)) whose approval every pull request needs.
- Privacy: the [privacy policy](PRIVACY.md) lists everything the app sends over the network.

## Using Agaric with MCP clients

Agaric can serve its notes to MCP clients such as Claude Desktop, Claude Code, Cursor and Continue. It is **off by default**, listens on a local socket (never a network port), and is desktop only.

1. Turn it on in Settings › Agent access and add an agent: a name, read-only or read-write, the spaces it may use. Each agent gets its own token.
2. Copy the config from the agent's row into your client. It runs the `agaric-mcp` bridge that ships beside the app, by its full path, with `--socket <path>` and `--token <token>`. From an AppImage, each start copies the bridge to `~/.local/share/com.agaric.app/bin/agaric-mcp` and links `~/.local/bin/agaric-mcp` to it, and the config names that copy, so it keeps working after you move or update the AppImage. An `agaric-mcp` already in `~/.local/bin` is left alone, and Settings › Agent access says it is there. On macOS, copy it once Agaric runs from Applications: a config copied while it runs from the disk image points into the disk image.

Agents read, search, query and write through the same operations the app uses, so their edits are attributed in History and can be undone. `agaric-mcp call <tool> <json>` runs one tool from a script. Tools and limits: [docs/features/agent-access.md](docs/features/agent-access.md).

## Compared with

- [Agaric and Logseq](COMPARISON-LOGSEQ.md)
- [Agaric and Obsidian](COMPARISON-OBSIDIAN.md)

## Development

React 19, TipTap and Tailwind on [Tauri 2](https://v2.tauri.app/), with a Rust backend over SQLite (sqlx) and Loro.

```bash
bash scripts/setup.sh                            # Node, dependencies, .env, dev database, git hooks
cargo tauri dev                                  # the desktop app with hot reload
npm run dev                                      # the frontend alone in a browser, on a mock backend
npm test                                         # frontend tests (Vitest)
cd src-tauri && cargo nextest run --workspace    # Rust tests
npx playwright test                              # end-to-end tests on the mock backend
```

Each desktop platform is built on that platform; Android builds on Linux. Releases are cut by the maintainer with `scripts/release.sh`.

- [docs/BUILD.md](docs/BUILD.md): prerequisites per platform, Android, testing, CI, releasing, troubleshooting. The [`justfile`](justfile) wraps the same commands (`just --list`).
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): the data model, the op log, the editor, sync, search.
- [AGENTS.md](AGENTS.md): conventions and invariants for contributors, human or not. [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) cover the rest.
- [docs/UX.md](docs/UX.md) and [docs/UI-MAP.md](docs/UI-MAP.md): interface conventions and vocabulary.

## License

Agaric is free software released under the GNU General Public License, version 3 or later. See [LICENSE](LICENSE) for the full terms.
