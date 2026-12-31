/**
 * The key events of other keyboard layouts, against the default bindings.
 *
 * The Linux rows are what WebKitGTK and Chromium report for the X11 layouts `de`, `fr`, `es`, `gr`
 * and `ru`; Windows sends the same `key` and `code`. The Mac rows follow WebKit: `key` is what
 * Option types, and `Dead` for a dead key.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { t } from '@/lib/i18n'
import {
  DEFAULT_SHORTCUTS,
  editableKeys,
  findConflicts,
  getCurrentShortcuts,
  getCustomOverrides,
  getShortcutKeys,
  matchesShortcutBinding,
  pressedBinding,
  setCustomShortcut,
} from '@/lib/keyboard-config'
import type { ShortcutBinding } from '@/lib/keyboard-config/catalog'
import { shortcutMatcher } from '@/lib/keyboard-config/filter'
import { shortcutText } from '@/lib/keyboard-config/format'
import { fillKeyCode } from '@/lib/keyboard-config/match'
import { configKeyToTipTap } from '@/lib/keyboard-config/tiptap'
import { __resetPlatformCacheForTests } from '@/lib/platform'

type Chord = 'C' | 'S' | 'A' | 'M'

/** `press('C S', 'Л', 'KeyK')`: Ctrl+Shift with the key at the US `K`. */
function press(mods: string, key: string, code: string) {
  const held = new Set(mods.split(' ') as Chord[])
  return {
    key,
    code,
    ctrlKey: held.has('C'),
    shiftKey: held.has('S'),
    altKey: held.has('A'),
    metaKey: held.has('M'),
  }
}

/** Every default binding the event fires. */
function fired(event: ReturnType<typeof press>): string[] {
  return DEFAULT_SHORTCUTS.map((s) => s.id).filter((id) => matchesShortcutBinding(event, id))
}

beforeEach(() => {
  localStorage.clear()
})

describe('a layout with other letters', () => {
  it.each([
    ['Russian', 'л', 'KeyK', 'C', ['paletteOpen', 'linkPopover']],
    ['Greek', 'κ', 'KeyK', 'C', ['paletteOpen', 'linkPopover']],
    ['Hebrew', 'ל', 'KeyK', 'C', ['paletteOpen', 'linkPopover']],
    ['Russian', 'я', 'KeyZ', 'C', ['undoLastPageOp']],
    ['Greek', 'ς', 'KeyW', 'C', ['closeActiveTab']],
    ['Russian', 'О', 'KeyJ', 'C S', ['duplicateBlock']],
    ['Greek', 'Ξ', 'KeyJ', 'C S', ['duplicateBlock']],
    ['Russian', 'е', 'KeyT', 'A', ['goToToday']],
    ['Greek', 'τ', 'KeyT', 'A', ['goToToday']],
    // The Control key of a Mac: Command makes such a layout send Latin letters itself.
    ['Russian', 'р', 'KeyH', 'C', ['replaceInPage']],
    ['Russian', 'т', 'KeyN', '', ['canvasNewCard']],
    ['Arabic', 'لا', 'KeyB', 'C', ['toggleSidebar', 'bold']],
  ])('%s %s at %s with [%s] is the letter of that key', (_layout, key, code, mods, ids) => {
    expect(fired(press(mods, key, code))).toEqual(ids)
  })

  it('leaves its own punctuation where the layout has it', () => {
    expect(fired(press('C', '.', 'Slash'))).toEqual(['collapseExpand', 'runLastCommand'])
    expect(fired(press('C', 'ю', 'Period'))).toEqual([])
  })

  it('the , of a Greek and of a Russian keyboard, which types it with Shift, opens Settings', () => {
    expect(fired(press('C', ',', 'Comma'))).toEqual(['openSettings'])
    expect(fired(press('C S', ',', 'Slash'))).toEqual(['openSettings'])
    expect(fired(press('M S', ',', 'Slash'))).toEqual(['openSettings'])
  })

  it('honours a binding set in its own letters', () => {
    setCustomShortcut('createNewPage', 'Ctrl + Щ')
    expect(matchesShortcutBinding(press('C', 'щ', 'KeyO'), 'createNewPage')).toBe(true)
  })
})

