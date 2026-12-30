# Session 5552 — Imports from other apps arrive as they were

The import half of #8056: what a Notion, Logseq or Apple Notes export lost or left as markup, and what the result of an import says.

- **Notion.** A page takes the name of its heading, since the file name is cut and has no `:` or `?`; not a heading with `[`, `]`, `|` or `#`, which no link can name. That moves the page's path, so links, relations and pictures are rewritten to where the pages import, not to where their files lie. A link whose first segment holds a `:` gets a `./`, or the backend reads it as a scheme. A relation becomes links in a new list property that takes pages, but only when every value under the key is one and each page is the only one of its title, since a link by title would lead to the other. A database's `.csv` link becomes a query block over its folder.
- **Logseq.** `logseq.order-list-type:: number` has two spellings. Under a bullet it becomes `listStyle:: ordered`; as the bullet's own first line it has to become `- 1.`, because a property a bullet opens with is its text. Only the real backend showed that.
- **Titles.** The backend drops a leading heading only when it is the whole page title, so the frontend writes the whole title there for a file in a folder. Not for our own export, and not when the mirror adopts a folder, where it would take the line out of the user's file.
- **Result.** It counts pages, View opens Pages after more than one, warnings name their file, Cancel says it was heard, and an import that brought nothing in is red.

Left out: undoing a whole import from its result (V10-06), which the review itself puts off; a page's history does it page by page.

Ran: the vitest files of the import, `src/lib/i18n` and `src/components/settings`; `import-export`, `import-formats` and `mirror-adopt` on the bridge. No Rust changed.
