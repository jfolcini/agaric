// ---------------------------------------------------------------------------
// Real-backend block copy and paste through the system clipboard (#5140
// Phase 3b).
//
// Copy used to serialise the selection in TS, one block per line, and paste
// split the text on every newline: a two-line code block came back as a row
// per line, and a pasted copy lost its task state. Copy is now the backend's
// render (`get_blocks_source`) and paste its parse (`paste_blocks`), so a TODO
// parent keeps its state and its child, and a code block stays ONE block. The
// chords run both clipboard plugin calls, `write_html` and `read_text`, each
// granted by the capability file. The
// Playwright twin (`e2e/block-paste-outline.spec.ts`) runs against the mock.
//
// What WebKitGTK keeps from the page of a paste (`src/lib/gtk-clipboard.ts`) needs the real GTK
// clipboard: a middle click's text, and the files or the picture another program copied.
//
// The other plugin and capability paths share this boot:
// - The bug report: its integrity section, the
//   body copied verbatim through the clipboard plugin, and the ZIP with the log
//   files, which is bytes on disk. The App health counters and the integrity
//   check's rebuild of a seeded vault are `e2e/app-health.spec.ts`, on the bridge.
// - The opener plugin in an AppImage: an AppImage's launchers point
//   `LD_LIBRARY_PATH` and more into the bundle, and a program the app starts
//   inherits them, so on a host with a newer GLib `gio` and `flatpak` load the
//   bundle's libraries and exit before the browser opens. The AppImage ships
//   `src-tauri/scripts/appimage-xdg-open.sh` as its first `xdg-open` on PATH,
//   which strips the bundle before running the host's. wdio.conf.ts starts this
//   file's app the way an AppImage would, with that wrapper and a stand-in host
//   `xdg-open` behind it that records what it receives
//   (`SPECS_IN_AN_APPIMAGE_ENV`). A link or the data folder the opener opens
//   must reach the host's launcher with the app's environment minus the bundle.
//
// Globals (`$`, `$$`, `browser`, `expect`) come from @wdio/globals — see
// helpers.ts.
// ---------------------------------------------------------------------------

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import JSZip from 'jszip'

import type { AttachmentRow } from '../src/lib/bindings'
import {
  ACTION_TIMEOUT,
  NAV_TIMEOUT,
  appEnvironment,
  appVaultDir,
  blockStaticByMarker,
  clickUncovered,
  clipboardText,
  ctrlClick,
  dismissToasts,
  enterBlankSibling,
  invoke,
  navigateTo,
  openDataTab,
  openNewPage,
  openPageTitled,
  openSettingsTab,
  reopenPageByTitle,
  runScopedMarker,
  takeDownload,
  typeMarkerVerified,
  waitForAppReady,
  waitForToast,
} from './helpers'
import { chooseEditMode, pageModeCaret } from './page-mode'

const PARENT = runScopedMarker('wdio-clip-parent')
const CHILD = runScopedMarker('wdio-clip-kid')
const FIRST = runScopedMarker('wdio-clip-codeone')
const SECOND = runScopedMarker('wdio-clip-codetwo')
const OUTER = runScopedMarker('wdio-clip-outer')
const INNER = runScopedMarker('wdio-clip-inner')
const EDITOR = '[data-testid="block-editor"] [contenteditable="true"]'
/** The width of `copyPicture`'s picture. */
const PICTURE_WIDTH = 128

const RESULT = 'output[aria-label="Integrity check result"]'
const PREVIEW = '[data-testid="bug-report-preview"]'

const TOKEN_REFERENCE_URL =
  'https://github.com/jfolcini/agaric/blob/main/docs/features/appearance.md#custom-css'

interface Launch {
  target: string
  ldLibraryPath: string
  appDir: string
}

interface RowShape {
  marker: string | null
  level: string | null
  task: string | null
  code: boolean
  both: boolean
}

/**
 * Every block row in document order, as the marker it holds, its outline
 * level, its task label and whether it renders a code block with both lines.
 * Rows are `sortable-block`, which a block keeps whether it renders static or
 * holds the editor; a code block is a `pre` either way.
 */
function rowShapes(): Promise<RowShape[]> {
  return browser.execute(
    (markers: string[], first: string, second: string) =>
      Array.from(document.querySelectorAll('[data-testid="sortable-block"]')).map((row) => {
        const item = row.closest('li[aria-level]')
        const text = row.textContent ?? ''
        return {
          marker: markers.find((m) => text.includes(m)) ?? null,
          level: item?.getAttribute('aria-level') ?? null,
          task:
            item?.querySelector('[data-testid="task-marker"]')?.getAttribute('aria-label') ?? null,
          code: row.querySelector('pre') !== null,
          both: text.includes(first) && text.includes(second),
        }
      }),
    [PARENT, CHILD, FIRST],
    FIRST,
    SECOND,
  )
}

