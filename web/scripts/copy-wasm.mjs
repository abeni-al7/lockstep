// Puts libpg-query's WebAssembly where the library looks for it in a browser:
// next to the page, as ./libpg-query.wasm.
import { copyFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const pkg = dirname(require.resolve('libpg-query/package.json'))
copyFileSync(join(pkg, 'wasm', 'libpg-query.wasm'), new URL('../public/libpg-query.wasm', import.meta.url))
