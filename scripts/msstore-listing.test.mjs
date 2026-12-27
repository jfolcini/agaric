import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { fillDraft, parseListing } from './msstore-listing.mjs'

const SCRIPT = join(import.meta.dirname, 'msstore-listing.mjs')
const LISTING = readFileSync(join(import.meta.dirname, '../packaging/msstore/listing.md'), 'utf8')

const section = (level, texts) =>
  Object.entries(texts)
    .map(([heading, text]) => `${level} ${heading}\n\nA note.\n\n\`\`\`text\n${text}\n\`\`\`\n`)
    .join('\n')

const ENGLISH = {
  'Short description': 'Short.',
  Description: 'First.\n\nSecond.',
  'Product features': 'One\nTwo',
  "What's new in 1.2.0": 'New.',
}
const GERMAN = {
  'Short description': 'Kurz.',
  Description: 'Erstens.\n\nZweitens.',
  'Product features': 'Eins\nZwei',
  "What's new in 1.2.0": 'Neu.',
}

/** @param {Record<string, string>} english @param {Record<string, string>} german */
const markdown = (english = ENGLISH, german = GERMAN) =>
  `# The listing\n\n${section('##', english)}\n## Screenshots\n\n| File | Caption |\n\n## German\n\n${section('###', german)}`

/** A draft as `msstore submission get` prints it, with one listing per code. */
const draft = (...codes) => ({
  Id: '1',
  Pricing: { PriceId: 'Free' },
  Listings: Object.fromEntries(
    codes.map((code) => [
      code,
      {
        BaseListing: {
          Title: 'Agaric',
          ShortDescription: 'old',
          Description: 'old',
          Features: ['old'],
          ReleaseNotes: 'old',
          Images: [{ FileName: `${code}.png` }],
        },
        PlatformOverrides: {},
      },
    ]),
  ),
})

void test('the listing in the repository has every text in every language, within the limits', () => {
  assert.deepEqual(Object.keys(parseListing(LISTING)), ['English', 'German', 'French', 'Spanish'])
})

void test('a draft gets the texts of its language, and the rest comes back as it was', () => {
  const filled = draft('en-us', 'de-de')
  assert.deepEqual(fillDraft(filled, parseListing(markdown()), '1.2.0'), [])

  const expected = draft('en-us', 'de-de')
  Object.assign(expected.Listings['en-us'].BaseListing, {
    ShortDescription: 'Short.',
    Description: 'First.\n\nSecond.',
    Features: ['One', 'Two'],
    ReleaseNotes: 'New.',
  })
  Object.assign(expected.Listings['de-de'].BaseListing, {
    ShortDescription: 'Kurz.',
    Description: 'Erstens.\n\nZweitens.',
    Features: ['Eins', 'Zwei'],
    ReleaseNotes: 'Neu.',
  })
  assert.deepEqual(filled, expected)
})

void test("another version's What's new is left out, with a warning, and the other texts are sent", () => {
  const { "What's new in 1.2.0": text, ...rest } = GERMAN
  const listing = parseListing(markdown(ENGLISH, { ...rest, "What's new in 1.1.0": text }))
  const filled = draft('en-us', 'de-de')
  const warnings = fillDraft(filled, listing, '1.2.0')

  assert.equal(filled.Listings['en-us'].BaseListing.ReleaseNotes, 'New.')
  assert.equal(filled.Listings['de-de'].BaseListing.ReleaseNotes, '')
  assert.equal(filled.Listings['de-de'].BaseListing.Description, 'Erstens.\n\nZweitens.')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /German.*1\.1\.0/)
})

void test("a Store page with no text in the file keeps its own, without the last release's What's new", () => {
  const filled = draft('en-us', 'de-de', 'pt-br')
  const warnings = fillDraft(filled, parseListing(markdown()), '1.2.0')

  assert.equal(filled.Listings['pt-br'].BaseListing.Description, 'old')
  assert.equal(filled.Listings['pt-br'].BaseListing.ReleaseNotes, '')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /Portuguese/)
})

void test('a language the Store has no page for is reported', () => {
  const warnings = fillDraft(draft('en-us'), parseListing(markdown()), '1.2.0')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /German/)
})

void test('a CRLF checkout, as on the Windows runner, reads the same', () => {
  assert.deepEqual(parseListing(markdown().replaceAll('\n', '\r\n')), parseListing(markdown()))
})

void test('a missing text and one over the limit are refused by name', () => {
  const { Description: _, ...noDescription } = GERMAN
  assert.throws(() => parseListing(markdown(ENGLISH, noDescription)), /German.*Description/)
  assert.throws(
    () => parseListing(markdown({ ...ENGLISH, "What's new in 1.2.0": 'x'.repeat(1501) })),
    /English.*What's new.*1501.*1500/,
  )
  assert.throws(
    () => parseListing(markdown({ ...ENGLISH, 'Product features': `One\n${'x'.repeat(201)}` })),
    /English.*Product features.*201.*200/,
  )
})

void test('the command fills the file in place and annotates the run with its warnings', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'msstore-listing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'draft.json')
  writeFileSync(file, JSON.stringify(draft('en-us', 'de-de', 'fr-fr', 'es-es')))

  const run = spawnSync(process.execPath, [SCRIPT, '0.0.1', file], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stdout.match(/^::warning title=Microsoft Store listing::/gm)?.length, 4)

  const { Listings } = JSON.parse(readFileSync(file, 'utf8'))
  assert.match(Listings['de-de'].BaseListing.Description, /^Agaric .*Geräte/)
  assert.equal(Listings['de-de'].BaseListing.ReleaseNotes, '')
})
