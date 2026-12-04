// Editor themes that follow Orca's colours (light and dark), so the gutter and selection match.
import { EditorView } from '@codemirror/view'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import type { Extension } from '@codemirror/state'

const base = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '13px',
    color: 'var(--orca-foreground)',
    backgroundColor: 'var(--orca-background)'
  },
  '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', lineHeight: '1.5' },
  '.cm-gutters': {
    backgroundColor: 'var(--orca-background)',
    color: 'color-mix(in srgb, var(--orca-foreground) 45%, transparent)',
    borderRight: '1px solid color-mix(in srgb, var(--orca-foreground) 12%, transparent)'
  },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--orca-foreground) 6%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--orca-foreground) 8%, transparent)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'color-mix(in srgb, #4f8cff 35%, transparent)'
  },
  '.cm-cursor': { borderLeftColor: 'var(--orca-foreground)' },
  '.cm-tooltip': {
    backgroundColor: 'var(--orca-background)',
    color: 'var(--orca-foreground)',
    border: '1px solid color-mix(in srgb, var(--orca-foreground) 20%, transparent)'
  }
})

const sqlColours = HighlightStyle.define([
  { tag: t.keyword, color: '#c678dd' },
  { tag: [t.string, t.special(t.string)], color: '#98c379' },
  { tag: [t.number, t.bool, t.null], color: '#d19a66' },
  { tag: t.comment, color: 'color-mix(in srgb, var(--orca-foreground) 45%, transparent)', fontStyle: 'italic' },
  { tag: [t.typeName, t.standard(t.name)], color: '#56b6c2' },
  { tag: t.operator, color: '#61afef' },
  { tag: t.special(t.name), color: '#e5c07b' }
])

export function studioTheme(): Extension {
  return [base, syntaxHighlighting(sqlColours)]
}