describe('a Latin layout follows the letter, not the place of the key', () => {
  it.each([
    ['German Z', 'z', 'KeyY', 'C', ['undoLastPageOp']],
    ['German Y', 'y', 'KeyZ', 'C', ['redoLastUndoneOp']],
    ['French A', 'a', 'KeyQ', 'C', ['selectAllBlocks', 'listSelectAll', 'canvasSelectAll']],
    ['French W', 'w', 'KeyZ', 'C', ['closeActiveTab']],
    ['French M', 'M', 'Semicolon', 'C S', ['togglePageMode']],
    ['French ,', ',', 'KeyM', 'C', ['openSettings']],
    ['German ,', ',', 'Comma', 'C', ['openSettings']],
    ['Spanish ,', ',', 'Comma', 'C', ['openSettings']],
    ['a Mac’s ,', ',', 'Comma', 'M', ['openSettings']],
    ['Dvorak .', '.', 'KeyE', 'C', ['collapseExpand', 'runLastCommand']],
    ['German Ö', 'ö', 'Semicolon', 'C', []],
    ['Spanish Ñ', 'ñ', 'Semicolon', 'C', []],
  ])('%s', (_key, key, code, mods, ids) => {
    expect(fired(press(mods, key, code))).toEqual(ids)
  })
})

describe('the digit row of a French keyboard', () => {
  it.each([
    ['&', 1],
    ['é', 2],
    ['"', 3],
    ["'", 4],
    ['(', 5],
    ['è', 7],
    ['_', 8],
  ])('Ctrl with %s selects tab %i', (key, n) => {
    expect(fired(press('C', key, `Digit${n}`))).toEqual([`selectTab${n}`])
  })

  it('Ctrl with ç and à selects the last tab and resets the zoom', () => {
    expect(fired(press('C', 'ç', 'Digit9'))).toEqual(['selectLastTab'])
    expect(fired(press('C', 'à', 'Digit0'))).toEqual(['interfaceZoomReset'])
  })

  it('Command with § selects tab 6 on a Mac, where - has a key of its own', () => {
    expect(fired(press('M', '§', 'Digit6'))).toEqual(['selectTab6'])
  })

  it('Ctrl with the - of the 6 key stays zoom out', () => {
    expect(fired(press('C', '-', 'Digit6'))).toEqual(['interfaceZoomOut'])
  })

  it('a digit typed with Shift is the bare digit, and with Ctrl the priority', () => {
    expect(fired(press('S', '1', 'Digit1'))).toEqual(['canvasFit'])
    expect(fired(press('S', '0', 'Digit0'))).toEqual(['graphZoomReset', 'canvasActualSize'])
    expect(fired(press('C S', '1', 'Digit1'))).toEqual(['priority1'])
  })

  it('the . typed with Shift is the . of the binding', () => {
    expect(fired(press('C S', '.', 'Comma'))).toEqual(['collapseExpand', 'runLastCommand'])
    expect(fired(press('A S', '.', 'Comma'))).toEqual(['zoomIn'])
  })
})

it.each([
  ['+', 'Digit1', '', 'interfaceZoomIn'],
  ['=', 'Digit0', ' S', 'interfaceZoomIn'],
  ['+', 'Digit1', ' S', 'interfaceZoomIn'],
  ['+', 'Digit3', ' S', 'interfaceZoomIn'],
])(
  'Ctrl with the %s of a Czech, German, Swiss or Hungarian digit key is a zoom, not a tab',
  (key, code, s, id) => {
    expect(fired(press(`C${s}`, key, code))).toEqual([id])
  },
)

describe('Ctrl+Shift with a digit key is the digit, whatever Shift types there', () => {
  it.each([
    ['US', '@', 'Digit2', 'priority2'],
    ['German', '"', 'Digit2', 'priority2'],
    ['German', '§', 'Digit3', 'priority3'],
    ['Spanish', '·', 'Digit3', 'priority3'],
    ['Russian', '№', 'Digit3', 'priority3'],
  ])('%s %s at %s', (_layout, key, code, id) => {
    expect(fired(press('C S', key, code))).toEqual([id])
  })
})

