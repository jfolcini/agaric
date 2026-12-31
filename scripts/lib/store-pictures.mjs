// What snap-pictures.mjs and msstore-pictures.mjs share: the pictures of
// packaging/stores/, and a request to a store.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const FOLDER = new URL('../../packaging/stores/', import.meta.url)

/** @param {string} name */
export function picture(name) {
  const bytes = readFileSync(new URL(name, FOLDER))
  return { name, bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
}

/** The store's own words for a refusal, on one line. */
function reason(text) {
  try {
    const { error_list: list, code, message, error_description: description } = JSON.parse(text)
    const said = list?.map((entry) => entry.message) ?? [code, message, description]
    return said.filter(Boolean).join(' ').replaceAll(/\s+/g, ' ')
  } catch {
    return ''
  }
}

/**
 * Sends one request and returns its JSON, if any. An error names `what` and the
 * store's answer, never the request: its address and headers can hold a secret,
 * and the runs' logs are public.
 */
export async function ask(what, url, init) {
  // A store that never answers must not hold back the release.
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(300_000) })
  const text = await response.text()
  if (!response.ok) throw new Error(`${what}: ${response.status} ${reason(text)}`.trimEnd())
  if (text === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    // Not the parser's own message, which quotes the text.
    throw new Error(`${what}: the answer is not JSON`)
  }
}