/**
 * Wait until the editor sits in an EMPTY block at outline `level`: an indent
 * or dedent has landed on the blank block Enter opened.
 */
async function waitForEmptyEditorAt(level: string, what: string): Promise<void> {
  await browser.waitUntil(
    () =>
      browser
        .execute(() => {
          const editor = document.querySelector('[data-testid="block-editor"]')
          if (editor?.querySelector('p.is-editor-empty') == null) return null
          return editor.closest('li[aria-level]')?.getAttribute('aria-level') ?? null
        })
        .then((seen) => seen === level),
    { timeout: ACTION_TIMEOUT, timeoutMsg: what },
  )
}

/** The system clipboard's HTML, as a paste into the editor reads it. The paste itself is held back. */
async function systemClipboardHtml(): Promise<string> {
  await browser.execute(() => {
    document.body.dataset['pastedHtml'] = ''
    window.addEventListener(
      'paste',
      (event) => {
        document.body.dataset['pastedHtml'] = event.clipboardData?.getData('text/html') || 'none'
        event.preventDefault()
        event.stopImmediatePropagation()
      },
      { capture: true, once: true },
    )
  })
  await browser.keys(['Control', 'v'])
  let html = ''
  await browser.waitUntil(
    async () => {
      html = await browser.execute(() => document.body.dataset['pastedHtml'] ?? '')
      return html !== ''
    },
    { timeout: ACTION_TIMEOUT, timeoutMsg: 'Ctrl+V never fired a paste event' },
  )
  return html
}

/** Leave the page editor and come back, so the rows are the backend's. */
async function reopenTheNewPage(): Promise<void> {
  await navigateTo('Journal')
  await reopenPageByTitle('Untitled')
  await $(`[data-testid="sortable-block"]*=${PARENT}`).waitForDisplayed({ timeout: NAV_TIMEOUT })
}

/** Settings › App health, freshly mounted when the caller came from another view. */
async function openAppHealth(): Promise<void> {
  await navigateTo('Settings')
  const tab = $('#settings-tab-status')
  await tab.waitForClickable({ timeout: NAV_TIMEOUT })
  await tab.click()
  await $('[data-testid="settings-panel-status"]').waitForDisplayed({ timeout: NAV_TIMEOUT })
}

/**
 * Press Run check on a freshly mounted App health tab and wait for the clean
 * answer; resolves to the number of blocks it checked.
 */
async function runIntegrityCheck(): Promise<number> {
  const result = $(RESULT)
  await result.waitForExist({ timeout: NAV_TIMEOUT })
  expect(await result.getText()).toBe('')
  const run = $('[data-testid="integrity-run-button"]')
  await run.waitForClickable({ timeout: ACTION_TIMEOUT })
  await run.click()
  let text = ''
  await browser
    .waitUntil(
      async () => {
        text = await result.getText()
        return text !== ''
      },
      { timeout: ACTION_TIMEOUT },
    )
    .catch(() => {
      throw new Error('the integrity check never reported')
    })
  expect(text).toContain('Everything is in order')
  const match = /Checked (\d+) blocks?\./.exec(text)
  if (match === null) throw new Error(`the integrity result names no block count: ${text}`)
  return Number(match[1])
}

function launches(): Launch[] {
  const record = path.join(appVaultDir(), 'launches.txt')
  if (!existsSync(record)) return []
  return readFileSync(record, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [target = '', ldLibraryPath = '', appDir = ''] = line.split('\t')
      return { target, ldLibraryPath, appDir }
    })
}

async function launchOf(isTarget: (target: string) => boolean, what: string): Promise<Launch> {
  let launch: Launch | undefined
  await browser.waitUntil(
    () => {
      launch = launches().find((l) => isTarget(l.target))
      return launch !== undefined
    },
    { timeout: NAV_TIMEOUT, timeoutMsg: `the launcher was never started for ${what}` },
  )
  return launch as Launch
}

/**
 * The `LD_LIBRARY_PATH` the launcher should get: the app's own, which must
 * start in the bundle or this spec proves nothing, minus the bundle's entries.
 */
function hostLibraryPath(): string {
  const env = appEnvironment()
  const bundle = `${env.get('APPDIR') ?? '<no APPDIR>'}/`
  const entries = (env.get('LD_LIBRARY_PATH') ?? '').split(':')
  expect(entries[0]?.startsWith(bundle)).toBe(true)
  const host = entries.filter((entry) => entry !== '' && !entry.startsWith(bundle))
  expect(host.length).toBeGreaterThan(0)
  return host.join(':')
}

