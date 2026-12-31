#!/usr/bin/env node
// The pictures of Agaric's page in the Snap Store: the screenshots that
// packaging/msstore/listing.md names, in its order, and the banner, for
// publish-snap.yml (docs/BUILD.md § Snap Store).
//
//   node scripts/snap-pictures.mjs list     # only prints what the store holds
//   node scripts/snap-pictures.mjs upload   # sends packaging/stores/ if it differs
//
// SNAPCRAFT_STORE_CREDENTIALS is what `snapcraft export-login` wrote. snapcraft
// itself sends only the texts and the icon. The API:
// https://dashboard.snapcraft.io/docs/reference/v1/snap.html § Managing snap metadata

import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import process from 'node:process'

import { errorMessage } from './lib/error-message.mjs'
import { ask, picture } from './lib/store-pictures.mjs'
import { LISTING, parseListing } from './msstore-listing.mjs'

/** `snap info agaric` prints it. */
const SNAP_ID = 'c3FBgW52hTWCgHqZ2J4fVPIDZ1PUjuW1'
const PICTURES = `https://dashboard.snapcraft.io/dev/api/snaps/${SNAP_ID}/binary-metadata`
const REFRESH = 'https://login.ubuntu.com/api/v2/tokens/refresh'

/** A macaroon without its signature, and the signature, which ends its serialization. */
function split(macaroon) {
  const bytes = Buffer.from(macaroon, 'base64url')
  const body = bytes.subarray(0, -33)
  if (!body.toString('latin1').endsWith('002fsignature ')) {
    throw new Error('The Snap Store login is in a format this script does not know')
  }
  return { body, signature: bytes.subarray(-33, -1) }
}

/** The discharge bound to its root, as the store asks for: the HMAC of both signatures' HMACs, all under a zero key. */
export function bind(root, discharge) {
  const hmac = (data) => createHmac('sha256', Buffer.alloc(32)).update(data).digest()
  const { body, signature } = split(discharge)
  const bound = hmac(Buffer.concat([hmac(split(root).signature), hmac(signature)]))
  return Buffer.concat([body, bound, Buffer.from('\n')]).toString('base64url')
}

function decode(credentials) {
  try {
    return JSON.parse(Buffer.from(credentials, 'base64').toString()).v
  } catch {
    // Not the parser's own message, which quotes the text.
    throw new Error('SNAPCRAFT_STORE_CREDENTIALS is not what `snapcraft export-login` writes')
  }
}

async function authorization(credentials) {
  const { r: root, d: discharge } = decode(credentials)
  // A discharge lasts a day or so, and the exported one is older than that.
  const { discharge_macaroon: fresh } = await ask('Refreshing the Snap Store login', REFRESH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ discharge_macaroon: discharge }),
  })
  return `Macaroon root=${root}, discharge=${bind(root, fresh)}`
}

const isOurs = ({ type }) => type === 'banner' || type === 'screenshot'
/** The banner, then the screenshots in the page's order. */
const inOrder = (pictures) =>
  ['banner', 'screenshot']
    .flatMap((type) => pictures.filter((entry) => entry.type === type))
    .map(({ type, hash }) => `${type} ${hash}`)
    .join('\n')

function print(held) {
  for (const { type, filename, hash } of held) console.log(`${type}  ${filename}  ${hash}`)
}

/** @param {string | undefined} mode @param {string} credentials */
export async function run(mode, credentials) {
  const headers = { Authorization: await authorization(credentials), Accept: 'application/json' }
  const held = await ask("Reading the Snap Store's pictures", PICTURES, { headers })
  print(held)
  if (mode === 'list') return

  const { captions } = parseListing(readFileSync(LISTING, 'utf8')).English
  const wanted = ['banner.png', ...Object.keys(captions)].map((name, index) => {
    const { bytes, sha256: hash } = picture(name)
    return { type: index === 0 ? 'banner' : 'screenshot', name, bytes, hash }
  })
  if (inOrder(held) === inOrder(wanted)) {
    console.log('The Snap Store holds these pictures already.')
    return
  }

  // A PUT removes every picture its `info` does not name, so the icon is in it.
  const info = held.filter((entry) => !isOurs(entry))
  const form = new FormData()
  for (const { type, name, bytes, hash } of wanted) {
    const there = held.find((entry) => entry.type === type && entry.hash === hash)
    info.push(there ?? { key: name, type, filename: name, hash })
    if (!there) form.set(name, new Blob([bytes], { type: 'image/png' }), name)
  }
  form.set('info', JSON.stringify(info))
  const now = await ask('Sending the pictures to the Snap Store', PICTURES, {
    method: 'PUT',
    headers,
    body: form,
  })
  console.log('Sent. The Snap Store now holds:')
  print(now)
}

if (import.meta.main) {
  const mode = process.argv[2]
  if (mode !== 'list' && mode !== 'upload') {
    console.error('usage: node scripts/snap-pictures.mjs list|upload')
    process.exit(2)
  }
  try {
    await run(mode, process.env['SNAPCRAFT_STORE_CREDENTIALS'] ?? '')
  } catch (error) {
    // The release is in the store by then, so its pictures only warn.
    const level = mode === 'upload' ? 'warning' : 'error'
    console.log(`::${level} title=Snap Store pictures::${errorMessage(error)}`)
    if (mode === 'list') process.exitCode = 1
  }
}
