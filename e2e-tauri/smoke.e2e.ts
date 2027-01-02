// ---------------------------------------------------------------------------
// Real-backend smoke test.
//
// Runs against the REAL Agaric binary in a WebKitWebView via tauri-driver, so
// every step here exercises the genuine Rust backend over real Tauri IPC — NOT
// the JS mock the Playwright `e2e/` suite uses. It is the lane's canary: if
// the app boots, the frontend renders, and a block created through the live
// backend takes typed text and renders committed, the harness itself is
// healthy. Nothing here re-reads the block from the backend, so it does not
// show that the text persisted.
//
// Selectors are deliberately resilient and reuse the app's real testids /
// accessible names (the same ones the Playwright specs and `e2e/helpers.ts`
// rely on): `[data-slot="sidebar"]`, the "Journal" nav button, the "Add block"
// action, `[data-testid="block-editor"]` (contenteditable, aria-label
// "Block editor"), and `[data-testid="block-static"]` committed rows (a
// non-focused block renders as StaticBlock; `sortable-block` is only a CSS
// class on the row wrapper, NOT a testid).
// ---------------------------------------------------------------------------

// `browser`, `$`, and `expect` are provided as globals by @wdio/globals at
// runtime (typed via @wdio/globals/types in tsconfig.wdio.json).

import { execFileSync } from 'node:child_process'

import {
  ACTION_TIMEOUT,
  NAV_TIMEOUT,
  blockStaticByMarker,
  caretToEnd,
  dismissWelcomeModalIfPresent,
  expectAbsent,
  importMarkdownPage,
  navigateTo,
  openJournalBlockEditor,
  openPageTitled,
  pageEntryTitled,
  runScopedMarker,
  typeMarkerVerified,
  typeVerified,
} from './helpers'
import { PAGE_MODE, chooseEditMode, pageModeBlocks, pageModeCaret } from './page-mode'
import { readEditors, readRows } from './screen-reader'

