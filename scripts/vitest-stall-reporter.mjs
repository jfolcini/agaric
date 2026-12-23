import { execFileSync } from 'node:child_process'

const STALLED_AFTER_MS = 10 * 60_000

/**
 * Names the test files a stalled run is stuck in, which the dot reporter cannot
 * (#7690). Nothing printed in a run that hit the job's cap means that vitest's
 * main process, which runs this, was the one blocked.
 */
// oxlint-disable-next-line import/no-default-export -- vitest loads a reporter's default export
export default class StallReporter {
  #open = new Map()

  onInit() {
    setTimeout(() => this.#print(), STALLED_AFTER_MS).unref()
  }

  onTestModuleQueued(file) {
    this.#open.set(file.moduleId, 'importing')
  }

  onTestModuleCollected(file) {
    this.#open.set(file.moduleId, 'running its tests')
  }

  onTestModuleEnd(file) {
    this.#open.delete(file.moduleId)
  }

  #print() {
    console.error(`\nStill running after ${STALLED_AFTER_MS / 60_000} minutes. Open files:`)
    for (const [path, state] of this.#open) console.error(`  ${path}: ${state}`)
    // STAT and TIME tell a worker that spins from one that waits.
    const workers = ['--ppid', String(process.pid), '-o', 'pid,stat,time,rss,comm']
    console.error(execFileSync('ps', workers, { encoding: 'utf8' }))
  }
}
