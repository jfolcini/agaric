#!/usr/bin/env node
// Puts the texts of packaging/msstore/listing.md into a Microsoft Store draft,
// for publish-msstore.yml to send (docs/BUILD.md § Microsoft Store).
//
//   node scripts/msstore-listing.mjs <version> <draft.json>
//
// <draft.json> holds what `msstore submission get` printed and is filled in
// place. An update replaces the whole submission, so everything else in it
// (package, price, pictures) stays as it came. msstore-pictures.mjs sends the
// pictures and their captions.

import { readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'

export const LISTING = new URL('../packaging/msstore/listing.md', import.meta.url)

/** Each heading's field in the submission, and the characters the Store takes in it. */
const FIELDS = {
  'Short description': { key: 'ShortDescription', max: 1000 },
  Description: { key: 'Description', max: 10_000 },
  'Product features': { key: 'Features', max: 200 },
  "What's new": { key: 'ReleaseNotes', max: 1500 },
}

const CAPTION_MAX = 200

const HEADING_TEXT_OR_CAPTION =
  /^(##|###) (.+)$|^```text\n([\s\S]*?)\n```$|^\| `(.+?)` \| (.+) \|$/gm
const LANGUAGES = new Intl.DisplayNames('en', { type: 'language' })

/** The language of one of the Store's codes, which may name a region (`de-de`). */
export const languageOf = (code) => LANGUAGES.of(new Intl.Locale(code).language) ?? code

/**
 * The texts and the pictures' captions by language: English under its own `##`
 * headings, a translation under `###` headings below `## <Language>`. Throws on
 * one that is missing or longer than the Store takes.
 */
export function parseListing(markdown) {
  const languages = {}
  let language
  let field
  let version
  const entryOf = (name) => (languages[name] ??= { texts: {}, captions: {} })
  for (const [, level, heading, text, file, caption] of markdown
    .replaceAll('\r\n', '\n')
    .matchAll(HEADING_TEXT_OR_CAPTION)) {
    if (heading) {
      const [name, inVersion] = heading.split(' in ')
      field = FIELDS[name]
      version = inVersion
      if (level === '##') language = field || name === 'Screenshots' ? 'English' : heading
    } else if (file) {
      entryOf(language).captions[file] = caption
    } else if (field) {
      const entry = entryOf(language)
      entry.texts[field.key] = field.key === 'Features' ? text.split('\n') : text
      if (field.key === 'ReleaseNotes') entry.version = version
    }
  }

  const pictures = Object.keys(languages.English.captions).join(', ')
  for (const [name, { texts, captions }] of Object.entries(languages)) {
    if (Object.keys(captions).join(', ') !== pictures) {
      throw new Error(`listing.md: ${name}'s captions are not for English's pictures: ${pictures}`)
    }
    for (const [file, caption] of Object.entries(captions)) {
      if (caption.length > CAPTION_MAX) {
        throw new Error(
          `listing.md: ${name}'s caption of ${file} has ${caption.length} characters, and the Store takes ${CAPTION_MAX}`,
        )
      }
    }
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
    const language = languageOf(code)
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