describe('Agaric real-backend smoke (#155) @boot @editor @journal @settings', () => {
  it('boots the app, renders the Journal, and round-trips a block through the live backend', async () => {
    // 1. The app auto-loads its frontend when the WebKitWebView starts (no
    //    navigation needed). Wait for the desktop sidebar to mount — the first
    //    proof the React tree booted (BootGate resolved) against the real
    //    backend. The default window is 1024px wide, above the md breakpoint,
    //    so the sidebar is visible.
    const sidebar = $('[data-slot="sidebar"]')
    await sidebar.waitForExist({ timeout: 60_000 })

    //    First boot shows the modal onboarding dialog (WelcomeModal.tsx) which
    //    aria-hides the app root and intercepts every click — dismiss it
    //    before interacting (live-run 30052635297 root cause).
    await dismissWelcomeModalIfPresent()

    // 2. The Journal nav button confirms the nav rendered. Resolve it with a
    //    subtree-scoped XPath (leading `.`, honoured by WDIO relative to the
    //    sidebar) matching the `<button>` whose label `<span>` is exactly
    //    "Journal" (AppSidebar.tsx renderNavItem). We deliberately do NOT use
    //    `aria/Journal`: WDIO's accessible-name selector matches document-wide
    //    and would also match a like-named heading or QuickAccessBar chip. This
    //    was the #155 first-live-run nav defect; see helpers.ts for the full
    //    rationale.
    const journalNav = sidebar.$('.//button[.//span[normalize-space(.)="Journal"]]')
    await journalNav.waitForDisplayed({ timeout: 60_000 })

    // 3. Add a block via the Journal daily view's first-block CTA. On a vault
    //    that already has today's page this is the "Add block" action
    //    (agenda.day.addBlock); on a VIRGIN vault (no page yet) it is the
    //    empty-state "Add your first block" CTA (journal.addFirstBlock) — both
    //    call the same handler and end with a mounted, focused roving editor.
    //    `openJournalBlockEditor` matches either and leaves the editor focused.
    await openJournalBlockEditor()

    // 4. Type a unique marker into the focused roving TipTap editor, verifying
    //    read-back so a dropped keystroke (the live WebKit editor drops
    //    characters under a janky first render) doesn't commit corrupt text and
    //    fail the marker assertion. Hyphenate so a dropped space can't merge
    //    words — the marker is still unique via the timestamp.
    // Collapse adjacent duplicate digits: WebKit deterministically coalesces
    // repeated keystrokes (run 30057838392: '22'->'2', '88'->'8'), so the typed
    // marker must contain no adjacent duplicate characters.
    const marker = `wdio-real-backend-smoke-${`${Date.now()}`.replace(/(.)\1+/g, '$1')}`
    await typeMarkerVerified(marker)

    // 5. Commit the block (Enter flushes and moves the roving editor to a fresh
    //    sibling), then Escape out of that new editor.
    await browser.keys(['Enter'])
    await browser.keys(['Escape'])

    // 6. Diagnostics probe (#155 harness hardening): before the strict marker
    //    assert, log how many editor vs. committed (static) block rows exist.
    //    This makes a failure at step 7 self-diagnosing — 0 static rows means
    //    the block never committed; a static row present but without our
    //    marker means "committed, text mismatch".
    //    `getElements()` resolves the lazy `$$` chain into a plain array, as
    //    `e2e-tauri/helpers.ts` does. WDIO types `$$` as a NON-thenable
    //    chainable whose `.length` is a `Promise<number>`, so `await $$(…)`
    //    is a typed no-op that leaves `.length` a promise on paper.
    const staticBlocks = await $$('[data-testid="block-static"]').getElements()
    const editorBlocks = await $$('[data-testid="block-editor"]').getElements()
    console.warn(
      `[smoke probe] block-static=${staticBlocks.length} block-editor=${editorBlocks.length} marker=${JSON.stringify(marker)}`,
    )

    // 7. Assert the block committed and rendered: a committed (non-focused)
    //    block renders as StaticBlock (`data-testid="block-static"`) now
    //    containing our marker text. The row renders from the frontend's
    //    store, not from a re-query, so this is not a persistence check.
    const persisted = $(`[data-testid="block-static"]*=${marker}`)
    await expect(persisted).toBeDisplayed()
  })

  it('marks a misspelt word in the editor, and only that (#8030)', async () => {
    // WebKitGTK checks no spelling until the app turns it on, and draws its marks outside the
    // DOM, so the red under the word is read from a picture. English is always among the
    // languages here, as the app is shown in it, and WebKitGTK's own package needs its dictionary.
    await openJournalBlockEditor()
    const EDITOR = '[data-testid="block-editor"] [contenteditable="true"]'
    const write = (text: string) =>
      typeVerified(EDITOR, text, (selector) => $(selector).getText(), 'the checked words')
    const redPixels = async () => {
      const png = await browser.takeElementScreenshot(await $(EDITOR).elementId)
      return await browser.execute(async (data: string) => {
        const image = new Image()
        image.src = `data:image/png;base64,${data}`
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        const context = canvas.getContext('2d')
        if (context === null) return -1
        context.drawImage(image, 0, 0)
        const { data: rgba } = context.getImageData(0, 0, image.width, image.height)
        let red = 0
        for (let i = 0; i < rgba.length; i += 4) {
          const [r = 0, g = 0, b = 0] = rgba.subarray(i, i + 3)
          if (r - Math.max(g, b) > 80) red += 1
        }
        return red
      }, png)
    }

    await write('these words are right')
    expect(await redPixels()).toBe(0)
    await browser.keys(['Control', 'a'])
    await browser.keys(['Delete'])
    await write('one wrnog word')
    await browser.waitUntil(async () => (await redPixels()) > 10, {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the misspelt word was never marked',
    })
  })

  it('sets an Arabic line at the right, where its bullet is', async () => {
    const title = runScopedMarker('rtl')
    await importMarkdownPage(title, '- مرحبا بالعالم\n')
    await openPageTitled(title)
    const line = $('[data-testid="block-static"]')
    await line.waitForDisplayed({ timeout: ACTION_TIMEOUT })
    const room = await browser.execute(() => {
      const block = document.querySelector('[data-testid="block-static"]') as Element
      const text = document.createRange()
      text.selectNodeContents(block)
      const { left, right } = block.getBoundingClientRect()
      const words = text.getBoundingClientRect()
      return { left: words.left - left, right: right - words.right }
    })
    expect(room.right).toBeLessThan(20)
    expect(room.left).toBeGreaterThan(100)
  })

  // WebKit lays the rows out as nothing while a stylesheet arrives, which KaTeX's does with the
  // first formula after a start; Chromium does not. No test before this one may draw a formula.
  it('keeps the rows on screen drawn as the first formula’s stylesheet arrives (#8058)', async () => {
    const title = runScopedMarker('formula')
    const lines = Array.from({ length: 24 }, (_, i) => `- line ${i} has $x^2$ in it\n`)
    await importMarkdownPage(title, lines.join(''))
    await navigateTo('Pages')
    await pageEntryTitled(title).waitForClickable({ timeout: NAV_TIMEOUT })
    // In one script that never asks for the layout until the end: asked for it, as every wait of
    // WebDriver does, WebKit lays the rows out in full.
    const seen = await browser.execute(async (name: string) => {
      const emptied = new Set<string | undefined>()
      new MutationObserver(() => {
        for (const row of document.querySelectorAll<HTMLElement>('[data-placeholder]')) {
          emptied.add(row.dataset['blockId'])
        }
      }).observe(document.body, { subtree: true, childList: true, attributes: true })
      const hasSheet = () =>
        [...document.styleSheets].some(({ href }) => href?.includes('KatexMath') === true)
      const before = hasSheet()
      document.querySelector<HTMLElement>(`span[data-page-title="${name}"]`)?.click()
      const givenUp = Date.now() + 20_000
      while (!hasSheet() && Date.now() < givenUp) await new Promise((done) => setTimeout(done, 20))
      for (let frame = 0; frame < 3; frame += 1) await new Promise(requestAnimationFrame)
      const rows = [...document.querySelectorAll<HTMLElement>('[data-block-id]')]
      const onScreen = rows.filter((row) => row.getBoundingClientRect().top < innerHeight)
      return {
        before,
        after: hasSheet(),
        emptied: onScreen.filter((row) => emptied.has(row.dataset['blockId'])).length,
      }
    }, title)
    expect(seen).toEqual({ before: false, after: true, emptied: 0 })
  })

  // Over the sidebar WebKit takes the next text it may select, the top bar's; Chromium does not.
  it('keeps a highlight dragged into the sidebar in the notes', async () => {
    const lines = Array.from({ length: 40 }, (_, n) => runScopedMarker(`wdio-drag-${n}`))
    const [above, pressed] = lines.slice(19) as [string, string]
    const title = runScopedMarker('wdio-drag-page')
    await importMarkdownPage(title, lines.map((line) => `- ${line}\n`).join(''))
    await openPageTitled(title)
    await blockStaticByMarker(pressed).waitForExist({ timeout: NAV_TIMEOUT })
    const at = (marker: string) =>
      browser.execute((words: string) => {
        const text = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (text.nextNode()) if (text.currentNode.textContent === words) break
        const range = document.createRange()
        range.setStart(text.currentNode, 5)
        range.setEnd(text.currentNode, 6)
        const { left, top, height } = range.getBoundingClientRect()
        return { x: Math.round(left), y: Math.round(top + height / 2) }
      }, marker)
    const highlighted = () =>
      browser.execute(() => (getSelection()?.toString() ?? '').split(/\s+/).filter(Boolean))

    // At the top bar's height the page's lines go under the bar, and WebKit scrolls by itself.
    for (const overTheBar of [false, true]) {
      await blockStaticByMarker(pressed).scrollIntoView({ block: 'center' })
      const from = await at(pressed)
      const y = overTheBar ? 10 : (await at(above)).y
      await browser
        .action('pointer')
        .move({ ...from, origin: 'viewport' })
        .down()
        .move({ x: from.x - 30, y: from.y, origin: 'viewport', duration: 100 })
        .move({ x: 60, y, origin: 'viewport', duration: 200 })
        .pause(300)
        .up()
        .perform()
      if (overTheBar) {
        const endsInARow = await browser.execute(() => {
          const node = getSelection()?.focusNode
          const end = node instanceof Element ? node : node?.parentElement
          return Boolean(end?.closest('li[data-block-id]'))
        })
        expect(endsInARow).toBe(true)
      } else {
        expect(await highlighted()).toEqual([above, pressed.slice(0, 5)])
      }
      await browser.keys(['Escape'])
    }
  })

  // Over the icon WebKit gives the start of the line for the place under the pointer; Chromium does not.
  it('keeps the caret at a link as an arrow or Page Down takes it over the link’s icon (#8309)', async () => {
    const shop = runScopedMarker('wdio-shop')
    await importMarkdownPage(shop, '---\nicon: 🛒\n---\n- aisle\n')
    const title = runScopedMarker('wdio-icon-page')
    const twoLines = `- plain text longer than the start of the next\n- See the [[${shop}]] for it\n`
    await importMarkdownPage(title, twoLines + twoLines)
    await openPageTitled(title)
    await $('.block-link-chip[data-icon]').waitForDisplayed({ timeout: ACTION_TIMEOUT })
    // With nothing to scroll, Page Down goes to the last line.
    for (const [from, key, to] of [
      [0, 'ArrowDown', 1],
      [2, 'ArrowUp', 1],
      [0, 'PageDown', 3],
    ] as const) {
      const over = await browser.execute(
        (at: number, linked: number) => {
          const lines = document.querySelectorAll('[data-testid="block-static"]')
          const line = lines[at]?.getBoundingClientRect()
          const icon = lines[linked]?.querySelector('[data-icon]')?.getBoundingClientRect()
          if (icon === undefined || line === undefined) throw new Error('no such line')
          return { x: Math.round(icon.left + 8), y: Math.round(line.top + line.height / 2) }
        },
        from,
        to,
      )
      await browser
        .action('pointer')
        .move({ ...over, origin: 'viewport' })
        .down()
        .up()
        .perform()
      await $('[data-testid="block-editor"]').waitForDisplayed({ timeout: ACTION_TIMEOUT })
      await browser.keys([key])
      await $('[data-testid="block-editor"] .block-link-chip').waitForExist({
        timeout: ACTION_TIMEOUT,
      })
      await browser.keys(['x'])
      await browser.keys(['Escape'])
      await expectAbsent('[data-testid="block-editor"]', 'the editor')
    }
    const linked = $$('[data-testid="block-static"]:has(.block-link-chip)')
    await expect(linked[0]).toHaveText(`•See the xx${shop} for it`)
    await expect(linked[1]).toHaveText(`•See the x${shop} for it`)
  })

  it('draws no frame round the pane when a key scrolls it', async () => {
    await browser.execute(() => document.getElementById('main-content')?.focus())
    await browser.keys(['PageDown'])
    const pane = await browser.execute(() => {
      const el = document.getElementById('main-content')
      return {
        focused: document.activeElement === el,
        // WebKit counts the key as keyboard focus, so a ring would show.
        byKeyboard: el?.matches(':focus-visible'),
        outline: el && getComputedStyle(el).outlineStyle,
      }
    })
    expect(pane).toEqual({ focused: true, byKeyboard: true, outline: 'none' })
  })

  // WebKit drops an animation's whole `transform` over one value in it that it cannot read, and
  // Chromium reads it, so only here can a panel stand still while it opens and closes.
  it('slides the shortcut list in from the window’s edge, and back out', async () => {
    const SHEET = '[data-slot="sheet-content"]'
    await browser.execute((selector: string) => {
      // Held until this test seeks it, so how fast the machine is does not matter.
      const held = new CSSStyleSheet()
      held.replaceSync(`${selector} { animation-play-state: paused }`)
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, held]
      ;(document.activeElement as HTMLElement | null)?.blur()
    }, SHEET)
    // How many of its own widths right of its place the sheet is drawn, at both ends of `name`.
    const ends = (name: string) =>
      browser.waitUntil(
        () =>
          browser.execute(
            (selector: string, wanted: string) => {
              const sheet = document.querySelector<HTMLElement>(selector)
              const slide = sheet
                ?.getAnimations()
                .find((a) => (a as CSSAnimation).animationName === wanted)
              if (!sheet || !slide) return false
              const away = () => {
                const moved = sheet.getBoundingClientRect().left - sheet.offsetLeft
                return Math.abs(Math.round(moved / sheet.offsetWidth))
              }
              slide.currentTime = 0
              const first = away()
              slide.finish()
              return [first, away()]
            },
            SHEET,
            name,
          ),
        { timeout: ACTION_TIMEOUT, timeoutMsg: `the shortcut list never played \`${name}\`` },
      )

    try {
      await browser.keys('?')
      const opening = await ends('enter')
      await browser.keys(['Escape'])
      const closing = await ends('exit')
      await expectAbsent(SHEET, 'the shortcut list')
      expect({ opening, closing }).toEqual({ opening: [1, 0], closing: [0, 1] })
    } finally {
      // Left in place, it would hold every sheet the later tests open.
      await browser.execute(() => {
        document.adoptedStyleSheets = document.adoptedStyleSheets.slice(0, -1)
      })
    }
  })

  // WebKitGTK's own scrollbar lies over the lower two thirds of the row.
  it('takes a click on the last row of a table wider than the page, closed and open', async () => {
    const title = runScopedMarker('table')
    const row = (cell: string) => `| ${Array.from({ length: 12 }, () => cell).join(' | ')} |\n`
    await importMarkdownPage(
      title,
      `- ${row('a wide column')}  |${' --- |'.repeat(12)}\n  ${row('first')}  ${row('last')}`,
    )
    await openPageTitled(title)
    await $('[data-testid="rich-table"]').waitForDisplayed({ timeout: ACTION_TIMEOUT })
    const clickLow = async (box: string, column: number) => {
      const at = await browser.execute(
        (selector: string, n: number) => {
          const cell = document.querySelector(`${selector} tbody tr:last-child > :nth-child(${n})`)
          const { left, bottom } = (cell as Element).getBoundingClientRect()
          return { x: Math.round(left + 20), y: Math.round(bottom - 6) }
        },
        box,
        column,
      )
      // Over the row first: the bar shows, and takes the press, once the pointer moves there.
      const above = { x: at.x, y: at.y - 4 }
      await browser.action('pointer').move(above).move(at).pause(300).down().up().perform()
    }

    // WebKit first gives a block that opens or closes its height without the scrollbar.
    const barHasRoom = (selector: string) =>
      browser.waitUntil(
        () =>
          browser.execute((sel: string) => {
            const box = document.querySelector(sel)
            const block = box?.closest('[data-block-id]')
            return (
              box != null &&
              block != null &&
              box.getBoundingClientRect().bottom <= block.getBoundingClientRect().bottom
            )
          }, selector),
        {
          timeout: ACTION_TIMEOUT,
          timeoutMsg: `the scrollbar of ${selector} lies over the next block`,
        },
      )

    await clickLow('.markdown-table', 2)
    const open = '[data-testid="block-editor"] .tableWrapper'
    await $(open).waitForDisplayed({
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the click on the last row did not open the block',
    })
    await barHasRoom(open)
    await clickLow(open, 3)
    await browser.waitUntil(
      () =>
        browser.execute((selector: string) => {
          const cell = document.querySelector(`${selector} tr:last-child > :nth-child(3)`)
          return cell?.contains(getSelection()?.focusNode ?? null) === true
        }, open),
      { timeout: ACTION_TIMEOUT, timeoutMsg: 'the click did not reach the last row’s third cell' },
    )
    await browser.keys(['Escape'])
    await expectAbsent(open, 'the open table')
    await barHasRoom('.markdown-table')
  })

  // A line outside the row it asked about ended the page's process: above the first row while that
  // is written, below any row at its end.
  it('tells a screen reader of lines within the row it asks about (#8272)', async () => {
    const marker = runScopedMarker('spoken')
    // In capitals, which the marker has none of: it can end in any small letters.
    await importMarkdownPage(marker, `- AB\n- ${marker}\n- LAST\n`)
    await openPageTitled(marker)
    await blockStaticByMarker(marker).waitForClickable({ timeout: ACTION_TIMEOUT })
    await $('[data-testid="block-static"]').click()
    await $('[data-testid="block-editor"]').waitForDisplayed({ timeout: ACTION_TIMEOUT })

    // The row being written ends with its editor's spare line (`spare-text.ts`), an image here.
    const rows = () => readRows().filter(({ text }) => /(AB|LAST)\n(\uFFFC\n)?$/.test(text))
    // WebKit draws its accessibility tree up after the first question.
    await browser.waitUntil(() => Promise.resolve(rows().length === 2), {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the rows never reached the accessibility tree',
    })
    for (const row of rows()) {
      const { length } = row.text
      expect(row.lineAt(0)).toEqual({ start: expect.any(Number), end: length })
      expect(row.lineAt(length)).toEqual({ start: length, end: length })
    }
    await browser.keys(['Escape'])
  })

  // To WebKit the caret's place counts the editor's buttons and pictures as characters, which its
  // text has none for: with a character outside Latin-1 in it, a place past the text's end ended
  // the page's process.
  it('keeps the page for a screen reader as the caret passes pictures and controls (#8272)', async () => {
    const write = async (read: () => Promise<string | undefined>) => {
      await browser.keys(['!'])
      await browser.waitUntil(async () => (await read())?.includes('!'), {
        timeout: ACTION_TIMEOUT,
        timeoutMsg: 'the line took no text',
      })
      // The last place a reader can ask about: outside the editor, it ended the process as well.
      for (const editor of readEditors()) editor.lineAt(editor.text.length)
    }
    const pictures = runScopedMarker('pictures')
    await importMarkdownPage(pictures, '- рис ![a](a.png) ![b](b.png)\n')
    await openPageTitled(pictures)
    await $('[data-testid="block-static"]').waitForClickable({ timeout: ACTION_TIMEOUT })
    await browser.waitUntil(() => Promise.resolve(readRows().length > 0), {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the rows never reached the accessibility tree',
    })
    await $('[data-testid="block-static"]').click()
    await $('[data-testid="block-editor"]').waitForDisplayed({ timeout: ACTION_TIMEOUT })
    await caretToEnd()
    await write(() => $('[data-testid="block-editor"]').getText())

    const tasks = runScopedMarker('tasks')
    await importMarkdownPage(tasks, '- [ ] дело\n'.repeat(8))
    await openPageTitled(tasks)
    await chooseEditMode('Page')
    await $(`${PAGE_MODE} [data-testid="task-marker"]`).waitForDisplayed({
      timeout: ACTION_TIMEOUT,
    })
    await pageModeCaret(7, 'end')
    await write(async () => (await pageModeBlocks())[7]?.text)
    await chooseEditMode('Blocks')

    // What keeps the page must move neither the words nor the text's end.
    const plain = runScopedMarker('plain')
    await importMarkdownPage(plain, 'раз\n\nдва\n\nтри\n')
    await openPageTitled(plain)
    await chooseEditMode('Page')
    await pageModeCaret(0, 1)
    await browser.keys(['Control', 'End'])
    await browser.waitUntil(
      () =>
        Promise.resolve(
          readEditors().some((editor) => {
            if (editor.caret < 0) return false
            const { start, end } = editor.lineAt(editor.caret)
            return editor.text.slice(start, end).trim() === 'три'
          }),
        ),
      { timeout: ACTION_TIMEOUT, timeoutMsg: 'the last line was not read at the caret' },
    )
    await write(async () => (await pageModeBlocks())[2]?.text)
    expect((await pageModeBlocks()).map(({ text }) => text)).toEqual(['раз', 'два', 'три!'])
    await chooseEditMode('Blocks')
  })

  it('closes a tooltip as the pointer leaves the window sideways from its trigger', async () => {
    const xdotool = (...args: string[]) =>
      execFileSync('xdotool', args, { encoding: 'utf8' }).trim()
    const app = xdotool('getactivewindow')
    xdotool('windowmove', '--sync', app, '100', '60')
    const { x, y } = await browser.execute(() => {
      const box = document.querySelector('[aria-label="Switch space"]') as Element
      const { left, top } = box.getBoundingClientRect()
      return { x: Math.round(left) + 4, y: Math.round(top) + 8 }
    })
    const tooltip = () =>
      browser.execute(
        () => document.querySelector('[data-slot="tooltip-content"]')?.textContent ?? null,
      )
    xdotool('mousemove', '--window', app, String(x + 40), String(y))
    xdotool('mousemove', '--window', app, String(x), String(y))
    await browser.waitUntil(async () => (await tooltip()) !== null, {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the space switcher never showed its tooltip',
    })
    xdotool('mousemove', '--window', app, '--', '-60', String(y))
    await browser.waitUntil(async () => (await tooltip()) === null, {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the tooltip stayed with the pointer outside the window',
    })
  })
})
