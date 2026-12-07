// Query files the object browser opens ("Query Tool", "View Data"). Orca has no host method that
// creates a file, so the worker writes one into the focused workspace and asks Orca to open it.
//
// Files go into `.pgstudio/` at the workspace root, which gets its own `.gitignore` (`*`) so they
// are never committed. A file holds only names — connection, database, schema, table — and SQL,
// never a host, user, password or token. Nothing is ever overwritten: names are created exclusively.
import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { StudioError } from '../shared/errors.ts'

export const QUERY_DIR = '.pgstudio'
const MAX_FILES = 999

const oneLine = (text: string, max: number): string => text.replace(/[\r\n\u{2028}\u{2029}]/gu, ' ').trim().slice(0, max)

/** The file's text: the header the Query Tool reads (names only), then the SQL. */
export function queryFileText(connection: string, database: string | null, sql: string): string {
  const lines = [`-- connection: ${oneLine(connection, 128)}`]
  if (database !== null) lines.push(`-- database: ${oneLine(database, 63)}`)
  return `${lines.join('\n')}\n\n${sql}`
}

/** A safe file-name stem: letters, digits, '_' and '-' only. */
export function fileStem(name: string): string {
  const stem = name
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 40)
  return stem === '' ? 'query' : stem
}

async function isExisting(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/**
 * Creates `.pgstudio/<stem>-<n>.pgsql` under `root` and returns its path relative to `root`
 * (with '/'). Refuses when `.pgstudio` is a link or resolves outside the workspace.
 */
export async function createQueryFile(root: string, stem: string, text: string): Promise<string> {
  if (!isAbsolute(root)) throw new StudioError('workspace_unsupported')
  const dir = join(root, QUERY_DIR)
  if (await isExisting(dir)) {
    if (!(await lstat(dir)).isDirectory()) throw new StudioError('workspace_unsupported', { detail: `${QUERY_DIR} is not a folder.` })
  } else {
    await mkdir(dir)
  }
  const [realRoot, realDir] = await Promise.all([realpath(root), realpath(dir)])
  if (realDir !== join(realRoot, QUERY_DIR)) {
    throw new StudioError('workspace_unsupported', { detail: `${QUERY_DIR} points outside the workspace.` })
  }
  await writeExclusive(join(dir, '.gitignore'), '# PostgreSQL Studio query files: never committed.\n*\n')

  const safeStem = fileStem(stem)
  for (let n = 1; n <= MAX_FILES; n++) {
    const name = `${safeStem}-${n}.pgsql`
    if (await writeExclusive(join(dir, name), text)) return relative(root, join(dir, name)).split(sep).join('/')
  }
  throw new StudioError('workspace_unsupported', { detail: `Too many ${safeStem} files in ${QUERY_DIR}; delete some.` })
}

/** Writes a new file; false when the name is taken (never follows or replaces what is there). */
async function writeExclusive(path: string, text: string): Promise<boolean> {
  try {
    await writeFile(path, text, { encoding: 'utf8', flag: 'wx' })
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}
