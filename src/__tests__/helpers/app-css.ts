import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/** `src/index.css` with each `./styles/` import replaced by the file, in the order the build reads them. */
export function readAppCss(): string {
  const src = resolve(process.cwd(), 'src')
  return readFileSync(resolve(src, 'index.css'), 'utf8').replaceAll(
    /^@import '(\.\/styles\/[\w-]+\.css)';$/gm,
    (_, file: string) => readFileSync(resolve(src, file), 'utf8'),
  )
}
