# Editor architecture

- **Single roving editor — but one `Editor` per mounted `BlockTree`** (`AGENTS.md` invariant 4).
  All other blocks render via `StaticBlock` → `RichContentRenderer`.
  Focus changes unmount the editor from the previous block (after persisting markdown) and mount it in the new one.
  App-level code gets the live editor from `src/editor/active-editor.ts`, never from a module-level slot filled at mount.
- **At rest and edited, a block looks the same.**
  What `StaticBlock` draws and the editor does not (an icon, a picture, a line break) moves the text under the pointer when the block opens: draw it in both (`chips.css` for the editor's link icons), or beside both, as `BlockAttachments` is in `EditableBlock`.
- **Typed text stays through an async lookup.**
  A picker that awaits IPC leaves the typed text in the block and replaces it with the token once the lookup answers (`resolveAndInsertPickerToken`), so a block left meanwhile saves what was typed.
- **`flushSync` on blur-to-save.**
  When `handleBlur` calls `edit()` or `splitBlock()`, the store update must complete before the editor unmounts.
  Wrap in `flushSync()`.
- **Re-entrancy refs.**
  `handleDeleteBlock`, `handleMergeWithPrev`, and other async block handlers can be triggered twice (double-click, autorepeat `Backspace`).
  Use a `useRef(false)` set inside `try`, cleared in `finally`.
- **Suggestion-popup keyboard passthrough.**
  When a picker popup is visible, the block-keyboard capture-phase listener must defer `Enter` / `Tab` / `Escape` / `Backspace` to the suggestion plugin.
  Check `isSuggestionPopupVisible()` first.
- **Capture-phase listener attaches on `editor.view.dom.parentElement`.**
  Not the editor itself — ProseMirror needs the events first for split / merge / indent behaviour.