describe('Ctrl+Alt with a digit key that types something else without a modifier', () => {
  it.each([
    ['French', '&', 'Digit1', 'heading1'],
    ['French', 'é', 'Digit2', 'heading2'],
    ['French', '"', 'Digit3', 'heading3'],
    ['French', "'", 'Digit4', 'heading4'],
    ['French', '(', 'Digit5', 'heading5'],
    ['French', '-', 'Digit6', 'heading6'],
    ['Czech', '+', 'Digit1', 'heading1'],
    ['Czech', 'ě', 'Digit2', 'heading2'],
  ])('%s %s at %s is the heading', (_layout, key, code, id) => {
    expect(fired(press('C A', key, code))).toContain(id)
  })
})

describe('Option on a Mac', () => {
  it.each([
    ['A', '†', 'KeyT', ['goToToday']],
    ['A', '¡', 'Digit1', ['switchSpace1']],
    ['M A', '¡', 'Digit1', ['heading1']],
  ])('[%s] %s at %s names the key', (mods, key, code, ids) => {
    expect(fired(press(mods, key, code))).toEqual(ids)
  })

  it.each([
    ['German @', 'A', '@', 'KeyL'],
    ['German €', 'A', '€', 'KeyE'],
    ['US …', 'A', '…', 'Period'],
    ['US dead ~', 'A', 'Dead', 'KeyN'],
  ])('%s fires nothing, so it is typed', (_name, mods, key, code) => {
    expect(fired(press(mods, key, code))).toEqual([])
  })
})

describe('AltGr types its character', () => {
  it.each([
    // As Linux and Chromium on Windows send it.
    ['€', 'KeyE', ''],
    ['ŧ', 'KeyT', ''],
    ['@', 'Digit2', ''],
    // As Ctrl + Alt, which AltGr is on Windows.
    ['€', 'KeyE', 'C A'],
    ['²', 'Digit2', 'C A'],
    ['~', 'Digit2', 'C A'],
    ['#', 'Digit3', 'C A'],
    ['¬', 'Digit6', 'C A'],
    ['§', 'Digit4', 'C A'],
    ['§', 'Digit5', 'C A'],
    ['ń', 'KeyN', 'C A'],
  ])('%s at %s with [%s] fires nothing', (key, code, mods) => {
    expect(fired(press(mods, key, code)).filter((id) => id !== 'tagPicker')).toEqual([])
  })
})

it('the µ of AltGr+M is typed also where Ctrl+Alt+M is a shortcut', () => {
  setCustomShortcut('createNewPage', 'Ctrl + Alt + M')
  expect(fired(press('C A', 'm', 'KeyM'))).toEqual(['createNewPage'])
  expect(fired(press('C A', 'µ', 'KeyM'))).toEqual([])
})