/** Put `data` on the system clipboard as another program's copy: a field's, whose `copy` writes it. */
async function copyFromField(data: Record<string, string>): Promise<void> {
  await browser.execute((copied: Record<string, string>) => {
    const field = document.createElement('textarea')
    field.id = 'other-copy'
    field.value = 'x'
    field.addEventListener('copy', (e) => {
      e.preventDefault()
      for (const [type, value] of Object.entries(copied)) e.clipboardData?.setData(type, value)
      field.dataset['copied'] = 'true'
    })
    document.body.append(field)
    field.focus()
    field.select()
  }, data)
  await browser.keys(['Control', 'c'])
  await $('#other-copy[data-copied]').waitForExist({ timeout: ACTION_TIMEOUT })
  await browser.execute(() => document.getElementById('other-copy')?.remove())
}

/**
 * Copy `data` as another program does, as `type` and nothing else, until it is pasted `loops` times.
 * What the page itself wrote it may also read, which it may not of another program's.
 */
function copyWithXclip(type: string, data: Buffer, loops = 0): void {
  execFileSync('xclip', ['-selection', 'clipboard', '-t', type, '-loops', String(loops)], {
    input: data,
    // It stays to answer for the clipboard, and would keep a pipe open.
    stdio: ['pipe', 'ignore', 'ignore'],
  })
}

/** Copy a picture and nothing else, as a screenshot does. */
const copyPicture = (): void =>
  copyWithXclip('image/png', readFileSync('src-tauri/icons/128x128.png'))

/** The blocks of the page shown, in order, as the backend holds them. */
async function storedBlocks(): Promise<Array<{ content: string; files: AttachmentRow[] }>> {
  const ids = await browser.execute(() =>
    Array.from(document.querySelectorAll('[data-testid="sortable-block"]'), (row) =>
      row.getAttribute('data-block-id'),
    ),
  )
  return Promise.all(
    ids.map(async (blockId) => {
      const { content } = await invoke<{ content: string }>('get_block', { blockId })
      return { content, files: await invoke<AttachmentRow[]>('list_attachments', { blockId }) }
    }),
  )
}

async function waitForAttached(count: number): Promise<void> {
  await browser.waitUntil(
    async () => (await storedBlocks()).flatMap(({ files }) => files).length === count,
    { timeout: ACTION_TIMEOUT, timeoutMsg: `the page's blocks never had ${count} file(s)` },
  )
}

/** Wait until the page draws `count` copied pictures from their bytes, which a lost one has not. */
async function waitForDrawn(count: number): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(
        (width: number, wanted: number) =>
          Array.from(document.images).filter((img) => img.naturalWidth === width).length === wanted,
        PICTURE_WIDTH,
        count,
      ),
    { timeout: ACTION_TIMEOUT, timeoutMsg: `the page never drew ${count} copied picture(s)` },
  )
}

/** Choose *Paste* in the menu of the closed line showing `marker`. */
async function pasteByMenu(marker: string): Promise<void> {
  await browser.execute((words: string) => {
    const line = Array.from(document.querySelectorAll('.block-static')).find((el) =>
      el.textContent?.includes(words),
    )
    line?.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 300,
        clientY: 200,
      }),
    )
  }, marker)
  await clickUncovered($('[role="menu"]').$('[role="menuitem"]*=Paste'), 'the Paste menu item')
}

/** Press the middle button on `selector` at the X server: WebDriver's own press pastes nothing. */
async function middleClick(selector: string): Promise<void> {
  const { x, y } = await browser.execute((on: string) => {
    const box = document.querySelector(on)?.getBoundingClientRect()
    if (box === undefined) throw new Error(`nothing matches ${on}`)
    return { x: Math.round(box.x + 20), y: Math.round(box.y + box.height / 2) }
  }, selector)
  const appWindow = execFileSync('xdotool', ['getactivewindow'], { encoding: 'utf8' }).trim()
  const at = ['--window', appWindow, String(x), String(y)]
  execFileSync('xdotool', ['mousemove', '--sync', ...at, 'click', '2'])
}

