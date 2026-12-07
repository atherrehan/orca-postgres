// Statements that need a second look before they run on a production connection, and statements a
// read-only connection must refuse. Shared by the editor (to show what will happen) and the worker
// (which enforces it, so a bug in the UI can never skip the check). Keywords are matched in real SQL
// only: strings, comments, quoted identifiers and dollar-quoted bodies are masked out first.
//
// These are guards against accidents, not a security boundary: SQL is too rich to judge completely
// from its text. For a hard guarantee, connect with a database role that only has the rights it needs.
import { maskLiterals, splitStatements, stripComments } from './splitter.ts'

export type Danger = { statementIndex: number; reason: string; snippet: string }

/** Words of a masked statement with their parenthesis depth, lower-cased. */
function words(masked: string): { word: string; depth: number }[] {
  const out: { word: string; depth: number }[] = []
  let depth = 0
  let word = ''
  const flush = (): void => {
    if (word) out.push({ word: word.toLowerCase(), depth })
    word = ''
  }
  for (const ch of masked) {
    if (ch === '(') {
      flush()
      depth++
    } else if (ch === ')') {
      flush()
      depth = Math.max(0, depth - 1)
    } else if (/[A-Za-z_]/.test(ch) || (word && /[0-9$]/.test(ch))) word += ch
    else flush()
  }
  flush()
  return out
}

const topLevel = (masked: string): string[] => words(masked).filter((w) => w.depth === 0).map((w) => w.word)

/** The statement's main verb, skipping a leading WITH … AS (…) list. */
function mainVerb(top: string[]): { verb: string; at: number } {
  if (top[0] !== 'with') return { verb: top[0] ?? '', at: 0 }
  const verbs = new Set(['select', 'insert', 'update', 'delete', 'merge', 'values', 'table'])
  const at = top.findIndex((w, i) => i > 0 && verbs.has(w))
  return at === -1 ? { verb: 'with', at: 0 } : { verb: top[at] ?? '', at }
}

const snippetOf = (text: string): string => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > 140 ? `${one.slice(0, 140)}…` : one
}

/** Text after `EXPLAIN [ANALYZE] [VERBOSE] [(options)]`, or null when it is not executed. */
function explained(statement: string): string | null {
  const masked = maskLiterals(statement)
  const m = /^\s*explain\b\s*(\((?:[^()]*)\))?\s*((?:analy[sz]e|verbose)\b\s*)*/i.exec(masked)
  if (!m) return null
  const options = (m[0] ?? '').toLowerCase()
  if (!/\banaly[sz]e\b/.test(options) || /\banaly[sz]e\s+(false|off|0)\b/.test(options)) return null
  return statement.slice(m[0].length)
}

export function classify(statement: string): string | null {
  const masked = maskLiterals(statement)
  // Data-modifying statements nested anywhere (e.g. WITH d AS (DELETE …) UPDATE … WHERE …),
  // whatever the main statement is.
  const all = words(masked)
  const nested = all.some(
    (w) => w.depth > 0 && (w.word === 'delete' || w.word === 'update' || w.word === 'merge' || w.word === 'truncate')
  )
  // Changing how strings are read, by SET or by set_config('…') (the name may sit in a string).
  if (/\b(standard_conforming_strings|backslash_quote)\b/i.test(stripComments(statement))) {
    return 'Changes how strings are read (standard_conforming_strings / backslash_quote)'
  }
  return (
    classifyMain(statement, masked) ??
    (nestedWipe(all)
      ? 'DELETE or UPDATE without WHERE inside WITH or a subquery'
      : nested
        ? 'Data-modifying statement inside WITH or a subquery'
        : null)
  )
}

/** Words up to RETURNING: a column alias after it may be called "where". */
function beforeReturning(rest: string[]): string[] {
  const at = rest.indexOf('returning')
  return at === -1 ? rest : rest.slice(0, at)
}

/** A DELETE or UPDATE nested in parentheses (a WITH query) with no WHERE of its own, or a nested TRUNCATE. */
function nestedWipe(all: { word: string; depth: number }[]): boolean {
  return all.some((w, i) => {
    if (w.depth === 0) return false
    if (w.word === 'truncate') return true
    if (w.word !== 'delete' && w.word !== 'update') return false
    const own: string[] = []
    for (const next of all.slice(i + 1)) {
      if (next.depth < w.depth) break
      if (next.depth === w.depth) own.push(next.word)
    }
    return !beforeReturning(own).includes('where')
  })
}