describe('pressedBinding', () => {
  /** The binding a press names; AltGr is held where Linux and Windows say so. */
  const pressed = (mods: string, key: string, code: string, altGr = false) =>
    pressedBinding({ ...press(mods, key, code), getModifierState: () => altGr })

  const PRESSES = [
    ['US', 'C S', 'K', 'KeyK', 'Ctrl + Shift + K'],
    ['US', 'C S', '?', 'Slash', 'Ctrl + ?'],
    ['US', 'A', 'ArrowUp', 'ArrowUp', 'Alt + Arrow Up'],
    ['US', 'C', ' ', 'Space', 'Ctrl + Space'],
    ['US', 'C', 'PageDown', 'PageDown', 'Ctrl + Page Down'],
    ['US', '', 'F6', 'F6', 'F6'],
    ['German', 'C A', 'z', 'KeyY', 'Ctrl + Alt + Z'],
    ['German', 'C S', '/', 'Digit7', 'Ctrl + Shift + 7'],
    ['German', 'C', 'ü', 'BracketLeft', 'Ctrl + Ü'],
    ['German', 'C', 'ß', 'Minus', 'Ctrl + ß'],
    ['German', 'C', '+', 'BracketRight', 'Ctrl + +'],
    ['French', 'C', 'é', 'Digit2', 'Ctrl + 2'],
    ['French', 'C S', '.', 'Comma', 'Ctrl + .'],
    ['French', 'C', ',', 'KeyM', 'Ctrl + ,'],
    ['Spanish', 'C', 'ñ', 'Semicolon', 'Ctrl + Ñ'],
    ['Spanish', 'C S', '·', 'Digit3', 'Ctrl + Shift + 3'],
    ['Greek', 'C', 'κ', 'KeyK', 'Ctrl + K'],
    ['Greek', 'C S', 'Ξ', 'KeyJ', 'Ctrl + Shift + J'],
    ['Russian', 'C', 'л', 'KeyK', 'Ctrl + K'],
    ['Russian', 'A', 'е', 'KeyT', 'Alt + T'],
    ['Russian', 'C S', ',', 'Slash', 'Ctrl + ,'],
  ] as const

  it.each(PRESSES)('%s: [%s] %s at %s is %s, and fires it', (_layout, mods, key, code, binding) => {
    expect(pressed(mods, key, code)).toBe(binding)
    setCustomShortcut('createNewPage', binding)
    expect(fired(press(mods, key, code))).toContain('createNewPage')
  })

  describe('on a Mac', () => {
    beforeEach(() => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
      )
      __resetPlatformCacheForTests()
    })
    afterEach(() => {
      vi.restoreAllMocks()
      __resetPlatformCacheForTests()
    })

    it.each([
      ['Command', 'M S', 'k', 'KeyK', 'Ctrl + Shift + K', '⌘ + ⇧ + K'],
      ['Option', 'A', '†', 'KeyT', 'Alt + T', '⌥ + T'],
      ['French Command §', 'M', '§', 'Digit6', 'Ctrl + 6', '⌘ + 6'],
      ['Russian Command', 'M', 'л', 'KeyK', 'Ctrl + K', '⌘ + K'],
      ['Control', 'C', 'Tab', 'Tab', 'Control + Tab', '⌃ + Tab'],
      ['Control with others', 'C A S', 'J', 'KeyJ', 'Control + Alt + Shift + J', '⌃ + ⌥ + ⇧ + J'],
    ])('%s', (_name, mods, key, code, binding, shown) => {
      expect(pressed(mods, key, code)).toBe(binding)
      expect(editableKeys(binding)).toBe(shown)
      // What the field shows is saved as what it means.
      setCustomShortcut('createNewPage', shown)
      expect(getShortcutKeys('createNewPage')).toBe(binding)
      expect(fired(press(mods, key, code))).toContain('createNewPage')
    })
  })

  it.each([
    ['a letter', '', 'k', 'KeyK', false],
    ['a capital', 'S', 'K', 'KeyK', false],
    ['Enter', '', 'Enter', 'Enter', false],
    ['an arrow', '', 'ArrowLeft', 'ArrowLeft', false],
    ['Backspace', '', 'Backspace', 'Backspace', false],
    ['copy', 'C', 'c', 'KeyC', false],
    ['paste, in Russian', 'C', 'м', 'KeyV', false],
    ['undo, in German', 'C', 'z', 'KeyY', false],
    ['Ctrl alone', 'C', 'Control', 'ControlLeft', false],
    ['Shift with Ctrl', 'C S', 'Shift', 'ShiftLeft', false],
    ['a dead key', 'C', 'Dead', 'BracketLeft', false],
    ['the @ of AltGr on Linux', '', '@', 'KeyQ', true],
    ['the @ of AltGr on Windows', 'C A', '@', 'KeyQ', true],
    ['the Windows key', 'M', 'e', 'KeyE', false],
  ])('leaves %s to the field', (_name, mods, key, code, altGr) => {
    expect(pressed(mods, key, code, altGr)).toBeNull()
  })
})

