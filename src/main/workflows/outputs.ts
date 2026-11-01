import type { OutputDecl, WfValue } from '../../shared/workflow/types'

/**
 * How a command reports named outputs: it appends lines to the file named in THOR_UI_OUTPUT.
 *   name=value          one value (the last one counts)
 *   name=value          repeated: one entry each for a list output
 *   name<<END           a value over several lines, up to a line that holds only END
 * The file is read when the command has ended. Windows PowerShell 5.1 writes UTF-16 with `>>` and Out-File, PowerShell 7 and the other shells
 * UTF-8; both are read, with or without a byte order mark, and with either kind of line end.
 */

export function decodeOutputFile(buf: Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8')
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le')
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString('utf16le')
  // UTF-16 without a mark: ASCII text then has a zero in every second byte.
  let zeros = 0
  for (let i = 1; i < Math.min(buf.length, 400); i += 2) if (buf[i] === 0) zeros++
  if (buf.length >= 4 && zeros >= Math.min(buf.length, 400) / 4) return buf.toString('utf16le')
  return buf.toString('utf8')
}

export interface ParsedOutputs {
  values: Record<string, WfValue>
  warnings: string[]
  /** Required outputs that were not reported, or reported empty. */
  missing: string[]
}

export function parseOutputs(buf: Buffer, decls: OutputDecl[]): ParsedOutputs {
  const lines = decodeOutputFile(buf).split(/\r\n|\n|\r/)
  const byName = new Map(decls.map((d) => [d.name, d]))
  const values: Record<string, WfValue> = {}
  const warnings: string[] = []
  const reported = new Set<string>()
  const set = (name: string, value: string, line: number) => {
    const decl = byName.get(name)
    if (!decl) {
      warnings.push(`Line ${line}: “${name}” is not one of this step's outputs, so it was ignored.`)
      return
    }
    if (decl.kind === 'list') values[name] = [...((values[name] as string[] | undefined) ?? []), value]
    else {
      if (reported.has(name)) warnings.push(`“${name}” was reported more than once; the last value counts.`)
      values[name] = value
    }
    reported.add(name)
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue
    const multi = /^([A-Za-z_][A-Za-z0-9_]*)<<(.+)$/.exec(line)
    if (multi) {
      const delim = multi[2]
      const body: string[] = []
      let j = i + 1
      while (j < lines.length && lines[j] !== delim) body.push(lines[j++])
      if (j >= lines.length) warnings.push(`Line ${i + 1}: the value of “${multi[1]}” has no closing line “${delim}”; it runs to the end of the file.`)
      set(multi[1], body.join('\n'), i + 1)
      i = j
      continue
    }
    const eq = line.indexOf('=')
    const name = eq > 0 ? line.slice(0, eq).trim() : ''
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      warnings.push(`Line ${i + 1} is not name=value, so it was ignored.`)
      continue
    }
    set(name, line.slice(eq + 1), i + 1)
  }
  const missing = decls.filter((d) => d.required && (values[d.name] === undefined || values[d.name] === '' || (Array.isArray(values[d.name]) && (values[d.name] as string[]).length === 0))).map((d) => d.name)
  // A list nobody reported is an empty list, not a missing value, unless it is required.
  for (const d of decls) if (d.kind === 'list' && values[d.name] === undefined && !d.required) values[d.name] = []
  return { values, warnings, missing }
}
