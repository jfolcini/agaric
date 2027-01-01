import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { keyboardPaste } from '@/lib/clipboard'

describe('writeText', () => {
  const mockPluginWriteText = vi.fn()

  beforeEach(() => {
    vi.resetModules()
    mockPluginWriteText.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('calls writeText() from @tauri-apps/plugin-clipboard-manager when available', async () => {
    vi.doMock('@tauri-apps/plugin-clipboard-manager', () => ({
      writeText: mockPluginWriteText,
    }))
    mockPluginWriteText.mockResolvedValueOnce(undefined)
    const { writeText } = await import('@/lib/clipboard')

    await writeText('hello world')

    expect(mockPluginWriteText).toHaveBeenCalledWith('hello world')
  })

  it('falls back to navigator.clipboard.writeText when plugin import fails', async () => {
    vi.doMock('@tauri-apps/plugin-clipboard-manager', () => {
      throw new Error('Module not available')
    })
    vi.doMock('@/lib/logger', () => ({
      logger: { warn: vi.fn(), error: vi.fn() },
    }))
    const navigatorWriteText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: navigatorWriteText },
    })
    const { writeText } = await import('@/lib/clipboard')

    await writeText('fallback text')

    expect(navigatorWriteText).toHaveBeenCalledWith('fallback text')
  })

  it('falls back to navigator.clipboard.writeText when plugin writeText rejects', async () => {
    vi.doMock('@tauri-apps/plugin-clipboard-manager', () => ({
      writeText: mockPluginWriteText,
    }))
    mockPluginWriteText.mockRejectedValueOnce(new Error('IPC failure'))
    vi.doMock('@/lib/logger', () => ({
      logger: { warn: vi.fn(), error: vi.fn() },
    }))
    const navigatorWriteText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: navigatorWriteText },
    })
    const { writeText } = await import('@/lib/clipboard')

    await writeText('fallback after reject')

    expect(mockPluginWriteText).toHaveBeenCalledWith('fallback after reject')
    expect(navigatorWriteText).toHaveBeenCalledWith('fallback after reject')
  })

  it('propagates the navigator rejection when both paths fail (graceful degradation)', async () => {
    vi.doMock('@tauri-apps/plugin-clipboard-manager', () => {
      throw new Error('Module not available')
    })
    vi.doMock('@/lib/logger', () => ({
      logger: { warn: vi.fn(), error: vi.fn() },
    }))
    const navigatorWriteText = vi.fn().mockRejectedValue(new Error('clipboard blocked'))
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: navigatorWriteText },
    })
    const { writeText } = await import('@/lib/clipboard')

    // Wrapper does not silently swallow the failure — the caller's
    // existing try/catch + toast UI must see the rejection.
    await expect(writeText('both fail')).rejects.toThrow('clipboard blocked')
    expect(navigatorWriteText).toHaveBeenCalledWith('both fail')
  })
})

describe('readText', () => {
  const mockPluginReadText = vi.fn()

  beforeEach(() => {
    vi.resetModules()
    mockPluginReadText.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('calls readText() from @tauri-apps/plugin-clipboard-manager when available', async () => {
    vi.doMock('@tauri-apps/plugin-clipboard-manager', () => ({
      readText: mockPluginReadText,
    }))
    mockPluginReadText.mockResolvedValueOnce('clipboard contents')
    const { readText } = await import('@/lib/clipboard')

    await expect(readText()).resolves.toBe('clipboard contents')
    expect(mockPluginReadText).toHaveBeenCalled()
  })

  it('falls back to navigator.clipboard.readText when the plugin import fails', async () => {
    vi.doMock('@tauri-apps/plugin-clipboard-manager', () => {
      throw new Error('Module not available')
    })
    vi.doMock('@/lib/logger', () => ({
      logger: { warn: vi.fn(), error: vi.fn() },
    }))
    const navigatorReadText = vi.fn().mockResolvedValue('from navigator')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText: navigatorReadText },
    })
    const { readText } = await import('@/lib/clipboard')

    await expect(readText()).resolves.toBe('from navigator')
    expect(navigatorReadText).toHaveBeenCalled()
  })

  it('reads a clipboard that holds no text as none', async () => {
    vi.doMock('@tauri-apps/plugin-clipboard-manager', () => ({ readText: mockPluginReadText }))
    mockPluginReadText.mockRejectedValueOnce(
      'The clipboard contents were not available in the requested format or the clipboard is empty.',
    )
    const { readText } = await import('@/lib/clipboard')

    await expect(readText()).resolves.toBe('')
  })

  it('propagates the navigator rejection when both paths fail', async () => {
    vi.doMock('@tauri-apps/plugin-clipboard-manager', () => {
      throw new Error('Module not available')
    })
    vi.doMock('@/lib/logger', () => ({
      logger: { warn: vi.fn(), error: vi.fn() },
    }))
    const navigatorReadText = vi.fn().mockRejectedValue(new Error('clipboard blocked'))
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText: navigatorReadText },
    })
    const { readText } = await import('@/lib/clipboard')

    await expect(readText()).rejects.toThrow('clipboard blocked')
    expect(navigatorReadText).toHaveBeenCalled()
  })
})

