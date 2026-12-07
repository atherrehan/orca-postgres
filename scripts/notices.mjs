#!/usr/bin/env node
// Writes THIRD_PARTY_NOTICES.md from what actually ships: every npm package bundled into dist/,
// with its version, license and license text. Run after `npm run build`; `--check` fails when the
// committed file is out of date (used by `npm run check` and CI).
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const BUNDLES = ['dist/worker.mjs', 'dist/panel.js', 'dist/editor.js']
const OUT = join(root, 'THIRD_PARTY_NOTICES.md')
const unixLines = (text) => text.split('\r\n').join('\n')

const names = new Set()
for (const bundle of BUNDLES) {
  const text = readFileSync(join(root, bundle), 'utf8')
  for (const match of text.matchAll(/node_modules\/((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+)/g)) names.add(match[1])
}

const LICENSE_FILE = /^(licen[cs]e|copying|unlicense)(\.(md|txt))?$/i
const sections = [...names].sort().map((name) => {
  const dir = join(root, 'node_modules', name)
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url ?? ''
  const file = readdirSync(dir).find((f) => LICENSE_FILE.test(f))
  const text = file ? unixLines(readFileSync(join(dir, file), 'utf8')).trim() : `${pkg.license} (no license file in the package)`
  return [
    `## ${name} ${pkg.version}`,
    '',
    `License: ${pkg.license ?? 'see below'}${repo ? `  \nSource: ${repo.replace(/^git\+/, '').replace(/\.git$/, '')}` : ''}`,
    '',
    '```',
    text,
    '```',
    ''
  ].join('\n')
})

const content = [
  '# Third-party notices',
  '',
  'PostgreSQL Studio bundles the following open-source packages into `dist/`. This file is generated',
  'by `node scripts/notices.mjs` from the bundles themselves; do not edit it by hand.',
  '',
  ...sections
].join('\n')

if (process.argv.includes('--check')) {
  // Compared with Unix line endings, so a Windows checkout (CRLF) still passes.
  if (!existsSync(OUT) || unixLines(readFileSync(OUT, 'utf8')) !== content) {
    console.error('THIRD_PARTY_NOTICES.md is out of date; run: node scripts/notices.mjs')
    process.exit(1)
  }
  console.log(`Third-party notices: ok (${names.size} packages)`)
} else {
  writeFileSync(OUT, content)
  console.log(`Wrote THIRD_PARTY_NOTICES.md (${names.size} packages)`)
}
