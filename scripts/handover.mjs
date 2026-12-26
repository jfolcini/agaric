// What one job hands to another through an artifact, checked by digest.
//
//   handover.mjs list <dir>     one `<sha256>  <name>` line per file of <dir>
//   handover.mjs verify <dir>   exit 1 unless those lines are exactly $EXPECTED's
//
// The job that made the files writes `list` to a job output, and the job that
// downloads the artifact runs `verify` against it before it uses a file.

import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** @param {string} dir */
export function list(dir) {
  const entries = readdirSync(dir, { withFileTypes: true })
  if (entries.length === 0) throw new Error(`${dir} holds no file`)
  return entries
    .map((entry) => {
      if (!entry.isFile()) throw new Error(`${join(dir, entry.name)} is not a file`)
      return entry.name
    })
    .map(
      (name) =>
        `${createHash('sha256')
          .update(readFileSync(join(dir, name)))
          .digest('hex')}  ${name}\n`,
    )
    .join('')
}

/** @param {string} dir @param {string} expected @returns {number} how many files matched */
export function verify(dir, expected) {
  const parse = (/** @type {string} */ text) =>
    new Map(
      text
        .split('\n')
        .filter(Boolean)
        .map((line) => [line.slice(66), line.slice(0, 64)]),
    )
  const want = parse(expected)
  if (want.size === 0) throw new Error(`no list to check ${dir} against`)
  const got = parse(list(dir))
  const problems = [
    ...[...want]
      .filter(([name, sha256]) => got.get(name) !== sha256)
      .map(([name, sha256]) =>
        got.has(name) ? `${name}: sha256 ${got.get(name)}, expected ${sha256}` : `${name}: missing`,
      ),
    ...[...got.keys()].filter((name) => !want.has(name)).map((name) => `${name}: not in the list`),
  ]
  if (problems.length > 0) {
    throw new Error(`${dir} is not what was built:\n  ${problems.join('\n  ')}`)
  }
  return want.size
}

if (import.meta.main) {
  const [command, dir] = process.argv.slice(2)
  try {
    if (command === 'list' && dir) process.stdout.write(list(dir))
    else if (command === 'verify' && dir)
      console.log(`${verify(dir, process.env['EXPECTED'] ?? '')} files match their sha256`)
    else
      throw new Error('usage: handover.mjs list <dir> | EXPECTED=<list> handover.mjs verify <dir>')
  } catch (error) {
    console.error(`handover.mjs: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