describe('writeCopy, and readText of what it wrote', () => {
  const COPY = { documentText: '+ one\n', html: '<ul><li>one</li></ul>', text: '- one\n' }
  const refuse = () => Promise.reject(new Error('Unsupported on this platform'))
  const plugin = { writeHtml: vi.fn(), writeText: vi.fn(), readText: vi.fn() }
  const write = vi.fn()

  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    plugin.readText.mockResolvedValue('- one')
    vi.doMock('@tauri-apps/plugin-clipboard-manager', () => plugin)
    vi.doMock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
    vi.stubGlobal(
      'ClipboardItem',
      class {
        readonly forms: Record<string, Blob>
        constructor(forms: Record<string, Blob>) {
          this.forms = forms
        }
      },
    )
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('desktop: the plugin takes both forms', async () => {
    const { plainCopySource, writeCopy } = await import('@/lib/clipboard')
    await writeCopy(COPY)
    expect(plugin.writeHtml.mock.calls).toEqual([[COPY.html, COPY.text]])
    expect(write).not.toHaveBeenCalled()
    expect(plainCopySource('- one')).toBeNull()
  })

  it('a phone, where the plugin refuses: the web view takes both', async () => {
    plugin.writeHtml.mockImplementation(refuse)
    const { writeCopy } = await import('@/lib/clipboard')
    await writeCopy(COPY)
    expect(write).toHaveBeenCalledTimes(1)
    const [[[item]]] = write.mock.calls as [[[{ forms: Record<string, Blob> }]]]
    expect(await item.forms['text/html']?.text()).toBe(COPY.html)
    expect(await item.forms['text/plain']?.text()).toBe(COPY.text)
    expect(plugin.writeText).not.toHaveBeenCalled()
  })

  it('where nothing takes HTML the text goes alone, and a paste of it is told', async () => {
    plugin.writeHtml.mockImplementation(refuse)
    write.mockImplementation(refuse)
    const { plainCopySource, writeCopy } = await import('@/lib/clipboard')
    await writeCopy(COPY)
    expect(plugin.writeText.mock.calls).toEqual([[COPY.text]])
    expect(plainCopySource('- one\r\n')).toBe(COPY.documentText)
    expect(plainCopySource('- other')).toBeNull()
  })

  it('readText gives our last copy as its Document text, and any other text as it is', async () => {
    const { readPlainText, readText, writeCopy } = await import('@/lib/clipboard')
    await writeCopy(COPY)
    expect(await readText()).toBe(COPY.documentText)
    expect(await readPlainText()).toBe('- one')
    plugin.readText.mockResolvedValue('from elsewhere')
    expect(await readText()).toBe('from elsewhere')
  })

  describe('on Android, whose plugin refuses a clip with HTML', () => {
    const readClipboard = vi.fn()
    beforeEach(() => {
      plugin.writeHtml.mockImplementation(refuse)
      plugin.readText.mockRejectedValue('Clipboard content reader not implemented')
      Object.assign(navigator.clipboard, {
        readText: () => Promise.reject(new Error('Read permission denied')),
      })
      vi.stubGlobal('AgaricShareBridge', { readClipboard })
    })

    it('our own copy reads as its Document text, and as plain text for a title', async () => {
      const { readPlainText, readText, writeCopy } = await import('@/lib/clipboard')
      await writeCopy(COPY)
      readClipboard.mockReturnValue(COPY.text)
      expect(await readText()).toBe(COPY.documentText)
      expect(await readPlainText()).toBe(COPY.text)
    })

    it("another app's reads as its text, and a picture is refused, for the paste to say so", async () => {
      const { readText } = await import('@/lib/clipboard')
      // Kotlin's null reaches the page as undefined.
      readClipboard.mockReturnValueOnce('from Chrome').mockReturnValueOnce(undefined)
      expect(await readText()).toBe('from Chrome')
      await expect(readText()).rejects.toThrow('Read permission denied')
    })
  })

  it('the same words written as text alone are no longer our copy', async () => {
    const { readText, writeCopy, writeText } = await import('@/lib/clipboard')
    await writeCopy(COPY)
    await writeText(COPY.text)
    expect(await readText()).toBe('- one')
  })
})

describe('keyboardPaste', () => {
  const LINES = 'Apples\nPlums'
  const HTML = '<ul><li>Apples</li><li>Plums</li></ul>'
  const typed = (data: string | null, init: InputEventInit = {}) =>
    new InputEvent('beforeinput', { inputType: 'insertText', data, ...init })
  const held = (text?: string, html?: string) =>
    vi.stubGlobal('AgaricShareBridge', {
      readClipboard: () => text,
      readClipboardHtml: () => html,
    })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reads lines the system’s clipboard holds too with the HTML they were copied with', () => {
    held('Apples\r\nPlums\n', HTML)
    const pasted = keyboardPaste(typed(LINES))
    expect(pasted?.getData('text/plain')).toBe(LINES)
    expect(pasted?.getData('text/html')).toBe(HTML)
  })

  it.each([
    ['something else was copied since', 'other', '<b>other</b>'],
    ['they were copied without any', LINES, undefined],
    ['the clipboard holds a picture', undefined, undefined],
  ])('reads lines as plain text where %s', (_, text, html) => {
    held(text, html)
    const pasted = keyboardPaste(typed(LINES))
    expect(pasted?.getData('text/plain')).toBe(LINES)
    expect(pasted?.getData('text/html')).toBe('')
  })

  it.each([
    ['a letter', typed('a')],
    ['a swiped word', typed(' apples')],
    ['Enter', typed('\n')],
    ['words being composed', typed(LINES, { isComposing: true })],
    ['dictation', typed(LINES, { inputType: 'insertCompositionText', isComposing: true })],
    ['a correction', typed(LINES, { inputType: 'insertReplacementText' })],
    ['a deletion', typed(null, { inputType: 'deleteContentBackward' })],
  ])('leaves %s to the editor', (_, event) => {
    held(LINES, HTML)
    expect(keyboardPaste(event)).toBeNull()
  })
})
