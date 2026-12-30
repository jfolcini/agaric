/** What a paste makes of what other apps put on the clipboard: `clipboard-html/`. */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { pastedInput } from '@/editor/pasted-input'

const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, 'clipboard-html', `${name}.html`), 'utf8')

const LINES = 'Bring the **big** map\nand [water](https://example.com/water)\n'
const LIST = '- Food\n  - Bread\n  - _Cheese_\n- Tent\n'
const TASKS = '- [ ] Book the train\n- [x] Ask Ana\n'
const STEPS = '1. Pack\n2. Leave\n'
const CODE = '```\ndef add(a, b):\n    # sum\n    total = a + b\n\n    return total\n```\n'

describe('HTML another app copied', () => {
  it.each([
    [
      'notion',
      `## Trip\n\n${LINES}\n${LIST}${TASKS.replace('Ana', '`Ana`')}${STEPS}\n\`\`\`js\ngo()\n\`\`\`\n`,
    ],
    ['google-docs', `## Trip\n\n${LINES}\n${LIST.replace('Bread', '~~Bread~~')}${TASKS}${STEPS}`],
    ['word', `## Trip\n\n${LINES}\n${LIST}${STEPS}`],
    [
      'logseq',
      '- Trip\n  - Bring the **big** map\n  - Food\n    - Bread\n    - _Cheese_\n- Tent\n',
    ],
    ['obsidian', `## Trip\n\n${LINES}\n${LIST}${TASKS}`],
    [
      'web-page',
      `## Trip\n\n${LINES}\n> Said once.\n\n${LIST}\n| Day | Town |\n| --- | --- |\n| 1 | Vigo |\n`,
    ],
  ])('%s keeps its headings, marks, lists, tasks and lines', async (name, text) => {
    expect(await pastedInput(fixture(name), '')).toEqual({ kind: 'text', text })
  })

  it.each([
    ['vscode', CODE],
    ['vscode-windows', CODE],
    ['jetbrains', CODE],
    ['slack', `Ship it 🚀 today :partyparrot:\n\n${CODE}`],
  ])('%s keeps the lines of its code and their indentation', async (name, text) => {
    expect(await pastedInput(fixture(name), '')).toEqual({ kind: 'text', text })
  })

  it.each([
    ['excel-cell', 'Bread | rolls\n'],
    ['libreoffice-cell', 'Bread | rolls\n'],
    ['gmail', 'Ship it 🚀 today\n'],
  ])('%s is one line of words', async (name, text) => {
    expect(await pastedInput(fixture(name), '')).toEqual({ kind: 'text', text })
  })

  it.each([
    ['one line', 'total = a + <span style="color:#6897bb;">1</span>'],
    ['one line and its end', 'total = a + <span style="color:#6897bb;">1<br></span>'],
  ])('%s of code from JetBrains is words', async (_, code) => {
    const html = `<pre style="background-color:#2b2b2b;font-family:'JetBrains Mono',monospace;font-size:9.8pt;">${code}</pre>`
    expect(await pastedInput(html, '')).toEqual({ kind: 'text', text: 'total = a + 1\n' })
  })

  it('one line of code from a web page stays code', async () => {
    const html = '<pre style="font-family: monospace; font-size: 13px;">npm ci</pre>'
    expect(await pastedInput(html, '')).toEqual({ kind: 'text', text: '```\nnpm ci\n```\n' })
  })

  const word = (level: number, text: string): string =>
    `<p style="mso-list:l0 level${level} lfo1"><span style="mso-list:Ignore">o </span>${text}</p>`

  it.each([
    [
      'Word items under one not copied',
      [2, 2, 2].map((l, i) => word(l, 'abc'[i] as string)),
      '- a\n- b\n- c\n',
    ],
    [
      'Word items two levels in',
      [1, 3, 3].map((l, i) => word(l, 'abc'[i] as string)),
      '- a\n  - b\n  - c\n',
    ],
    [
      'Word items out to the level above',
      [2, 1, 2].map((l, i) => word(l, 'abc'[i] as string)),
      '- a\n- b\n  - c\n',
    ],
    [
      'Google Docs items under one not copied',
      ['<ul><ul><li>a</li><li>b</li></ul><li>c</li></ul>'],
      '- a\n- b\n- c\n',
    ],
    [
      'a list with one task',
      ['<ul><li>plain</li><li><input type="checkbox">task</li></ul><ol><li>one</li></ol>'],
      '- plain\n- [ ] task\n1. one\n',
    ],
  ])('%s keeps each item what it was', async (_, html, text) => {
    expect(await pastedInput(html.join(''), '')).toEqual({ kind: 'text', text })
  })
})
