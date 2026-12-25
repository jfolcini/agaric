# Session 5285 — npm overrides follow the direct dependency

Dependabot's `minor-and-patch` npm group failed every run with `EOVERRIDE`: `overrides` pinned `highlight.js` and `markdown-it` to the same ranges as their direct dependencies, so npm refused any bump of the direct one ("Override for highlight.js@11.13.0 conflicts with direct dependency").

Both overrides now read `$highlight.js` and `$markdown-it`, which npm resolves to the direct spec; they still lift the transitive copies (lowlight asks `~11.11.0`), and the lock does not change. The cheerio and katex overrides already used this form.

Ran: `npx npm@12.2.3 install highlight.js@11.13.0 --package-lock-only --dry-run` errors with `EOVERRIDE` on the old `package.json` and passes on the new one; `npm install --package-lock-only` leaves `package-lock.json` untouched.