describe('the defaults a Mac has of its own', () => {
  const others = findConflicts()

  beforeEach(() => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
    )
    __resetPlatformCacheForTests()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    __resetPlatformCacheForTests()
  })

  it.each([
    ['nextTab', '⌃Tab', 'C', 'Tab', 'Tab'],
    ['previousTab', '⌃⇧Tab', 'C S', 'Tab', 'Tab'],
    ['toggleBlockSelectionKbd', '⌘⇧Enter', 'M S', 'Enter', 'Enter'],
    ['replaceInPage', '⌘⌥F', 'M A', 'ƒ', 'KeyF'],
    ['replaceInPage', '⌘⌥F', 'M A', 'f', 'KeyF'],
    ['priority1', '⌘⌥⇧1', 'M A S', '⁄', 'Digit1'],
    ['priority2', '⌘⌥⇧2', 'M A S', '”', 'Digit2'],
    ['priority3', '⌘⌥⇧3', 'M A S', '#', 'Digit3'],
    ['priority3', '⌘⌥⇧3', 'M A S', '3', 'Digit3'],
    ['toggleFocusMode', '⌘⇧R', 'M S', 'R', 'KeyR'],
    ['zoomIn', '⌘⇧O', 'M S', 'O', 'KeyO'],
    ['zoomIn', '⌘⇧O', 'M S', 'Щ', 'KeyO'],
    ['zoomIn', '⌘⇧O', 'M S', 'Ο', 'KeyO'],
  ])('%s is %s with [%s] %s, and nothing else', (id, shown, mods, key, code) => {
    expect(shortcutText(id)).toBe(shown)
    expect(fired(press(mods, key, code))).toEqual([id])
  })

  it('clash with nothing the other defaults do not', () => {
    expect(findConflicts()).toEqual(others)
  })

  it('give way to keys somebody has set, and come back with them reset or typed', () => {
    setCustomShortcut('replaceInPage', '⌃H')
    expect(getShortcutKeys('replaceInPage')).toBe('Control + H')
    // For the editor's keymap `Mod` is ⌘ alone.
    expect(configKeyToTipTap(getShortcutKeys('replaceInPage'))).toBe('control-h')
    setCustomShortcut('replaceInPage', editableKeys('Ctrl + Alt + F'))
    expect(getCustomOverrides()).toEqual({})
    // What a press of ⌃Tab writes into the field.
    setCustomShortcut('nextTab', '⌃ + Tab')
    expect(shortcutText('nextTab')).toBe('⌃Tab')
  })

  it('are found by the keys as typed, and clash with a key set to the same press', () => {
    const nextTab = getCurrentShortcuts().find((s) => s.id === 'nextTab')
    expect(shortcutMatcher('⌃Tab', t)(nextTab as ShortcutBinding)).toBe(true)
    expect(shortcutMatcher('ctrl+tab', t)(nextTab as ShortcutBinding)).toBe(true)
    expect(shortcutMatcher('/', t)(nextTab as ShortcutBinding)).toBe(false)
    expect(editableKeys('Control + Shift + Tab')).toBe('⌃ + ⇧ + Tab')
    setCustomShortcut('reopenClosedTab', '⌃Tab')
    expect(findConflicts().flatMap((c) => c.ids)).toContain('nextTab')
  })
})

describe('fillKeyCode', () => {
  /* oxlint-disable typescript/no-deprecated -- `keyCode` is the field under test */
  const filled = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', init)
    fillKeyCode(event)
    return event.keyCode
  }

  it('gives a letter of another script the code of its key', () => {
    expect(filled({ key: 'и', code: 'KeyB', keyCode: 0, ctrlKey: true })).toBe(66)
  })

  it('gives a digit key that types a symbol the code of its digit', () => {
    const shifted = { ctrlKey: true, shiftKey: true }
    expect(filled({ key: '"', code: 'Digit2', keyCode: 222, ...shifted })).toBe(50)
    expect(filled({ key: '§', code: 'Digit3', keyCode: 0, ...shifted })).toBe(51)
  })

  // As WebKitGTK sends Shift+Tab; React and ProseMirror know it by the code.
  it('leaves the code of Shift+Tab', () => {
    expect(filled({ key: 'Unidentified', code: 'Tab', keyCode: 9, shiftKey: true })).toBe(9)
  })

  it('leaves the code of an input method, and of a key that needs none', () => {
    expect(filled({ key: 'и', code: 'KeyB', keyCode: 229, ctrlKey: true })).toBe(229)
    expect(filled({ key: 'é', code: 'Digit2', keyCode: 0 })).toBe(0)
  })
})