function classifyMain(statement: string, masked: string): string | null {
  const top = topLevel(masked)
  const { verb, at } = mainVerb(top)
  const rest = top.slice(at + 1)

  switch (verb) {
    case 'drop':
      return `DROP ${rest[0]?.toUpperCase() ?? ''}`.trim()
    case 'truncate':
      return 'TRUNCATE (deletes every row)'
    case 'alter':
      return `ALTER ${rest[0]?.toUpperCase() ?? ''}`.trim()
    case 'delete':
      return beforeReturning(rest).includes('where') ? null : 'DELETE without WHERE (deletes every row)'
    case 'update':
      return beforeReturning(rest).includes('where') ? null : 'UPDATE without WHERE (changes every row)'
    case 'merge':
      return 'MERGE (can change or delete rows)'
    case 'grant':
    case 'revoke':
      return `${verb.toUpperCase()} (changes permissions)`
    case 'reindex':
    case 'cluster':
      return `${verb.toUpperCase()} (locks tables)`
    case 'vacuum':
      return rest.includes('full') ? 'VACUUM FULL (locks tables)' : null
    case 'create':
      return rest[0] === 'or' && rest[1] === 'replace' ? 'CREATE OR REPLACE (overwrites an existing object)' : null
    case 'do':
    case 'call':
    case 'execute':
      return `${verb.toUpperCase()} (runs code that cannot be checked in advance)`
    case 'copy':
      return rest.includes('from') ? 'COPY FROM (loads rows into a table)' : null
    case 'prepare': {
      const as = top.indexOf('as')
      const body = as === -1 ? null : statement.slice(nthWordEnd(masked, as))
      const inner = body ? classify(body) : null
      return inner ? `PREPARE of ${inner}` : null
    }
    case 'explain': {
      const runs = explained(statement)
      const inner = runs ? classify(runs) : null
      return inner ? `EXPLAIN ANALYZE runs it: ${inner}` : null
    }
    default:
      return null
  }
}

/** Index in `masked` just past the n-th top-level word. */
function nthWordEnd(masked: string, n: number): number {
  let depth = 0
  let count = -1
  let inWord = false
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i] ?? ''
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    const isWord: boolean = /[A-Za-z_]/.test(ch) || (inWord && /[0-9$]/.test(ch))
    if (isWord && !inWord && depth === 0) count++
    if (!isWord && inWord && count === n) return i
    inWord = isWord
  }
  return masked.length
}

/** Every dangerous statement in a script, in order. */
export function dangers(script: string): Danger[] {
  const out: Danger[] = []
  for (const [statementIndex, statement] of splitStatements(script).entries()) {
    const reason = classify(statement.text)
    if (reason) out.push({ statementIndex, reason, snippet: snippetOf(statement.text) })
  }
  return out
}

/** Statements that change or remove every row, or remove an object: confirmed on every connection. */
const DESTRUCTIVE = /^(?:EXPLAIN ANALYZE runs it: |PREPARE of )?(?:DELETE without WHERE|UPDATE without WHERE|TRUNCATE|DROP|DELETE or UPDATE without WHERE inside)\b/

export function isDestructive(danger: Danger): boolean {
  return DESTRUCTIVE.test(danger.reason)
}

/**
 * What must be confirmed before a script runs: on production every dangerous statement; elsewhere
 * (unless the person turned it off) DELETE/UPDATE without WHERE, TRUNCATE and DROP.
 */
export function needsConfirm(script: string, production: boolean, confirmDestructive: boolean): Danger[] {
  const found = dangers(script)
  if (production) return found
  return confirmDestructive ? found.filter(isDestructive) : []
}

/**
 * The first statement that would switch a read-only session to read-write, or null. Checked on the
 * text with comments removed but strings kept, so set_config('…read_only', …) is caught too.
 */
export function readOnlyBypass(script: string): Danger | null {
  for (const [statementIndex, statement] of splitStatements(script).entries()) {
    const text = stripComments(statement.text).toLowerCase()
    const masked = maskLiterals(statement.text).toLowerCase()
    const reason =
      /\btransaction_read_only\b|\bdefault_transaction_read_only\b/.test(text) || /\bread\s+write\b/.test(masked)
        ? 'Turns off read-only mode'
        : // A setting name can be built from pieces, so any set_config call is refused on read-only.
          /\bset_config\s*\(/.test(text)
          ? 'Calls set_config (can turn off read-only mode)'
          : // Dynamic SQL inside DO can do the same; refuse DO blocks that EXECUTE built-up text.
            /^\s*do\b/.test(masked) && /\bexecute\b/.test(text)
            ? 'DO block with dynamic EXECUTE (can turn off read-only mode)'
            : null
    if (reason) return { statementIndex, reason, snippet: snippetOf(statement.text) }
  }
  return null
}

/** Statements a read-only connection will refuse (a hint only: the server enforces it). */
export function writesIn(script: string): number {
  const readish = new Set(['select', 'with', 'values', 'table', 'show', 'explain', 'set', 'reset', 'begin', 'start', 'commit', 'rollback', 'end', 'abort', 'savepoint', 'release', 'discard', 'listen', 'unlisten', 'fetch', 'declare', 'close', 'move', 'prepare', 'deallocate'])
  return splitStatements(script).filter((s) => {
    const { verb } = mainVerb(topLevel(maskLiterals(s.text)))
    return verb !== '' && !readish.has(verb)
  }).length
}

/** Statements that can return rows (and so must stream through a cursor rather than load whole). */
export function mayReturnRows(statement: string): boolean {
  const top = topLevel(maskLiterals(statement))
  const { verb } = mainVerb(top)
  // CALL stays on the plain path: procedures may COMMIT, which a cursor portal does not allow.
  return ['select', 'values', 'table', 'show', 'explain', 'fetch', 'execute'].includes(verb) || top.includes('returning') || top[0] === 'with'
}
