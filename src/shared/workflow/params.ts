import type { ParamValue, WorkflowDefinition, WorkflowRun } from './types'

/**
 * Starting a workflow again without typing everything again (audit L-56: 40 hosts were 80 cells per run, and a table took no paste).
 */

/**
 * Text pasted into a cell of a table parameter, as rows: lines are rows, and a tab separates the cells (a copy from a spreadsheet). Text
 * without a tab is split at commas or semicolons. The rows fill the table from the cell pasted into, to the right and down; rows are added
 * as needed. Undefined when the text is one value (an ordinary paste into the cell).
 */
export function pasteRows(rows: string[][], columns: number, text: string, at: { row: number; col: number }): string[][] | undefined {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
  const tabbed = lines.some((l) => l.includes('\t'))
  const split = (l: string) => (tabbed ? l.split('\t') : l.split(/[,;]/)).map((c) => c.trim())
  const cells = lines.map(split)
  if (lines.length < 2 && cells[0].length < 2) return undefined
  const out = rows.map((r) => [...r])
  cells.forEach((line, i) => {
    const r = at.row + i
    while (out.length <= r) out.push(Array.from({ length: columns }, () => ''))
    line.forEach((v, j) => {
      const c = at.col + j
      if (c < columns) out[r][c] = v
    })
  })
  return out
}

/**
 * The values of an earlier run for the parameters the workflow has now: by name, when the kind of value still fits (a list for a list, rows
 * of the same width for a table, a text for a text or path). Secrets are not kept with a run, so they are never filled in.
 */
export function valuesFromRun(def: WorkflowDefinition, params: WorkflowRun['params']): Record<string, ParamValue> {
  const out: Record<string, ParamValue> = {}
  for (const p of def.parameters) {
    const v = params[p.name]
    if (v === undefined || p.type === 'secret') continue
    if (p.type === 'list' && Array.isArray(v) && v.every((x) => typeof x === 'string')) out[p.name] = [...(v as string[])]
    else if (p.type === 'table' && Array.isArray(v) && v.every((r) => Array.isArray(r) && r.length === (p.columns?.length ?? 0))) out[p.name] = (v as string[][]).map((r) => [...r])
    else if ((p.type === 'text' || p.type === 'path') && typeof v === 'string') out[p.name] = v
  }
  return out
}
