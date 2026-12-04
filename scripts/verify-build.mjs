#!/usr/bin/env node
// Rebuilds into a scratch folder and checks every file is byte-identical to the committed dist/.
// Proves the code Orca runs is exactly what src/ produces.
import { readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAll } from './build.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(root, '.build-verify')
rmSync(scratch, { recursive: true, force: true })
await buildAll(scratch)

const committed = join(root, 'dist')
const names = new Set([...readdirSync(scratch), ...readdirSync(committed)])
const differences = []
for (const name of names) {
  let a, b
  try {
    a = readFileSync(join(committed, name))
    b = readFileSync(join(scratch, name))
  } catch {
    differences.push(`${name}: missing on one side`)
    continue
  }
  if (!a.equals(b)) differences.push(`${name}: differs from a fresh build`)
}
rmSync(scratch, { recursive: true, force: true })

if (differences.length) {
  console.error('verify-build: dist/ does not match src/. Run `npm run build` and commit dist/.')
  for (const d of differences) console.error(`  - ${d}`)
  process.exit(1)
}
console.log(`verify-build: ok (${names.size} files identical)`)
