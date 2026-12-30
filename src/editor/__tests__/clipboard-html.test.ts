/** What a paste makes of what other apps put on the clipboard: `clipboard-html/`. */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { pastedInput } from '@/editor/pasted-input'

const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, 'clipboard-html', `${name}.html`), 'utf8')

const LINES = 'Bring the **big** map\nand [water](https://example.com/water)\n'
const LIST = '- Food\n  - Bread\n  - *Cheese*\n- Tent\n'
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
      '- Trip\n  - Bring the **big** map\n  - Food\n    - Bread\n    - *Cheese*\n- Tent\n',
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
    ['italics inside a word', 'the n<i>th</i> time', 'the n*th* time'],
    ['a highlight', 'see <mark>this</mark>', 'see ==this=='],
    ['underlined words', 'see <u>this</u> and <ins>that</ins>', 'see <u>this</u> and <u>that</u>'],
    ['an underlined link', '<a href="https://a.example"><u>a</u></a>', '[a](https://a.example)'],
    [
      'Word’s highlight',
      'see <span style="background:yellow;mso-highlight:yellow">this</span>',
      'see ==this==',
    ],
    [
      'the highlight and the line of Google Docs, and its plain text',
      '<b id="docs-internal-guid-1" style="font-weight:normal"><span style="background-color:transparent">see </span><span style="background-color:#ffff00">this</span> <span style="text-decoration:underline">now</span></b>',
      'see ==this== <u>now</u>',
    ],
    [
      'a mail and a phone link',
      '<a href="mailto:a@b.example">Ann</a> <a href="tel:+34123">call</a>',
      '[Ann](mailto:a@b.example) [call](tel:+34123)',
    ],
    ['a script link', '<a href="javascript:alert(1)">x</a>', 'x'],
    [
      'an address with a lone bracket, and with a pair',
      '<a href="https://a.example/x(y">x</a> <a href="https://a.example/x(y)">y</a>',
      '[x](https://a.example/x%28y) [y](https://a.example/x(y))',
    ],
  ])('keeps %s', async (_, html, line) => {
    expect(await pastedInput(`<p>${html}</p>`, '')).toEqual({ kind: 'text', text: `${line}\n` })
  })

  const formula = (math: string, tex: string): string =>
    `<span class="katex"><span class="katex-mathml"><math><semantics><mrow>${math}</mrow>${
      tex && `<annotation encoding="application/x-tex">${tex}</annotation>`
    }</semantics></math></span><span class="katex-html">${math}</span></span>`

  it.each([
    ['as its letters where the copy has no LaTeX', formula('E=mc2', ''), 'E=mc2'],
    ['as its LaTeX', formula('E=mc2', 'E=mc^2'), '$E=mc^2$'],
    ['as LaTeX that opens with a digit', formula('2x', '2x'), '${2x}$'],
    ['on its own', `<span class="katex-display">${formula('E', 'E\n= m')}</span>`, '$$E = m$$'],
  ])('has a formula once, %s', async (_, html, line) => {
    const input = await pastedInput(`<p>So ${html} holds.</p>`, '')
    expect(input).toEqual({ kind: 'text', text: `So ${line} holds.\n` })
  })

  it('keeps the values of a table with merged cells under their headings', async () => {
    const table =
      '<table><tr><th>Day</th><th>Shift</th><th>Who</th></tr>' +
      '<tr><td rowspan="2">Mon</td><td>early</td><td>Ann</td></tr>' +
      '<tr><td>late</td><td>Bob</td></tr>' +
      '<tr><td colspan="2">Closed</td><td>nobody</td></tr></table>'
    const text =
      '| Day | Shift | Who |\n| --- | --- | --- |\n| Mon | early | Ann |\n|  | late | Bob |\n' +
      '| Closed |  | nobody |\n'
    expect(await pastedInput(table, '')).toEqual({ kind: 'text', text })
  })

  it('gives a row over the whole table no columns of its own', async () => {
    const table = '<table><tr><td colspan="100">T</td></tr><tr><td>a</td><td>b</td></tr></table>'
    const text = '| T |  |\n| --- | --- |\n| a | b |\n'
    expect(await pastedInput(table, '')).toEqual({ kind: 'text', text })
  })

  it('keeps the table and the code of a list item as blocks under it', async () => {
    const html =
      '<ul><li>Rota<div><table><tr><td>a</td><td>b</td></tr></table></div><pre>x\n  y</pre></li><li>End</li></ul>'
    const text =
      '- Rota\n  + | a | b |\n    | --- | --- |\n  + ```\n    x\n      y\n    ```\n- End\n'
    expect(await pastedInput(html, '')).toEqual({ kind: 'text', text })
  })

  it('puts what a toggle holds under its line', async () => {
    const html = '<p>a</p><details><summary>More</summary><p>inside</p><p>too</p></details><p>b</p>'
    expect(await pastedInput(html, '')).toEqual({
      kind: 'text',
      text: 'a\n\nMore\n\n  + inside\n  + too\n\nb\n',
    })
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
