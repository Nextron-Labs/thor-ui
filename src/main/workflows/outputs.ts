import type { OutputDecl, WfValue } from '../../shared/workflow/types'

/**
 * How a command reports named outputs: it appends lines to the file named in THOR_UI_OUTPUT.
 *   name=value          one value (the last one counts); spaces around it are dropped (cmd writes the one before >>)
 *   name=value          repeated: one entry each for a list output
 *   name<<END           a value over several lines, up to a line that holds only END, kept exactly as written
 * The file is read when the command has ended. Windows PowerShell 5.1 writes UTF-16 with `>>` and Out-File, PowerShell 7 and the other shells
 * UTF-8; one script can do both. Each line is read in its own encoding (audit L-64: one encoding guessed for the whole file garbled the
 * rest), with or without a byte order mark, and with either kind of line end.
 */

/** The lines of an outputs file, each decoded as UTF-8 or UTF-16 LE by what its bytes look like. */
export function decodeOutputLines(buf: Buffer): string[] {
  // A file that starts with the mark of UTF-16 BE is that throughout (nothing on Windows appends it to other text).
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString('utf16le').split(/\r\n|\n|\r/)
  const lines: string[] = []
  let i = 0
  while (i < buf.length) {
    let wide: boolean
    if (buf[i] === 0xef && buf[i + 1] === 0xbb && buf[i + 2] === 0xbf) {
      i += 3
      wide = false
    } else if (buf[i] === 0xff && buf[i + 1] === 0xfe) {
      i += 2
      wide = true
    } else {
      // UTF-8 text has no zero bytes; UTF-16 has one in nearly every character, and its line end is 0A 00.
      const lf = buf.indexOf(0x0a, i)
      const stop = lf === -1 ? buf.length : lf
      wide = buf.subarray(i, stop).includes(0) || (lf !== -1 && (lf - i) % 2 === 0 && buf[lf + 1] === 0)
    }
    let end = i
    if (wide) {
      while (end + 1 < buf.length && !(buf[end] === 0x0a && buf[end + 1] === 0)) end += 2
      if (end + 1 >= buf.length) end = buf.length
      lines.push(buf.subarray(i, end).toString('utf16le').replace(/\r$/, ''))
      i = end + 2
    } else {
      end = buf.indexOf(0x0a, i)
      if (end === -1) end = buf.length
      lines.push(buf.subarray(i, end).toString('utf8').replace(/\r$/, ''))
      i = end + 1
    }
  }
  // A lone CR ends a line too.
  return lines.flatMap((l) => l.split('\r'))
}

export interface ParsedOutputs {
  values: Record<string, WfValue>
  warnings: string[]
  /** Required outputs that were not reported, or reported empty. */
  missing: string[]
}

export function parseOutputs(buf: Buffer, decls: OutputDecl[]): ParsedOutputs {
  const lines = decodeOutputLines(buf)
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
    set(name, line.slice(eq + 1).trim(), i + 1)
  }
  const missing = decls.filter((d) => d.required && (values[d.name] === undefined || values[d.name] === '' || (Array.isArray(values[d.name]) && (values[d.name] as string[]).length === 0))).map((d) => d.name)
  // A list nobody reported is an empty list, not a missing value, unless it is required.
  for (const d of decls) if (d.kind === 'list' && values[d.name] === undefined && !d.required) values[d.name] = []
  return { values, warnings, missing }
}
