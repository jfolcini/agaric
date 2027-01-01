/** Asks WebKit what a screen reader asks it, on the accessibility bus (`at-spi2-core`). */

import { execFileSync } from 'node:child_process'

const ROOT = '/org/a11y/webkit/accessible'
/** In AT-SPI's `Role` and `TextGranularity`. */
const LIST_ITEM = 32
const ENTRY = 79
const LINE = 3

interface Accessible {
  name: string
  path: string
}

function send(bus: string, { name, path }: Accessible, ...call: string[]): string {
  return execFileSync('dbus-send', [bus, '--print-reply', `--dest=${name}`, path, ...call], {
    encoding: 'utf8',
    stdio: 'pipe',
  })
}

function accessibilityBus(): string {
  const launcher = { name: 'org.a11y.Bus', path: '/org/a11y/bus' }
  const address = /string "(.*)"/.exec(send('--session', launcher, 'org.a11y.Bus.GetAddress'))?.[1]
  if (address === undefined) throw new Error('there is no accessibility bus')
  return `--bus=${address}`
}

/** The page, as the one process on the bus that has WebKit's objects. */
function page(bus: string): Accessible {
  const names = send(
    bus,
    { name: 'org.freedesktop.DBus', path: '/' },
    'org.freedesktop.DBus.ListNames',
  )
  for (const [, name = ''] of names.matchAll(/string "(:[^"]+)"/g)) {
    try {
      const call = 'org.freedesktop.DBus.Introspectable.Introspect'
      const id = /node name="([^"]+)"/.exec(send(bus, { name, path: ROOT }, call))?.[1]
      if (id !== undefined) return { name, path: `${ROOT}/${id}` }
    } catch {
      // Another program's name, this call's own included.
    }
  }
  throw new Error('WebKit is not on the accessibility bus')
}

interface Row {
  text: string
  /** The caret's place, -1 while it is elsewhere. */
  caret: number
  /** Where the line at `offset` starts and ends in `text`. */
  lineAt(offset: number): { start: number; end: number }
}

/** The list rows on the page, as a screen reader reads them. */
export const readRows = (): Row[] => read(LIST_ITEM)

/** The text fields and editors on the page, as a screen reader reads them. */
export const readEditors = (): Row[] => read(ENTRY)

/**
 * The page drops objects while it is read, so a walk that met a gone one starts over: skipping it
 * could leave out the very editor a test asks about.
 */
function read(role: number): Row[] {
  for (let retries = 5; ; retries--) {
    try {
      return walkPage(role)
    } catch (error) {
      if (retries === 0 || !String(error).includes('DBus.Error.UnknownMethod')) throw error
    }
  }
}

function walkPage(role: number): Row[] {
  const bus = accessibilityBus()
  const rows: Row[] = []
  const walk = (object: Accessible): void => {
    const ask = (method: string, ...args: string[]) =>
      send(bus, object, `org.a11y.atspi.${method}`, ...args)
    if (ask('Accessible.GetRole').includes(`uint32 ${role}\n`)) {
      rows.push({
        text: /string "(.*)"\n$/s.exec(ask('Text.GetText', 'int32:0', 'int32:-1'))?.[1] ?? '',
        caret: Number(
          /int32 (-?\d+)\n$/.exec(
            send(
              bus,
              object,
              'org.freedesktop.DBus.Properties.Get',
              'string:org.a11y.atspi.Text',
              'string:CaretOffset',
            ),
          )?.[1],
        ),
        lineAt: (offset) => {
          const line = ask('Text.GetStringAtOffset', `int32:${offset}`, `uint32:${LINE}`)
          const [, start, end] = /int32 (-?\d+)\s+int32 (-?\d+)\n$/.exec(line) ?? []
          return { start: Number(start), end: Number(end) }
        },
      })
    }
    const children = ask('Accessible.GetChildren')
    for (const [, name = '', path = ''] of children.matchAll(
      /string "([^"]+)"\s+object path "([^"]+)"/g,
    )) {
      walk({ name, path })
    }
  }
  walk(page(bus))
  return rows
}
