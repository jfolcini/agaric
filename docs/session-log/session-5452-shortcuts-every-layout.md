# Session 5452 — Shortcuts work on every keyboard layout and are shown as they are

Issue #8041, in its order. The aim: a shortcut works on the keyboard in front of the user, and every place that names one names the keys that work there.

**Layouts.** A Russian or Greek keyboard sends its own letter as `key`, so `Ctrl+K` was `Ctrl+Л` and matched nothing; a French one sends `&` for `Ctrl+1`. The matcher now reads such a letter, and a digit key that types a symbol, from `code`; the AltGr characters of Windows, which arrive as `Ctrl+Alt`, stay characters. The editor's own keymap is ProseMirror's, which falls back on `keyCode`, and WebKitGTK sends 0 there for a letter of another script, or the code of the symbol for a shifted digit. Real key events from WebKitGTK showed that, not Chromium, where `keyCode` is right. The window fills it in before anyone else hears the key.

**While typing.** `Alt` with a digit switches the space from a caret, except on macOS, where Option types a character, and with the number pad, where Windows types an Alt code. `Ctrl+B` folds the sidebar from a plain field.

**Quick capture.** Wayland gives an application no system-wide key, so the window hears the chord as well and Settings says there that Agaric must be in front. The desktop portal for global shortcuts is left for later, as the issue says. The dialog says where the text goes.

**Words.** The keys stood inside translated strings. They are out of all five languages: a tooltip draws them with `ShortcutHint`, a sentence takes them from `shortcutText`. The one exception is the example page, whose text is compared across devices when the tour resumes: it says "Undo" and no key.

**Conflicts.** The four editor sections are one context, so a chord taken in another of them is flagged.

`e2e/keyboard-layouts.spec.ts` sends the keys as WebKitGTK does; run on `main`, each of its tests failed, as did the changed cases of `keyboard-collisions` and `space-hotkeys`. The review found the chords this first left out: `Ctrl+Shift+2` on a German, Spanish or Russian keyboard, `Ctrl+Alt+1` on a French one, and `n` and `j` / `k` in lists that compared `key` themselves. The table of layouts is `src/lib/__tests__/keyboard-layouts.test.ts`. The events of Windows and macOS are what those browsers are known to send, not measured. Component, hook and library vitest suites, clippy, and the Playwright specs of the touched areas were run; the whole lanes are CI's.
