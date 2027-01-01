# Session 5664 — the line stays open when you come back from another app

On Android, coming back from another app closed the line being written in (#8275). `useLeaveFieldWithKeyboard` takes the focus off a field when the page grows by a keyboard's height. Leaving the app puts the keyboard away too, so the page comes back that much taller. The hook now measures anew on `visibilitychange`.

What a throwaway branch recorded on an Android 16 emulator (WebView 133), with a copy of the new hook put into an older build, leaving for the home screen, another app, the share sheet or a permission dialog, and with the screen's height changed meanwhile:

- At `visibilitychange` to `visible`, `innerHeight` already is the new height. Its `resize` comes 20 to 1000 ms later. So measuring at `visible` is enough, and no time limit is needed. The keyboard, where Android opens it again, is a second `resize`, and Back after that still takes the focus off the field.
- With the screen turned off and on, and with the notification shade, the height does not change.
- In split screen the page stays visible while the other app has the focus. In the upper half the keyboard does not cover it, and in the lower half Android moves the window up. The height changes by 48 px at most there, under the hook's 120, so the field keeps the focus.

A build with the fix itself then ran on the same emulator: home and back by the icon and by the recent apps, another app, the screen off, a return within a second and the share sheet in the outline, and home and back in Page mode and in the search sheet. Each time the field kept the focus, and Back took it off afterwards. In the outline and Page mode the next letter was seen to land in the line. Split screen and the changed height ran with the copy only.

**Trap:** `document.hasFocus()` stays `true` in this web view while another app has the focus, in split screen too. It is no sign of the app being away.

The other places that hear of the keyboard or the focus need no change: `use-sheet-pull.ts` reads only the finger, `useEditorBlur.ts` acts on a blur that no longer comes, and `MainActivity.kt` only pads by the keyboard's inset.

Red before the fix, green after:

- `npx vitest run src/hooks/__tests__/useTyping.test.tsx`: "stays in the field as the app comes back, until the keyboard is put away" (`Expected element with focus: <input />`, received `<body>`).
- `PW_PORT=5275 npx playwright test e2e/phone-keyboard-pan.spec.ts -g "coming back"`: the three tests, for the outline (the editor is not found), Page mode (`first` without `, second`) and the search sheet's field (`mush`, not `mushroom`).

The spec plays the recorded order: the viewport grows, and the page becomes visible just before the app hears the `resize`.

The related vitest files ran, and the specs for phones that resize or hide the page on the mock.
