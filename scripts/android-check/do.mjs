// @ts-nocheck
// Throwaway: runs one piece of code against the app that is already open.
import { readFileSync } from 'node:fs'

import * as L from './lib.mjs'

const code = process.argv[2] === '-' ? readFileSync(0, 'utf8') : (process.argv[2] ?? '')
const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor
const names = Object.keys(L)
if (process.env['FRESH']) await L.restart()
else await L.attachHere()
L.begin(process.env['NAME'] || 'step')
try {
  const v = await new AsyncFunction(...names, code)(...names.map((n) => L[n]))
  if (v !== undefined) console.log(typeof v === 'string' ? v : JSON.stringify(v))
} catch (e) {
  console.log('ERROR', String(e))
  console.log(await L.js('return names()').catch(() => 'no names'))
  console.log(L.shot('error'))
}
L.end()
