# Appearance

How notes look: the theme, the look, an accent colour, the note and code typefaces, the text size and zoom, right-to-left text, printing, and your own stylesheet.
The settings under Settings › Appearance are per device and never sync.
*Theme* is a card for each of Light, Dark, System (follows the OS light or dark mode), Solarized Light, Solarized Dark, Dracula and One Dark Pro, drawn as a small page in that theme's colours; the arrow keys move between the cards.
Solarized, Dracula and One Dark Pro bring their own colours for code too.
*Toggle theme* in the command palette changes from light to dark and back, each time to the last theme you picked of that kind, such as Dracula.
When the system asks for more contrast, every theme raises its text and border contrast, the hovered row shows more strongly and the open page has a line around its row in the sidebar; under a Windows contrast theme the system's colours replace the app's, and what is selected, pressed or on is outlined in the highlight colour.
Both are drawn on the Plain look.
*Animations* offers System (follows the OS reduced-motion setting), Full, Fast and Off; *Tooltip delay* (desktop) offers Instant, Fast and Default.

## Look

*Make it yours* › *Look* dresses Light, Dark and System:

- **Spore print** (the default): cream paper by day and dark brown by night, notes in Literata, squarer corners, and no shadow under a resting card.
- **Plain**: ink on white paper, notes in Inter.
- **Fly agaric**: warm white paper or near-black red-brown, a deep red sidebar, and large bold titles in Bricolage Grotesque over notes in Inter.
- **Foxfire**: the palest green by day and dark forest green by night, the capture button and switches in mint, notes and light titles in Inter.

Light and dark follow the theme.
With Solarized, Dracula or One Dark Pro the cards are off, and your pick comes back with Light, Dark or System.
They are off as well while the system asks for more contrast or its own colours.
A typeface you pick yourself wins over the look's, in titles too.
On Android the start screen with the icon has Spore print's ground under every look; what follows has your look's.

On a device that had Agaric before looks came, the first start decides once: somebody who had picked a theme other than System keeps it in Plain, and everybody else gets Spore print.

In every look but Plain each journal day has a picture: in Spore print the print a mushroom leaves on paper, in a colour for each weekday, in Fly agaric the red cap with its warts, and in Foxfire a stand of thin mushrooms, which glow in dark.
The date draws it, so a day has the same one on every device.
It stands at the top right of the Day view, beside the notes where at least 140 px are free there, and behind the head of the tasks where they have a column; a phone shows a small one at the top.
A spore print is faint wherever text crosses it, the other two stand clear of text, and none is printed, read aloud or in the way of a click.

In the same looks an empty Trash, Agenda or Pages view shows a drawing over its words there: a basket, a mushroom under the moon, a young one with its roots.

## Accent

*Make it yours* › *Accent* recolours buttons, focus rings, icons, hovered and selected rows, links and block references.
*Theme default* keeps the theme's own; *Each space's own* takes the active space's colour, so switching space changes it; or pick emerald, blue, violet, amber, rose, slate or orange.
The colour is darkened on a light theme and lightened on a dark one until text in it reads.
The capture button, switches, overdue, due and done colours, callouts, highlights, the graph, and space and tag colours stay as they are.
When the system asks for more contrast, or a Windows contrast theme is on, the theme's own colours are used.

## Note typeface

