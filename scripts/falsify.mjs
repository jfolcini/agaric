#!/usr/bin/env node
// Shows a test can fail: mutates one file once, runs a command, and restores
// the file whatever happens (AGENTS.md § Acceptance is falsification).
//
// Usage: node scripts/falsify.mjs <file> <old> <new> -- <command…>
//   <old> must occur exactly once in <file>. The command runs from the current
//   directory without a shell; for a shell line, pass `bash -c '<line>'`. Exit 0
//   when it failed (the mutation was caught), 1 when it passed (the mutation
//   survived), 2 on a usage error or a command that cannot start.
//
// The backup goes to a directory of its own and its path is printed first, so a
// run killed before it can restore leaves the way back on screen.

import { spawn } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import process from 'node:process'

/**
 * Mutates `file`, runs `command`, restores `file`; resolves to the command's exit status.
 * @param {string[]} command the program and its arguments, run without a shell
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
    const [program = '', ...args] = command
    child = spawn(program, args, { stdio: 'inherit' })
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

if (import.meta.main) {
  try {
    await main()
  } catch (err) {
    console.error(`falsify: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(2)
  }
}
