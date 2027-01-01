# Session 5663 — A word from a Linux input method over highlighted blocks

Issue #8274: on Linux a Korean or Japanese word typed over text highlighted across blocks was lost, and the blocks' rows went empty until the page was opened anew.

wry turns WebKitGTK's inline text for input methods off, so a word comes whole, with no `compositionstart`: a `deleteCompositionText` whose `beforeinput` is not cancelable, `insertFromComposition`, then `compositionend` with the word. `composeOverHighlight` cancels every `beforeinput` outside its box, which did nothing to the first and refused the second.

What holds WebKit back is text it may not edit. On a `beforeinput` that cannot be canceled the host stops being editable, before WebKit deletes; WebKit then writes nothing, sends no `insertFromComposition`, and still sends `compositionend` with the word, which replaces the highlight.

Korean needed a second change. One key ends a syllable and starts the next, so 한글 is half typed when 한 arrives. The `host.blur()` in `stop` ended the input method's syllable, and the block read `한ㅡㄹ`. It is gone: the host loses the focus by itself once it is not editable, and that does not reset the input method, however late the editor takes the focus.

Traps:

- No spec can show the Korean half, as CI has no input method.
- In the container the engine has to be set before the app starts, and the first key goes to the welcome dialog.
- `/usr/bin/python3` is 3.11 there and `gi` is built for 3.12, for anyone logging events in a bare `WebKit2.WebView` (`get_input_method_context().set_enable_preedit(False)` is wry's setting).

Red: `just e2e-bridge e2e/copy-blocks.spec.ts -g "composed unseen|a composition given up"` on the old `highlight-type.ts`. "a word composed unseen" finds no editor (`toBeFocused`, element not found), and "a composition given up" reads `thre` where the highlight was.

By hand, in the built app under IBus: `ibus-kkc` にほん, and Esc then に; `ibus-hangul` 한글 and, at 45 ms a key, 한글은 한국어; a dead key (é); a plain letter. The word and the highlight's removal are one undo step. Letters typed after it are a step of their own, as they are after a plain letter.

Ran: `just check-fe`, and `e2e/copy-blocks.spec.ts` on the bridge.