*Make it yours* › *Note typeface* sets the face of your notes: note text, headings in notes, and page and day titles, wherever note text shows.
It offers Inter, Literata (a serif for long reading), Hyperlegible (letters that are hard to confuse) and System (your device's own font), each card a sample in its face.
Until you pick one, the look decides: Literata in Spore print and Inter in the others, with titles and headings in Bricolage Grotesque in Fly agaric.
Buttons, menus, chips and code keep theirs.
The faces ship inside the app, so nothing is downloaded.
Literata covers Latin, Greek and Cyrillic, Hyperlegible and Bricolage Grotesque Latin only; a letter a face lacks shows in Inter, then in your device's font.

## Code typeface

*Make it yours* › *Code typeface* sets the font of code wherever the app shows it: code blocks and inline code in both editing modes, *Edit as Markdown*, and the *Custom CSS* field.

- **System** (the default): your system's monospace font, on GNOME the one set there, read when Agaric starts.
- **JetBrains Mono**: ships inside the app, and covers Latin, Greek, Cyrillic and Vietnamese.
- **Other…** (not on Android, where you cannot install a font): type the name of a font installed on this device, and the card shows it as you type.

A font that is not installed, a letter a font lacks, and an empty name show in the system's monospace font.

## Note text size and headings

*Note text size* (Small, Medium, Large: 14, 16 or 18 px) sets the size of your notes' text.
Headings scale with it, and the first three levels stay larger than body text at every size; on a narrow window they step down a little.
Tables, code blocks and a block's chips (dates, priority, properties) are a step smaller than body text and scale with it too.
Block text shown in lists (the agenda, search results, references, history, trash, query results), embedded blocks and reference peeks scales the same way.
The rest of the interface, page names in the sidebar, tabs and breadcrumbs included, keeps its size: use *Zoom* for that.

*Zoom* (desktop only, 50% to 250%) scales the whole interface, sidebar, menus and dialogs included, and the layout reflows rather than magnifies.
`Ctrl+=`, `Ctrl+-` and `Ctrl+0` zoom in, out and back to 100% (rebindable), and a message says the new level, with *Reset* back to 100%.
Note text size applies on top of it.
Android has no Zoom, and the keys do nothing there; the text follows the text size in Android's settings, and fields and a block's chips grow with it.

## Right-to-left text

A block runs in the direction of its first strong letter, so an Arabic, Hebrew or Persian block sits on the right wherever it shows: in the editor, page mode, an embed, search results, references, the palette and the agenda.
Its list numbers and bullets, a quote's or callout's bar, a callout's icon and label, and a table's column order mirror with it; code stays left to right.
While you edit, in page mode and in Edit as Markdown, each paragraph or line runs in its own direction, so Arabic and English paragraphs in one block each sit on their own side.
A link or tag chip keeps its own direction, so an English page title at the start of a Hebrew block does not turn it left to right.
The task checkbox, the chips under the text, the gutter and the rest of the app stay left to right.
The arrow keys move the way they point: in a right-to-left block `←` moves towards its end and on into the next block.

## Printing

*Print…* in the page menu's *Export* submenu prints the open page alone on white paper: no sidebar, side pane, header, tabs, toolbars or gutter controls, on as many sheets as it needs (not on Android).
It prints on the light palette in the Plain look, whatever the theme and look, diagrams too, and prints the whole page in either editing mode: also what is folded, and the rows past a very long page's *Show more*.
What is there to press stays off the paper, and so do the references below the page.
A print started any other way keeps a diagram's colours as they are on screen.
The print dialog opens once what you have not scrolled to has loaded: pictures, text files, queries, diagrams, formulas and embeds. A message says so meanwhile, after ten seconds the dialog opens without what is still missing, and leaving the page calls the print off.
Bullets, ticked boxes, priorities, highlights, code and callouts keep their colours whether or not the print dialog prints backgrounds.
A heading stays on the sheet with what follows it, and an external link prints its address after its text.
Printing is checked on Linux only so far: on macOS and Windows the print dialog is untested, and a dark theme may print dark.

## Custom CSS

Settings › Appearance › *Custom CSS* takes a stylesheet of your own, applied after the app's own as you type, so your rule wins a tie.
The switch beside it turns it off without losing it, and the *Token reference* button under the field opens this page.
If a stylesheet hides the app, open `agaric://settings/safe-mode`: it turns the switch off and opens Settings › Appearance, with the stylesheet kept for you to fix.
That link does not work on Android yet ([agent-access.md](agent-access.md#agaric-deep-links)).
A remote `@import` or web font does not load (the app's content security policy blocks both); a font installed on the device, or embedded as a `data:` URL, does.

Override a token on `:root`, which beats every theme and look:

```css
:root {
  --background: oklch(0.97 0.02 85);
  --font-sans: 'Iowan Old Style', serif;
  --radius: 0.25rem;
}
```

To change one theme only, scope the rule to its class on `<html>`: `.dark` (also set with Solarized Dark, Dracula and One Dark Pro), `.theme-solarized-light`, `.theme-solarized-dark`, `.theme-dracula`, `.theme-one-dark-pro`; the light theme has no class.
A look is an attribute on `<html>` (`plain`, `spore`, `fly-agaric`, `foxfire`): `.dark[data-look='spore']` is Dark in Spore print alone, and `.dark` is Dark in every look.

### What is a promise

The tokens listed below are the compatibility promise: each is defined in every one of the six themes and in every look, and none is renamed or removed without a new version of this list and a note in the release.
Five follow another token until you set them: `--card-foreground`, `--popover-foreground` and `--sidebar-foreground` follow `--foreground`, `--secondary` follows `--muted`, and `--sidebar-accent-foreground` follows `--accent-foreground`.
So a sheet that sets `--foreground` for a ground of its own sets `--card`, `--popover` and `--sidebar` too, or their text loses its contrast.
Everything else can change in any release: selectors, class names, `data-*` attributes, the DOM structure, and any token not on the list.

### Token list, version 1

<!-- custom-css-tokens:start -->
Colour:

- `--background`, `--foreground`: the page ground and its text
- `--card`, `--card-foreground`: cards and settings panels
- `--popover`, `--popover-foreground`: menus, popovers and dialogs
- `--primary`, `--primary-foreground`: primary buttons
- `--secondary`, `--secondary-foreground`: secondary buttons
- `--muted`, `--muted-foreground`: quiet surfaces and secondary text
- `--accent`, `--accent-foreground`: hovered and selected rows
- `--destructive`, `--destructive-foreground`: delete and error
- `--brand`, `--brand-foreground`: the logo red, or Foxfire's mint, on the capture button, a switch that is on, and the graph's current page
- `--border`, `--input`, `--ring`: borders, input borders, focus rings
- `--sidebar`, `--sidebar-foreground`, `--sidebar-border`, `--sidebar-accent`, `--sidebar-accent-foreground`: the sidebar

Radius:

- `--radius`: the base corner radius every control and surface derives from

Typography:

- `--font-sans`: the interface font, and the note font while the note typeface is Inter
- `--font-mono`: code, whatever the code typeface is

Spacing:

- `--indent-width`: the indent per nesting level
- `--block-row-gap`: how far an indent guide reaches above its block
<!-- custom-css-tokens:end -->

Not offered: a file watched on disk, a theme gallery, a font of your own in *Note typeface* (name it in the stylesheet), syncing the stylesheet.
