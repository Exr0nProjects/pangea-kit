// Writes conformance/core/*.json from the kit (canonical). See conformance/core-vectors.js and conformance/README.md.
//   node conformance/core-generate.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCoreVectors, coreFileText } from './core-vectors.js'

const dir = join(dirname(fileURLToPath(import.meta.url)), 'core')
mkdirSync(dir, { recursive: true })
for (const [name, v] of Object.entries(buildCoreVectors())) writeFileSync(join(dir, `${name}.json`), coreFileText(v))
console.log(`wrote ${Object.keys(buildCoreVectors()).length} core vector files to ${dir}`)
