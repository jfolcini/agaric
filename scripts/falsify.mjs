#!/usr/bin/env node
// Shows a test can fail: mutates one file once, runs a command, and restores
// the file whatever happens (AGENTS.md § Acceptance is falsification).
//
// Usage: node scripts/falsify.mjs <file> <old> <new> -- <command…>
//   <old> must occur exactly once in <file>. One command argument runs as a
//   shell line under `bash -c`; several run as an argv, keeping their quoting.
//   It runs from the current directory. Exit 0 when it failed (the mutation was
//   caught), 1 when it passed (the mutation survived), 2 on a usage error.
//
// The backup goes to a directory of its own and its path is printed first, so a
// run killed before it can restore leaves the way back on screen.

import { spawn } from 'node:child_process'
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import process from 'node:process'

/**
 * Mutates `file`, runs `command`, restores `file`; resolves to the command's exit status.
 * @param {string[]} command one shell line, or an argv
 * The spawn is async so a SIGINT, SIGTERM or SIGHUP reaches the handler that restores the file.
 */
export async function falsify(file, oldText, newText, command, { log = console.log } = {}) {
  const path = resolve(file)
  const original = readFileSync(path, 'utf8')
  const count = original.split(oldText).length - 1
  if (count !== 1) throw new Error(`${file}: the text to replace occurs ${count} times, not once`)
  const mutated = original.replace(oldText, () => newText)
  if (mutated === original) throw new Error(`${file}: the replacement leaves the file unchanged`)

  const dir = mkdtempSync(join(tmpdir(), 'falsify-'))
  const backup = join(dir, basename(path))
  copyFileSync(path, backup)
  log(`falsify: backup of ${path} at ${backup}`)
  const restore = () => {
    copyFileSync(backup, path)
    rmSync(dir, { recursive: true, force: true })
  }
  let child
  const onSignal = (signal) => {
    child?.kill(signal)
    restore()
    process.kill(process.pid, signal)
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  process.once('SIGHUP', onSignal)
  try {
    writeFileSync(path, mutated)
    const argv =
      command.length === 1 ? ['-c', command[0] ?? ''] : ['-c', '"$@"', 'falsify', ...command]
    child = spawn('bash', argv, { stdio: 'inherit' })
    const proc = child
    return await new Promise((done, fail) => {
      proc.once('error', fail)
      proc.once('close', (code) => done(code ?? 1))
    })
  } finally {
    restore()
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    process.off('SIGHUP', onSignal)
  }
}

async function main() {
  const args = process.argv.slice(2)
  const sep = args.indexOf('--')
  if (sep !== 3 || args.length < 5) {
    console.error('usage: falsify.mjs <file> <old> <new> -- <command…>')
    process.exit(2)
  }
  const [file = '', oldText = '', newText = ''] = args
  const status = await falsify(file, oldText, newText, args.slice(4))
  if (status === 0) {
    console.log('falsify: SURVIVED. The command passed with the mutation in place.')
    process.exit(1)
  }
  console.log(
    `falsify: caught (exit ${status}). Check the failure is the assertion you predicted, not a build error.`,
  )
}

const isMainModule =
  !!process.argv[1] && realpathSync(import.meta.filename) === realpathSync(process.argv[1])
if (isMainModule) {
  try {
    await main()
  } catch (err) {
    console.error(`falsify: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(2)
  }
}
