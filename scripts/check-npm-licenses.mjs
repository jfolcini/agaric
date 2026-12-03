#!/usr/bin/env node
// Production npm dependencies must carry a GPL-3-compatible license.
//
// The repo is GPL-3.0-or-later, so every license in ALLOWED is one-way-
// compatible with GPL-3 (permissive or weak-copyleft compatible). The Rust
// side enforces the equivalent allowlist in `src-tauri/deny.toml`
// `[licenses].allow`.
//
// Reads `npm query ':root .prod'` (built into npm), so no dependency is needed.
// An SPDX `OR` passes when any branch is allowed, an `AND` only when every
// branch is. A missing, non-string or unparseable license is a violation
// unless EXCEPTIONS names the package with the reason it is acceptable.
//
// Usage: node scripts/check-npm-licenses.mjs
// Exit:  0 = every production package allowed; 1 = a violation, a stale
//        exception, or a query that returned nothing.
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'

export const ALLOWED = new Set([
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-3-Clause',
  'BSD-2-Clause',
  'MPL-2.0',
  'MIT-0',
  'CC0-1.0',
  'Python-2.0',
  'BlueOak-1.0.0',
  'CC-BY-3.0',
  'CC-BY-4.0',
  '0BSD',
  'Unlicense',
  'OFL-1.1',
])

/**
 * Package name → why it passes although its `license` field does not.
 * @type {Record<string, string>}
 */
export const EXCEPTIONS = {
  khroma: 'package.json has no license field; the shipped `license` file is the MIT License text.',
  pako: '(MIT AND Zlib): the zlib license is permissive and GPL-compatible, and deny.toml allows it on the Rust side.',
}

function tokenize(expr) {
  return expr.match(/\(|\)|[^\s()]+/g) ?? []
}

/**
 * Whether an SPDX license expression is satisfied by ALLOWED.
 * Throws on an expression it cannot parse.
 */
export function isAllowed(expr, allowed = ALLOWED) {
  const tokens = tokenize(expr)
  let i = 0
  const peek = () => tokens[i]
  const parseAtom = () => {
    const tok = tokens[i++]
    if (tok === '(') {
      const inner = parseOr()
      if (tokens[i++] !== ')') throw new Error(`unbalanced parenthesis in "${expr}"`)
      return inner
    }
    if (tok === undefined || tok === ')' || tok === 'AND' || tok === 'OR' || tok === 'WITH') {
      throw new Error(`expected a license id in "${expr}"`)
    }
    if (peek() === 'WITH') {
      i++
      const exception = tokens[i++]
      if (exception === undefined) throw new Error(`WITH without an exception in "${expr}"`)
      return allowed.has(`${tok} WITH ${exception}`)
    }
    return allowed.has(tok)
  }
  const parseAnd = () => {
    let ok = parseAtom()
    while (peek() === 'AND') {
      i++
      ok = parseAtom() && ok
    }
    return ok
  }
  const parseOr = () => {
    let ok = parseAnd()
    while (peek() === 'OR') {
      i++
      ok = parseAnd() || ok
    }
    return ok
  }
  const ok = parseOr()
  if (i !== tokens.length) throw new Error(`unexpected "${tokens[i]}" in "${expr}"`)
  return ok
}

/**
 * Violations among `npm query` nodes, one line each. An exception that
 * matches no package is a violation too, so the list cannot go stale.
 * @param {{ name: string, version: string, license?: unknown, private?: boolean }[]} packages
 * @param {Record<string, string>} [exceptions]
 * @param {Set<string>} [allowed]
 */
export function findViolations(packages, exceptions = EXCEPTIONS, allowed = ALLOWED) {
  const violations = new Set()
  const usedExceptions = new Set()
  for (const pkg of packages) {
    if (pkg.private === true) continue
    const id = `${pkg.name}@${pkg.version}`
    if (Object.hasOwn(exceptions, pkg.name)) {
      usedExceptions.add(pkg.name)
      continue
    }
    if (typeof pkg.license !== 'string') {
      violations.add(`${id}: no SPDX license field (${JSON.stringify(pkg.license)})`)
      continue
    }
    try {
      if (!isAllowed(pkg.license, allowed)) violations.add(`${id}: ${pkg.license} is not allowed`)
    } catch (err) {
      violations.add(`${id}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  for (const name of Object.keys(exceptions)) {
    if (!usedExceptions.has(name))
      violations.add(`exception "${name}" matches no production package`)
  }
  return [...violations]
}

function main() {
  const res = spawnSync('npm', ['query', ':root .prod'], { encoding: 'utf8', maxBuffer: 64 << 20 })
  if (res.status !== 0) {
    console.error(`npm query failed (exit ${res.status}):\n${res.stderr}`)
    return 1
  }
  const packages = JSON.parse(res.stdout)
  if (!Array.isArray(packages) || packages.length === 0) {
    console.error('npm query returned no production packages; is node_modules installed?')
    return 1
  }
  const violations = findViolations(packages)
  if (violations.length > 0) {
    console.error(
      `License check failed. Allowed: ${[...ALLOWED].join(', ')}.\n` +
        'Replace the dependency, or add it to EXCEPTIONS in scripts/check-npm-licenses.mjs with the reason.',
    )
    for (const v of violations) console.error(`  ${v}`)
    return 1
  }
  console.log(`License check: ${packages.length} production packages allowed.`)
  return 0
}

const isMainModule =
  !!process.argv[1] && realpathSync(import.meta.filename) === realpathSync(process.argv[1])
if (isMainModule) process.exit(main())
