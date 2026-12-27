#!/usr/bin/env node
// Puts the texts of packaging/msstore/listing.md into a Microsoft Store draft,
// for publish-msstore.yml to send (docs/BUILD.md § Microsoft Store).
//
//   node scripts/msstore-listing.mjs <version> <draft.json>
//
// <draft.json> holds what `msstore submission get` printed and is filled in
// place. An update replaces the whole submission, so everything else in it
// (package, price, pictures) stays as it came.

import { readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'

const LISTING = new URL('../packaging/msstore/listing.md', import.meta.url)

/** Each heading's field in the submission, and the characters the Store takes in it. */
const FIELDS = {
  'Short description': { key: 'ShortDescription', max: 1000 },
  Description: { key: 'Description', max: 10_000 },
  'Product features': { key: 'Features', max: 200 },
  "What's new": { key: 'ReleaseNotes', max: 1500 },
}

const HEADING_OR_TEXT = /^(##|###) (.+)$|^```text\n([\s\S]*?)\n```$/gm
const LANGUAGES = new Intl.DisplayNames('en', { type: 'language' })

/**
 * The texts by language: English under its own `##` headings, a translation
 * under `###` headings below `## <Language>`. Throws on one that is missing or
 * longer than the Store takes.
 */
export function parseListing(markdown) {
  const languages = {}
  let language
  let field
  let version
  for (const [, level, heading, text] of markdown
    .replaceAll('\r\n', '\n')
    .matchAll(HEADING_OR_TEXT)) {
    if (heading) {
      const [name, inVersion] = heading.split(' in ')
      field = FIELDS[name]
      version = inVersion
      if (level === '##') language = field ? 'English' : heading
    } else if (field) {
      const entry = (languages[language] ??= { texts: {} })
      entry.texts[field.key] = field.key === 'Features' ? text.split('\n') : text
      if (field.key === 'ReleaseNotes') entry.version = version
    }
  }

  for (const [name, { texts }] of Object.entries(languages)) {
    for (const [heading, { key, max }] of Object.entries(FIELDS)) {
      if (!texts[key]) throw new Error(`listing.md: ${name} has no "${heading}" text`)
      const longest = Math.max(...[texts[key]].flat().map((part) => part.length))
      if (longest > max) {
        throw new Error(
          `listing.md: ${name}'s "${heading}" has ${longest} characters, and the Store takes ${max}`,
        )
      }
    }
  }
  return languages
}

/** Fills `draft` in place and returns what the maintainer should know about it. */
export function fillDraft(draft, listing, version) {
  const warnings = []
  const absent = new Set(Object.keys(listing))
  for (const [code, { BaseListing: page }] of Object.entries(draft.Listings)) {
    // The Store's codes may name a region (`de-de`); the file has one text per language.
    const language = LANGUAGES.of(new Intl.Locale(code).language) ?? code
    const entry = listing[language]
    absent.delete(language)
    Object.assign(page, entry?.texts)
    if (entry?.version === version) continue
    // The draft is a copy of the last release's, so its What's new is too.
    page.ReleaseNotes = ''
    warnings.push(
      entry
        ? `${language}: ${version} goes out without a What's new, because listing.md has the one for ${entry.version}.`
        : `${language}: listing.md has no text for the Store's ${code} page, so it keeps its own, without a What's new.`,
    )
  }
  for (const language of absent) {
    warnings.push(`${language}: the Store has no page in it. Add the language in Partner Center.`)
  }
  return warnings
}

if (import.meta.main) {
  const [version, file] = process.argv.slice(2)
  if (!version || !file) {
    console.error('usage: node scripts/msstore-listing.mjs <version> <draft.json>')
    process.exit(2)
  }
  const draft = JSON.parse(readFileSync(file, 'utf8'))
  const warnings = fillDraft(draft, parseListing(readFileSync(LISTING, 'utf8')), version)
  for (const warning of warnings) {
    console.log(`::warning title=Microsoft Store listing::${warning}`)
  }
  writeFileSync(file, JSON.stringify(draft))
}
