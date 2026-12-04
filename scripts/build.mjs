#!/usr/bin/env node
// Builds the three bundles Orca runs. Output is unminified and deterministic so it can be read,
// committed, and re-built in CI to prove dist/ matches src/ (see verify-build.mjs).
import { build } from 'esbuild'
import { mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const MAX_BYTES = 10 * 1024 * 1024

/**
 * postgres.js speeds up repeated queries by generating a row decoder with `new Function` (column
 * names are JSON-escaped, so it is not injectable). PostgreSQL Studio does not run generated code
 * at all: this turns that path off and makes it impossible to reach. postgres.js then always uses
 * its interpreted decoder, which it already uses for every result shape's first 16 reads.
 * The build fails if either edit stops matching exactly once (e.g. after a postgres.js upgrade).
 */
const noCodegen = {
  name: 'postgres-no-codegen',
  setup(b) {
    b.onLoad({ filter: /[\\/]node_modules[\\/]postgres[\\/]src[\\/]connection\.js$/ }, async (args) => {
      const { readFile } = await import('node:fs/promises')
      let source = await readFile(args.path, 'utf8')
      const edits = [
        [', compiles = true', ', compiles = false'],
        ["return new Function('c', 'text', 'from',", "return (() => { throw new Error('code generation disabled') })('c', 'text', 'from',"]
      ]
      for (const [from, to] of edits) {
        const count = source.split(from).length - 1
        if (count !== 1) throw new Error(`postgres-no-codegen: expected exactly one "${from}" in ${args.path}, found ${count}`)
        source = source.replace(from, to)
      }
      return { contents: source, loader: 'js' }
    })
  }
}

const common = {
  bundle: true,
  format: 'esm',
  minify: false,
  sourcemap: false,
  legalComments: 'eof',
  charset: 'utf8',
  logLevel: 'warning',
  absWorkingDir: root
}

export async function buildAll(outDir = join(root, 'dist')) {
  mkdirSync(outDir, { recursive: true })
  const targets = [
    {
      ...common,
      entryPoints: ['src/worker/main.ts'],
      outfile: join(outDir, 'worker.mjs'),
      platform: 'node',
      target: 'node24',
      plugins: [noCodegen],
      // CommonJS dependencies (MSAL) call require('buffer') etc.; give the ESM bundle a require.
      banner: { js: "import { createRequire as __pgsCreateRequire } from 'node:module'; const require = __pgsCreateRequire(import.meta.url);" }
    },
    { ...common, entryPoints: ['src/panel/main.ts'], outfile: join(outDir, 'panel.js'), platform: 'browser', target: 'chrome120' },
    { ...common, entryPoints: ['src/editor/main.ts'], outfile: join(outDir, 'editor.js'), platform: 'browser', target: 'chrome120' }
  ]
  for (const options of targets) await build(options)
  const sizes = {}
  for (const name of ['worker.mjs', 'panel.js', 'editor.js']) {
    const size = statSync(join(outDir, name)).size
    if (size > MAX_BYTES) throw new Error(`${name} is ${size} bytes, over Orca's 10 MiB entry limit`)
    sizes[name] = size
  }
  return sizes
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const sizes = await buildAll()
  for (const [name, size] of Object.entries(sizes)) console.log(`dist/${name.padEnd(11)} ${(size / 1024).toFixed(1)} KB`)
}