describe('Agaric real-backend block clipboard (#5140 Phase 3b) @editor @settings @markdown', () => {
  it('copies and pastes a TODO parent with its child and a code block, durably', async () => {
    await waitForAppReady()
    await openNewPage()

    // PARENT, then CHILD indented under it, then a code block back at the
    // top level. Enter moves the editor to a new sibling below.
    await typeMarkerVerified(PARENT)
    await enterBlankSibling()
    await browser.keys(['Tab'])
    await waitForEmptyEditorAt('2', 'the new block never indented under the parent')
    await typeMarkerVerified(CHILD)
    await enterBlankSibling()
    await browser.keys(['Shift', 'Tab'])
    await waitForEmptyEditorAt('1', 'the new block never dedented to the top level')
    await browser.keys('/code'.split(''))
    const codeItem = $('[data-testid="suggestion-item"]*=Insert code block')
    await codeItem.waitForClickable({ timeout: ACTION_TIMEOUT })
    await codeItem.click()
    await $('[data-testid="block-editor"] pre').waitForDisplayed({ timeout: ACTION_TIMEOUT })
    // Inside a code block Enter is a newline; the second line is paced like
    // `typeVerified`'s retry, since its read-back covers only a whole editor.
    await typeMarkerVerified(FIRST)
    await browser.keys(['Enter'])
    for (const ch of SECOND) {
      await browser.keys([ch])
      await browser.pause(40)
    }
    await browser.waitUntil(
      async () => {
        const text = await $(EDITOR).getText()
        return text.includes(FIRST) && text.includes(SECOND)
      },
      { timeout: ACTION_TIMEOUT, timeoutMsg: 'the two code lines never landed in the editor' },
    )

    // The sidebar click blurs and commits the code block.
    await reopenTheNewPage()

    // PARENT becomes a TODO; the page re-read shows its checkbox.
    const parentId = await $(`[data-testid="sortable-block"]*=${PARENT}`).getAttribute(
      'data-block-id',
    )
    await invoke('set_todo_state', { blockId: parentId, state: 'TODO' })
    await reopenTheNewPage()
    const taskMarker = $(`li[data-block-id="${parentId}"]`).$('[data-testid="task-marker"]')
    await browser.waitUntil(
      async () =>
        (await taskMarker.isExisting()) &&
        ((await taskMarker.getAttribute('aria-label')) ?? '').startsWith('To do'),
      { timeout: ACTION_TIMEOUT, timeoutMsg: 'the parent never became a TODO' },
    )

    // Block-select mode: the chords stand down while a block holds the editor.
    // Escape leaves it with that block selected, and the second
    // Escape clears that selection so the Ctrl+clicks below start from none.
    if (await $('[data-testid="block-editor"]').isExisting()) {
      await browser.keys(['Escape'])
      await $('[data-testid="block-editor"]').waitForExist({
        reverse: true,
        timeout: ACTION_TIMEOUT,
      })
      await browser.keys(['Escape'])
    }
    await ctrlClick(blockStaticByMarker(PARENT))
    await ctrlClick(blockStaticByMarker(SECOND))
    await browser.waitUntil(
      async () => (await $('[data-testid="batch-toolbar"]').getText()).includes('2'),
      { timeout: ACTION_TIMEOUT, timeoutMsg: 'Ctrl+click did not select the two roots' },
    )

    await browser.keys(['Control', 'c'])
    await browser.waitUntil(
      async () => {
        const text = await clipboardText()
        return text.includes(CHILD) && text.includes(SECOND)
      },
      { timeout: ACTION_TIMEOUT, timeoutMsg: 'Ctrl+C never put the two roots on the clipboard' },
    )

    // Paste anchors on the last selected root, the code block.
    await browser.keys(['Control', 'v'])
    await browser.waitUntil(
      async () =>
        (await $$(`[data-testid="sortable-block"]*=${PARENT}`).getElements()).length === 2,
      { timeout: ACTION_TIMEOUT, timeoutMsg: 'Ctrl+V did not paste a copy of the parent' },
    )
    const toasts = await $$('[data-sonner-toast]').getElements()
    for (const toast of toasts) {
      expect(await toast.getText()).not.toContain('Failed to paste blocks')
    }

    // The durable read: the backend's rows after a round-trip. The original
    // pair, then the pasted copy right after the code block it was anchored
    // on: two TODO parents, each with its child nested under it, and two code
    // blocks each holding both lines — no row per line beside them.
    await reopenTheNewPage()
    await browser.waitUntil(async () => (await rowShapes()).length === 6, {
      timeout: NAV_TIMEOUT,
      timeoutMsg: 'the re-opened page does not hold the original and the pasted copy',
    })
    const rows = await rowShapes()
    expect(rows.map((r) => [r.marker, r.level])).toEqual([
      [PARENT, '1'],
      [CHILD, '2'],
      [FIRST, '1'],
      [PARENT, '1'],
      [CHILD, '2'],
      [FIRST, '1'],
    ])
    for (const row of rows.filter((r) => r.marker === PARENT)) {
      expect(row.task).toContain('To do')
    }
    for (const row of rows.filter((r) => r.marker === FIRST)) {
      expect(row.code).toBe(true)
      expect(row.both).toBe(true)
    }
  })

  it('puts clean HTML with the blocks in it on the system clipboard, from a caret and from selected text', async () => {
    await navigateTo('Journal')
    await openNewPage()
    await typeMarkerVerified(OUTER)
    await enterBlankSibling()
    await browser.keys(['Tab'])
    await waitForEmptyEditorAt('2', 'the new block never indented under the first')
    await typeMarkerVerified(INNER)
    await blockStaticByMarker(OUTER).click()
    await browser.waitUntil(async () => (await $(EDITOR).getText()).includes(OUTER), {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the first block never took the editor',
    })

    // Only the plugin may write here: the web view's own clipboard, `writeCopy`'s fallback, would
    // hide a missing `clipboard-manager:allow-write-html`.
    await browser.execute(() => {
      navigator.clipboard.write = () => Promise.reject(new Error('held back by the spec'))
    })
    await browser.keys(['Control', 'c'])
    await browser.waitUntil(async () => (await clipboardText()).includes(INNER), {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'Ctrl+C with only the caret in the block never copied what is under it',
    })
    expect((await clipboardText()).trimEnd()).toBe(`- ${OUTER}\n  - ${INNER}`)
    const blocks = await systemClipboardHtml()
    expect(blocks).toContain('data-agaric-blocks="')
    expect(blocks).toContain(`<ul><li>${OUTER}<ul><li>${INNER}</li></ul></li></ul>`)

    // With text selected the key is the web view's own Copy, as its menu runs it.
    await browser.keys(['Control', 'a'])
    await browser.keys(['Control', 'c'])
    await browser.waitUntil(async () => (await clipboardText()).trimEnd() === OUTER, {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the web view’s Copy never copied the selected text',
    })
    const text = await systemClipboardHtml()
    expect(text).toContain(OUTER)
    expect(text).toContain('data-agaric-blocks="')
    expect(text).not.toMatch(/ (?:class|style)=/)
  })

  it('copies the words highlighted over two blocks, and a word highlighted in one stays so', async () => {
    // Out of the editor: the highlight is the page's own.
    await browser.keys(['Escape'])
    await $(EDITOR).waitForExist({ reverse: true, timeout: ACTION_TIMEOUT })
    await browser.keys(['Escape'])
    /** Where character `at` of the block showing `marker` is on screen. */
    const pointAt = (marker: string, at: number) =>
      browser.execute(
        (words: string, offset: number) => {
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (node.textContent !== words) continue
            if (node.parentElement?.closest('.block-static') == null) continue
            const range = document.createRange()
            range.setStart(node, offset)
            range.setEnd(node, offset + 1)
            const box = range.getBoundingClientRect()
            return { x: Math.round(box.left), y: Math.round(box.top + box.height / 2) }
          }
          throw new Error(`no block shows ${words}`)
        },
        marker,
        at,
      )
    const highlighted = () =>
      browser.execute(() => (getSelection()?.toString() ?? '').split(/\s+/).filter(Boolean))
    const from = await pointAt(OUTER, 5)
    const to = await pointAt(INNER, 9)
    for (const [start, end] of [
      [from, to],
      [to, from],
    ] as const) {
      await browser
        .action('pointer')
        .move({ ...start, origin: 'viewport' })
        .down()
        .move({ ...end, origin: 'viewport', duration: 300 })
        .up()
        .perform()
      expect(await highlighted()).toEqual([OUTER.slice(5), INNER.slice(0, 9)])
      expect(await $(EDITOR).isExisting()).toBe(false)
      await browser.keys(['Control', 'c'])
      await browser.waitUntil(
        async () =>
          (await clipboardText()).trimEnd() === `- ${OUTER.slice(5)}\n  - ${INNER.slice(0, 9)}`,
        {
          timeout: ACTION_TIMEOUT,
          timeoutMsg: 'Ctrl+C never copied the words highlighted over two blocks',
        },
      )
      await invoke('plugin:clipboard-manager|write_text', { text: '' })
    }

    await browser.keys(['Escape'])
    const word = await pointAt(OUTER, 7)
    await browser
      .action('pointer')
      .move({ ...word, origin: 'viewport' })
      .down()
      .up()
      .pause(80)
      .down()
      .up()
      .perform()
    await $(EDITOR).waitForExist({ timeout: ACTION_TIMEOUT })
    await browser.waitUntil(async () => (await highlighted()).length === 1, {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'a double-click opened the block with nothing highlighted',
    })
    const [chosen] = await highlighted()
    await browser.keys(['Control', 'c'])
    await browser.waitUntil(async () => (await clipboardText()).trimEnd() === chosen, {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'Ctrl+C after a double-click never copied the word',
    })
    const pasted = await systemClipboardHtml()
    expect(pasted).toContain(`>${chosen}<`)
  })

  it('keeps what was copied when Ctrl+C is pressed with nothing selected', async () => {
    await waitForAppReady()
    await browser.keys(['Escape'])
    await $(EDITOR).waitForExist({ reverse: true, timeout: ACTION_TIMEOUT })
    await browser.keys(['Escape'])
    await browser.execute(() => getSelection()?.removeAllRanges())
    await invoke('plugin:clipboard-manager|write_text', { text: 'kept' })

    await browser.keys(['Control', 'c'])

    // A clipboard without text refuses the read.
    expect(await clipboardText().catch(() => 'no text')).toBe('kept')
  })

  it('pastes a web page’s list below a selected block, with its formatting and nesting (#7964)', async () => {
    const line = runScopedMarker('wdio-html-line')
    const item = runScopedMarker('wdio-html-item')
    const nested = runScopedMarker('wdio-html-nested')
    await openNewPage()
    await typeMarkerVerified(line)
    await browser.keys(['Escape'])
    await $('[data-testid="block-editor"]').waitForExist({ reverse: true, timeout: ACTION_TIMEOUT })
    // Escape left the block selected; the second clears that, so the copy below is the field's.
    await browser.keys(['Escape'])

    // Another page's copy: a field of our own, whose `copy` writes that page's HTML.
    await browser.execute((html: string) => {
      const field = document.createElement('textarea')
      field.id = 'web-page'
      field.value = 'plain text only'
      field.addEventListener('copy', (e) => {
        e.preventDefault()
        e.clipboardData?.setData('text/html', html)
        e.clipboardData?.setData('text/plain', 'plain text only')
      })
      document.body.append(field)
      field.focus()
      field.select()
    }, `<ul><li><strong>${item}</strong><ul><li>${nested}</li></ul></li></ul>`)
    await browser.keys(['Control', 'c'])
    await browser.waitUntil(async () => (await clipboardText()) === 'plain text only', {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the web page’s copy never reached the clipboard',
    })
    await browser.execute(() => document.getElementById('web-page')?.remove())

    await ctrlClick(blockStaticByMarker(line))
    await $('[role="checkbox"][aria-label="Select block"][aria-checked="true"]').waitForExist({
      timeout: ACTION_TIMEOUT,
    })
    await browser.keys(['Control', 'v'])

    await $(`[data-testid="sortable-block"]*=${nested}`).waitForDisplayed({
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'Ctrl+V did not paste the HTML',
    })
    const rows = await browser.execute(() =>
      Array.from(document.querySelectorAll('[data-testid="sortable-block"]')).map((row) => [
        row.textContent?.match(/wdio-html-[a-z]+/)?.[0] ?? row.textContent,
        row.closest('li[aria-level]')?.getAttribute('aria-level') ?? null,
        row.querySelector('strong')?.textContent !== undefined,
      ]),
    )
    expect(rows).toEqual([
      ['wdio-html-line', '1', false],
      ['wdio-html-item', '1', true],
      ['wdio-html-nested', '2', false],
    ])
  })

  it('pastes the text selected last with a middle click, and the clipboard with Ctrl+V (#8033)', async () => {
    const chosen = runScopedMarker('wdio-mid-chosen')
    const line = runScopedMarker('wdio-mid-line')
    await openNewPage()
    await typeMarkerVerified(line)
    await copyFromField({ 'text/plain': 'copied' })
    // Another program's selection, as far as GTK can tell: a field's own, which WebKit publishes.
    await browser.execute((text: string) => {
      const field = document.createElement('input')
      field.id = 'other-program'
      field.value = text
      document.body.append(field)
      field.focus()
    }, chosen)
    await browser.keys(['Control', 'a'])
    await browser.waitUntil(async () => (await invoke('read_primary_selection')) === chosen, {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the selected text never became the primary selection',
    })
    await browser.execute(() => document.getElementById('other-program')?.remove())

    await blockStaticByMarker(line).click()
    await $(EDITOR).waitForExist({ timeout: ACTION_TIMEOUT })
    await middleClick(EDITOR)
    await browser.waitUntil(async () => (await $(EDITOR).getText()).includes(chosen), {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the middle click did not paste the selection',
    })
    expect(await $(EDITOR).getText()).not.toContain('copied')

    await browser.keys(['Control', 'v'])
    await browser.waitUntil(async () => (await $(EDITOR).getText()).includes('copied'), {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'Ctrl+V did not paste the clipboard',
    })
  })

  it('opens the line a middle click is on, and pastes the text selected last where it is', async () => {
    const chosen = runScopedMarker('wdio-mid-closed')
    const line = runScopedMarker('wdio-mid-below')
    await openNewPage()
    await typeMarkerVerified(line)
    await browser.keys(['Escape'])
    await browser.execute((text: string) => {
      const field = document.createElement('input')
      field.id = 'other-program'
      field.value = text
      document.body.append(field)
      field.focus()
    }, chosen)
    await browser.keys(['Control', 'a'])
    await browser.waitUntil(async () => (await invoke('read_primary_selection')) === chosen, {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the selected text never became the primary selection',
    })
    await browser.execute(() => document.getElementById('other-program')?.remove())

    await expect($(EDITOR)).not.toExist()
    await middleClick('.block-static')
    await browser.waitUntil(
      async () => (await $(EDITOR).isExisting()) && (await $(EDITOR).getText()).includes(chosen),
      {
        timeout: ACTION_TIMEOUT,
        timeoutMsg: 'the middle click did not paste into the closed line',
      },
    )
    // The click was a few letters in.
    const text = await $(EDITOR).getText()
    expect(text.replace(chosen, '')).toBe(line)
    expect(text.startsWith(chosen) || text.endsWith(chosen)).toBe(false)
  })

  it('undoes what was typed and pasted in the page’s title with Ctrl+Z', async () => {
    await copyFromField({ 'text/plain': 'pasted' })
    const title = $('[role="textbox"][aria-label="Page title"]')
    await title.click()
    await browser.keys(['End'])
    const before = await title.getText()
    await browser.keys(' typed'.split(''))
    await browser.keys(['Control', 'v'])
    await browser.waitUntil(async () => (await title.getText()).includes('typedpasted'), {
      timeout: ACTION_TIMEOUT,
    })
    await browser.keys(['Control', 'z'])
    await browser.waitUntil(async () => (await title.getText()).endsWith('typed'), {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'Ctrl+Z did not take back the paste',
    })
    await browser.keys(['Control', 'z'])
    await browser.waitUntil(async () => (await title.getText()) === before, {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'Ctrl+Z did not take back the typing',
    })
    await browser.keys(['Control', 'Shift', 'z'])
    await browser.waitUntil(async () => (await title.getText()).endsWith('typed'), {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'Ctrl+Shift+Z did not bring the typing back',
    })
  })

  it('attaches a file copied in a file manager (#8033)', async () => {
    const line = runScopedMarker('wdio-file-line')
    const file = path.join(appVaultDir(), 'copied leaf.txt')
    writeFileSync(file, 'green')
    await openNewPage()
    await typeMarkerVerified(line)
    await copyFromField({ 'text/uri-list': pathToFileURL(file).href })

    await blockStaticByMarker(line).click()
    await $(EDITOR).waitForExist({ timeout: ACTION_TIMEOUT })
    await browser.keys(['Control', 'v'])
    await waitForToast('copied leaf.txt')
    expect(await $(EDITOR).getText()).toBe(line)
  })

  it('attaches a copied picture to the line being written, in Blocks and in Page mode', async () => {
    await waitForAppReady()
    const line = runScopedMarker('wdio-pic-line')
    const title = runScopedMarker('wdio-pic-page')
    await openNewPage(title)
    await typeMarkerVerified(line)
    copyPicture()
    await browser.keys(['Control', 'v'])
    await waitForAttached(1)

    await navigateTo('Journal')
    await openPageTitled(title)
    await blockStaticByMarker(line).waitForDisplayed({ timeout: NAV_TIMEOUT })
    await waitForDrawn(1)
    const [first] = await storedBlocks()
    expect(first?.files[0]?.filename).toBe('image.png')
    expect(first?.content).toBe(`${line}![](attachment:${first?.files[0]?.id})`)

    await chooseEditMode('Page')
    await pageModeCaret(0, 0)
    await browser.keys(['Control', 'v'])
    await waitForDrawn(2)
    await chooseEditMode('Blocks')
    await waitForAttached(2)
    await waitForDrawn(2)
    const [both] = await storedBlocks()
    expect(both?.content.match(/!\[\]\(attachment:/g)).toHaveLength(2)
    expect(both?.content).not.toContain('blob:')
  })

  it('attaches a copied picture with no line being written, by Ctrl+V and by the menu', async () => {
    await waitForAppReady()
    const line = runScopedMarker('wdio-pic-rest')
    await openNewPage()
    await typeMarkerVerified(line)
    await browser.keys(['Escape'])
    await $(EDITOR).waitForExist({ reverse: true, timeout: ACTION_TIMEOUT })
    await browser.keys(['Escape'])
    copyPicture()

    await browser.keys(['Control', 'v'])
    await waitForAttached(1)
    await pasteByMenu(line)
    await waitForAttached(2)

    const blocks = await storedBlocks()
    expect(blocks.map(({ content, files }) => [content, files.length])).toEqual([
      [line, 0],
      ['', 1],
      ['', 1],
    ])
  })

  it('pastes nothing from an empty clipboard by the menu and says nothing, and a copied path as text', async () => {
    await waitForAppReady()
    const line = runScopedMarker('wdio-pic-none')
    await openNewPage()
    await typeMarkerVerified(line)
    await browser.keys(['Escape'])
    await $(EDITOR).waitForExist({ reverse: true, timeout: ACTION_TIMEOUT })
    await dismissToasts()
    // Read once, `xclip` leaves the clipboard with no owner.
    copyWithXclip('UTF8_STRING', Buffer.from('gone'), 1)
    spawnSync('xclip', ['-selection', 'clipboard', '-o'])
    // Heard as it is said: opening the menu again closes what was.
    await browser.execute(() => {
      document.body.dataset['said'] = ''
      new MutationObserver(() => {
        for (const toast of document.querySelectorAll('[data-sonner-toast]')) {
          document.body.dataset['said'] += toast.textContent
        }
      }).observe(document.body, { childList: true, subtree: true })
    })

    await pasteByMenu(line)
    // The paste after it is the sign that the first one is over.
    copyWithXclip('UTF8_STRING', Buffer.from('/usr/bin/env'))
    await pasteByMenu(line)
    await browser.waitUntil(async () => (await storedBlocks()).length > 1, {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the menu never pasted the path copied after',
    })
    expect(await storedBlocks()).toEqual([
      { content: line, files: [] },
      { content: '/usr/bin/env', files: [] },
    ])
    expect(await browser.execute(() => document.body.dataset['said'])).not.toContain('Failed')
  })

  it('puts the integrity section in the bug report, copies the body verbatim, and saves the ZIP with the logs (#5741, #5740)', async () => {
    await waitForAppReady()
    await navigateTo('Journal')
    await openAppHealth()
    const blocks = await runIntegrityCheck()

    const help = $('#settings-tab-help')
    await help.waitForClickable({ timeout: ACTION_TIMEOUT })
    await help.click()
    const report = $('[data-testid="settings-panel-help"]').$('button*=Report a bug')
    await report.waitForClickable({ timeout: ACTION_TIMEOUT })
    await report.click()

    const previewText = () =>
      browser.execute(
        (selector: string) => document.querySelector(selector)?.textContent ?? '',
        PREVIEW,
      )
    const section = `## Integrity check\n\nNo divergences — ${blocks} blocks scanned, `
    await browser
      .waitUntil(async () => (await previewText()).includes(section), { timeout: ACTION_TIMEOUT })
      .catch(async () => {
        throw new Error(`the report body lacks ${JSON.stringify(section)}: ${await previewText()}`)
      })

    const includeLogs = $('#bug-report-include-logs')
    await includeLogs.waitForClickable({ timeout: ACTION_TIMEOUT })
    await includeLogs.click()
    let listed: string[] = []
    await browser
      .waitUntil(
        async () => {
          listed = await browser.execute(() =>
            [
              ...document.querySelectorAll('[data-testid="bug-report-logs-list"] li .font-mono'),
            ].map((name) => name.textContent ?? ''),
          )
          return listed.length > 0
        },
        { timeout: ACTION_TIMEOUT },
      )
      .catch(() => {
        throw new Error('the bug report listed no log file')
      })

    const copy = $('button*=Copy report')
    await copy.waitForClickable({ timeout: ACTION_TIMEOUT })
    await copy.click()
    await waitForToast('Report copied to clipboard')
    const body = await previewText()
    expect(await clipboardText()).toBe(body)

    const since = Date.now()
    const save = $('[data-testid="bug-report-download-zip"]')
    await save.waitForClickable({ timeout: ACTION_TIMEOUT })
    await save.click()
    await waitForToast('Saved agaric-bug-report-')
    const zip = await JSZip.loadAsync(
      await takeDownload(/^agaric-bug-report-\d{4}-\d{2}-\d{2}( \(\d+\))?\.zip$/, since),
    )

    const logs = Object.values(zip.files).filter((f) => !f.dir && f.name.startsWith('logs/'))
    expect(logs.map((f) => f.name).toSorted()).toEqual(listed.map((n) => `logs/${n}`).toSorted())
    for (const log of logs) expect((await log.async('string')).length).toBeGreaterThan(0)
    const metadata = JSON.parse((await zip.file('metadata.json')?.async('string')) ?? '{}') as {
      app_version?: string
      device_id?: string
    }
    expect(metadata.device_id).toBe('[REDACTED_DEVICE_ID]')
    expect(body).toContain(metadata.app_version ?? 'metadata.json names no app_version')

    await browser.keys(['Escape'])
    await $(PREVIEW).waitForExist({ reverse: true, timeout: ACTION_TIMEOUT })
  })

  it('opens a link with the host environment, not the bundle (#6871)', async () => {
    await waitForAppReady()
    const expected = hostLibraryPath()

    await openSettingsTab('appearance')
    await clickUncovered(
      $('[data-testid="settings-panel-appearance"]').$('button=Token reference'),
      'the custom CSS token reference button',
    )

    const launch = await launchOf((t) => t === TOKEN_REFERENCE_URL, TOKEN_REFERENCE_URL)
    expect(launch.ldLibraryPath).toBe(expected)
    expect(launch.appDir).toBe('<unset>')
  })

  it('opens the data folder with the host environment, not the bundle (#6871)', async () => {
    const expected = hostLibraryPath()
    const vault = realpathSync(appVaultDir())

    await openDataTab()
    await clickUncovered(
      $('[data-testid="settings-panel-data"]').$('button=Open folder'),
      'the snapshot row open folder button',
    )

    const launch = await launchOf(
      (t) => existsSync(t) && realpathSync(t) === vault,
      `the vault folder ${vault}`,
    )
    expect(launch.ldLibraryPath).toBe(expected)
    expect(launch.appDir).toBe('<unset>')
  })
})
