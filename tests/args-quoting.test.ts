import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { buildArgs, formatCommand, listValue, shellQuote } from '../src/main/args'
import type { RunConfig } from '../src/shared/types'

const cfg = (o: Partial<RunConfig> = {}): RunConfig => ({
  id: 'abc', evidenceLabel: 'x', sourceHostname: 'WKS001', roots: [{ path: '/mnt/image1' }], mappings: [], targetOs: 'auto', threads: 4,
  excludePaths: [], auditTrail: false, outputDir: '/tmp/out', createdAt: '', mode: 'lab', rewriteHostname: true, ...o
})
const after = (args: string[], flag: string) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []))

describe('lists that THOR splits at commas', () => {
  // Measured with THOR 11.0.0-dev.261013: --path "Case 12, laptop" scanned 0 elements ("Could not scan path" twice), the same path
  // as "\"Case 12, laptop\"" scanned its files; the pattern Windo{1,3}ws did not exclude Windows, "Windo{1,3}ws" did.
  it('quotes a value with a comma or a quote the way CSV does, and leaves any other alone', () => {
    expect(listValue('/mnt/image1')).toBe('/mnt/image1')
    expect(listValue('\\\\Windows\\\\')).toBe('\\\\Windows\\\\')
    expect(listValue('/mnt/Case 12, laptop')).toBe('"/mnt/Case 12, laptop"')
    expect(listValue('Windo{1,3}ws')).toBe('"Windo{1,3}ws"')
    expect(listValue('say "hi"')).toBe('"say ""hi"""')
    expect(listValue('a,"b"')).toBe('"a,""b"""')
  })

  it('quotes evidence directories, original locations and exclusions that need it, and no other argument', () => {
    const a = buildArgs(
      cfg({
        roots: [{ path: '/mnt/Case 12, laptop' }, { path: '/mnt/plain' }],
        mappings: [{ current: '/mnt/Case 12, laptop', original: 'C:\\' }],
        excludePaths: ['Windo{1,3}ws', '\\\\Users\\\\', 'x"y'],
        sourceHostname: 'WKS001, copy'
      })
    )
    expect(after(a, '--path')).toEqual(['"/mnt/Case 12, laptop"', '/mnt/plain'])
    expect(after(a, '--path-remap')).toEqual(['"/mnt/Case 12, laptop:C"'])
    expect(after(a, '--exclude-path')).toEqual(['"Windo{1,3}ws"', '\\\\Users\\\\', '"x""y"'])
    // single-value flags are not lists: THOR takes the value as it is
    expect(after(a, '--overwrite-hostname')).toEqual(['WKS001, copy'])
    expect(after(a, '--output-directory')).toEqual(['/tmp/out'])
  })
})

describe('an evidence directory scanned without its subdirectories', () => {
  it('ends in :NOWALK inside the list value, also when the path has to be quoted', () => {
    const a = buildArgs(cfg({ roots: [{ path: '/mnt/Case 12, laptop', withoutSubfolders: true }, { path: '/mnt/plain', withoutSubfolders: true }, { path: '/mnt/all' }] }))
    expect(after(a, '--path')).toEqual(['"/mnt/Case 12, laptop:NOWALK"', '/mnt/plain:NOWALK', '/mnt/all'])
  })
})

describe('the command shown for a scan', () => {
  it('keeps the backslashes of a pattern as they were typed, in single quotes (POSIX), not doubled and not bare', () => {
    expect(shellQuote('\\\\Windows\\\\', 'darwin')).toBe("'\\\\Windows\\\\'")
    expect(shellQuote('\\\\Program Files', 'linux')).toBe("'\\\\Program Files'")
    expect(shellQuote('\\\\Users', 'linux')).toBe("'\\\\Users'")
  })

  it('leaves plain words alone and quotes the rest, also quotes and the empty word', () => {
    for (const plain of ['--lab', '/Users/neo/Downloads/mounted-image', 'lab-00cdc119', '15', 'C:', '/a,b.c-d_e=f+g@h%i:j']) expect(shellQuote(plain, 'linux')).toBe(plain)
    expect(shellQuote('/mnt/Case 12', 'linux')).toBe("'/mnt/Case 12'")
    expect(shellQuote("it's", 'linux')).toBe("'it'\\''s'")
    expect(shellQuote('', 'linux')).toBe("''")
    expect(shellQuote('$HOME `x` "y"', 'linux')).toBe("'$HOME `x` \"y\"'")
  })

  it.skipIf(process.platform === 'win32')('is read by a real shell as exactly the arguments of the scan', () => {
    const tricky = ['\\\\Windows\\\\', '\\\\Program Files', '"Windo{1,3}ws"', 'x""y', '/mnt/Case 12, laptop', "it's", '$HOME `echo x` ; rm -rf /', 'a  b', '', '*', '\\', 'tab\there', 'new\nline', '~/x', '#c']
    const out = execFileSync('sh', ['-c', `printf '%s\\0' ${tricky.map((a) => shellQuote(a, process.platform)).join(' ')}`]).toString('utf8')
    expect(out.split('\0').slice(0, -1)).toEqual(tricky)
  })

  it('uses double quotes on Windows, where a backslash only counts in front of a quote', () => {
    expect(shellQuote('C:\\THOR\\thor64.exe', 'win32')).toBe('C:\\THOR\\thor64.exe')
    expect(shellQuote('\\\\Windows\\\\', 'win32')).toBe('\\\\Windows\\\\')
    expect(shellQuote('C:\\Evidence 1\\Case', 'win32')).toBe('"C:\\Evidence 1\\Case"')
    expect(shellQuote('C:\\Evidence 1\\', 'win32')).toBe('"C:\\Evidence 1\\\\"')
    expect(shellQuote('say "hi"', 'win32')).toBe('"say \\"hi\\""')
    expect(shellQuote('a\\"b c', 'win32')).toBe('"a\\\\\\"b c"')
    expect(shellQuote('', 'win32')).toBe('""')
  })

  it('formats the whole command, with the list values that were quoted for THOR quoted once more for the shell', () => {
    const a = buildArgs(cfg({ roots: [{ path: '/mnt/Case 12, laptop' }], excludePaths: ['\\\\Windows\\\\', '\\\\Program Files', '\\\\Users'] }))
    const text = formatCommand('/opt/thor/thor-macosx', a, 'darwin')
    expect(text).toContain("--path '\"/mnt/Case 12, laptop\"'")
    expect(text).toContain("--exclude-path '\\\\Windows\\\\' --exclude-path '\\\\Program Files' --exclude-path '\\\\Users'")
    expect(text.startsWith('/opt/thor/thor-macosx --lab --path ')).toBe(true)
  })
})
