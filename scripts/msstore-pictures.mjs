#!/usr/bin/env node
// Puts the pictures of packaging/stores/ and their captions from
// packaging/msstore/listing.md into the Microsoft Store draft that
// publish-msstore.yml has just filled (docs/BUILD.md § Microsoft Store).
//
//   node scripts/msstore-pictures.mjs <package.msix>
//
// Through Microsoft's API and not the msstore CLI, which knows no captions:
// https://learn.microsoft.com/en-us/windows/uwp/monetize/manage-app-submissions
// Exits 1 with a warning when it fails; the draft can still be sent then.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse, resolve } from 'node:path'
import process from 'node:process'

import { errorMessage } from './lib/error-message.mjs'
import { ask, picture } from './lib/store-pictures.mjs'
import { LISTING, languageOf, parseListing } from './msstore-listing.mjs'

const STORE = 'https://manage.devcenter.microsoft.com'

/**
 * Puts the pictures into `draft`, in place, and returns whether one of them has
 * to be uploaded. The Store gives no hash of a picture it holds, so the name
 * under which each goes up, `nameOf(file)`, carries it.
 */
export function placePictures(draft, listing, nameOf) {
  let missing = false
  for (const [code, { baseListing: page }] of Object.entries(draft.listings)) {
    const captions = listing[languageOf(code)]?.captions
    if (!captions) continue
    const held = page.images ?? []
    const ours = Object.entries(captions).map(([file, description]) => {
      const fileName = nameOf(file)
      const there = held.find((image) => image.fileName === fileName)
      if (there) return Object.assign(there, { description })
      missing = true
      return { fileName, fileStatus: 'PendingUpload', description, imageType: 'Screenshot' }
    })
    const others = held.filter((image) => !ours.includes(image))
    for (const image of others) {
      if (image.imageType === 'Screenshot') image.fileStatus = 'PendingDelete'
    }
    page.images = [...ours, ...others]
  }
  return missing
}

/** The job's OIDC token, exchanged for one of the Store's API. */
async function accessToken(env) {
  const { value } = await ask(
    "Getting the job's OIDC token",
    `${env['ACTIONS_ID_TOKEN_REQUEST_URL']}&audience=api://AzureADTokenExchange`,
    { headers: { Authorization: `Bearer ${env['ACTIONS_ID_TOKEN_REQUEST_TOKEN']}` } },
  )
  const { access_token: token } = await ask(
    'Logging in to the Microsoft Store',
    `https://login.microsoftonline.com/${env['TENANT_ID']}/oauth2/v2.0/token`,
    {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: env['CLIENT_ID'],
        scope: `${STORE}/.default`,
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: value,
      }),
    },
  )
  return token
}

function sevenZip(archive, files) {
  const { status, error } = spawnSync('7z', ['a', '-tzip', archive, ...files], { stdio: 'ignore' })
  if (error) throw error
  if (status !== 0) throw new Error(`7z exited with ${status}`)
}

/** @param {string} msix @param {NodeJS.ProcessEnv} env */
export async function run(msix, env, zip = sevenZip) {
  const headers = { Authorization: `Bearer ${await accessToken(env)}` }
  const app = `${STORE}/v1.0/my/applications/${env['PRODUCT_ID']}`
  const { pendingApplicationSubmission: pending } = await ask('Finding the draft', app, { headers })
  const address = `${app}/submissions/${pending.id}`
  const draft = await ask('Reading the draft', address, { headers })

  const listing = parseListing(readFileSync(LISTING, 'utf8'))
  const names = new Map()
  const dir = mkdtempSync(join(tmpdir(), 'msstore-pictures-'))
  const files = [resolve(msix)]
  for (const file of Object.keys(listing.English.captions)) {
    const { bytes, sha256 } = picture(file)
    const { name, ext } = parse(file)
    names.set(file, `${name}-${sha256.slice(0, 12)}${ext}`)
    const path = join(dir, names.get(file))
    writeFileSync(path, bytes)
    files.push(path)
  }

  if (placePictures(draft, listing, (file) => names.get(file))) {
    // A draft takes one archive, so this one replaces the CLI's and holds its package too.
    const archive = join(dir, 'upload.zip')
    zip(archive, files)
    await ask('Uploading the pictures', new URL(draft.fileUploadUrl.replaceAll('+', '%2B')), {
      method: 'PUT',
      headers: { 'x-ms-blob-type': 'BlockBlob', 'Content-Type': 'application/zip' },
      body: readFileSync(archive),
    })
  }
  const { listings } = await ask('Updating the draft', address, {
    method: 'PUT',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(draft),
  })
  for (const [code, { baseListing: page }] of Object.entries(listings)) {
    for (const { fileName, fileStatus, description } of page.images ?? []) {
      console.log(`${code}  ${fileStatus}  ${fileName}  ${description ?? ''}`)
    }
  }
}

if (import.meta.main) {
  const msix = process.argv[2]
  if (!msix) {
    console.error('usage: node scripts/msstore-pictures.mjs <package.msix>')
    process.exit(2)
  }
  try {
    await run(msix, process.env)
  } catch (error) {
    console.log(`::warning title=Microsoft Store pictures::${errorMessage(error)}`)
    process.exitCode = 1
  }
}
