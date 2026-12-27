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
// The backup goes to a directory named after the file, and its path is printed
// first, so a run killed before it can restore leaves the way back on screen.
// The directory is also the lock: two runs on one file would each restore the
// other's mutation. A commit made meanwhile (`git commit -a`) takes the mutation
// with it, so the run ends by checking HEAD.

import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'

/** The committed text of `path`, or null outside a repository or when HEAD lacks it. */
function committed(path) {
  const r = spawnSync('git', ['show', `HEAD:./${basename(path)}`], {
    cwd: dirname(path),
    encoding: 'utf8',
    maxBuffer: Infinity,
  })
  return r.status === 0 ? r.stdout : null
}

/** Makes the backup directory of `path`, which no other run may hold. */
function lock(path) {
  const dir = join(
    tmpdir(),
    `falsify-${createHash('sha256').update(path).digest('hex').slice(0, 16)}`,
  )
  try {
    mkdirSync(dir)
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'EEXIST')) throw err
    const backup = join(dir, basename(path))
    throw new Error(
      `another run holds ${path}: wait for it. If it was killed, undo what it left (diff ${backup} ${path}), then: rm -r ${dir}`,
      { cause: err },
    )
  }
  return dir
}

/**
 * Mutates `file`, runs `command`, restores `file`; resolves to the command's exit status.
 * @param {string[]} command the program and its arguments, run without a shell
 * The spawn is async so a SIGINT, SIGTERM or SIGHUP reaches the handler that restores the file.
 */
export async function falsify(file, oldText, newText, command, { log = console.log } = {}) {
  const path = resolve(file)
  const dir = lock(path)
  const release = () => rmSync(dir, { recursive: true, force: true })
  let mutated
  try {
    const original = readFileSync(path, 'utf8')
    const count = original.split(oldText).length - 1
    if (count !== 1) throw new Error(`${file}: the text to replace occurs ${count} times, not once`)
    mutated = original.replace(oldText, () => newText)
    if (mutated === original) throw new Error(`${file}: the replacement leaves the file unchanged`)
  } catch (err) {
    release()
    throw err
  }

  // An uncommitted fix undone by the mutation is HEAD's text already: no commit took it.
  const undoesToHead = committed(path) === mutated
  const backup = join(dir, basename(path))
  copyFileSync(path, backup)
  log(`falsify: backup of ${path} at ${backup}`)
  const restore = () => {
    copyFileSync(backup, path)
    release()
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
    const status = await new Promise((done, fail) => {
      proc.once('error', fail)
      proc.once('close', (code) => done(code ?? 1))
    })
    if (!undoesToHead && committed(path) === mutated) {
      throw new Error(
        `a commit made during the run holds the mutation of ${file}. The file is restored: commit it again.`,
      )
    }
    return status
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
    `falsify: caught (exit ${status}). Check the failure is the assertion you predicted, not a build error, and that the command passes without the mutation.`,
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
