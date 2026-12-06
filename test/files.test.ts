// Query files written into a workspace: names only, never overwritten, never outside `.pgstudio`.
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { StudioError } from '../src/shared/errors.ts'
import { createQueryFile, fileStem, queryFileText } from '../src/worker/files.ts'

const workspace = (): string => mkdtempSync(join(tmpdir(), 'pgstudio-'))

test('queryFileText: a header of names, then the SQL', () => {
  assert.equal(queryFileText('Local', 'shop', 'select 1;\n'), '-- connection: Local\n-- database: shop\n\nselect 1;\n')
  assert.equal(queryFileText('Local', null, 'select 1;\n'), '-- connection: Local\n\nselect 1;\n')
  assert.equal(queryFileText('a\nb', 'x\r\ny', ''), '-- connection: a b\n-- database: x  y\n\n')
})

test('fileStem keeps only safe characters', () => {
  assert.equal(fileStem('orders'), 'orders')
  assert.equal(fileStem('../../etc/passwd'), 'etc_passwd')
  assert.equal(fileStem('Kundenaufträge 2024'), 'Kundenauftr_ge_2024')
  assert.equal(fileStem('***'), 'query')
  assert.equal(fileStem('x'.repeat(100)).length, 40)
})

test('createQueryFile: .pgstudio with its own .gitignore, numbered names, nothing overwritten', async () => {
  const root = workspace()
  try {
    const first = await createQueryFile(root, 'orders', 'one')
    const second = await createQueryFile(root, 'orders', 'two')
    assert.equal(first, '.pgstudio/orders-1.pgsql')
    assert.equal(second, '.pgstudio/orders-2.pgsql')
    assert.equal(readFileSync(join(root, first), 'utf8'), 'one')
    assert.equal(readFileSync(join(root, second), 'utf8'), 'two')
    assert.match(readFileSync(join(root, '.pgstudio', '.gitignore'), 'utf8'), /^\*$/m)
    // A .gitignore the person changed is left alone.
    writeFileSync(join(root, '.pgstudio', '.gitignore'), 'mine')
    await createQueryFile(root, 'orders', 'three')
    assert.equal(readFileSync(join(root, '.pgstudio', '.gitignore'), 'utf8'), 'mine')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('createQueryFile refuses a .pgstudio that is a file or a link out of the workspace', async () => {
  const root = workspace()
  const elsewhere = workspace()
  try {
    writeFileSync(join(root, '.pgstudio'), 'not a folder')
    await assert.rejects(createQueryFile(root, 'x', ''), (e: unknown) => e instanceof StudioError && e.code === 'workspace_unsupported')
    rmSync(join(root, '.pgstudio'))
    let linked = true
    try {
      symlinkSync(elsewhere, join(root, '.pgstudio'), 'junction')
    } catch {
      linked = false // No permission to create links here; the file case above still ran.
    }
    if (linked) {
      await assert.rejects(createQueryFile(root, 'x', ''), (e: unknown) => e instanceof StudioError && e.code === 'workspace_unsupported')
    }
    await assert.rejects(createQueryFile('relative/path', 'x', ''), (e: unknown) => e instanceof StudioError && e.code === 'workspace_unsupported')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(elsewhere, { recursive: true, force: true })
  }
})

test('createQueryFile works in a workspace whose .pgstudio already exists', async () => {
  const root = workspace()
  try {
    mkdirSync(join(root, '.pgstudio'))
    assert.equal(await createQueryFile(root, 'q', ''), '.pgstudio/q-1.pgsql')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
