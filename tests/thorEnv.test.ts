import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { expandedValues, formatCommand } from '../src/main/args'
import { goExpand, literalEnv } from '../src/main/thorEnv'
import type { RunConfig } from '../src/shared/types'

// What Go's os.Expand (go1.26) returns for these texts with this mapping: printed by a small Go program, so the port is checked against Go
// itself and not against a reading of its source.
const GO_ENV: Record<string, string> = { HOME: '/Users/x', Recycle: '$Recycle', '1': 'one', $: 'PID', A: '${B}', B: '$' }
const GO_CASES: [string, string][] = [
  ['/img/$Recycle.Bin', '/img/$Recycle.Bin'],
  ['/img/${Recycle}.Bin', '/img/$Recycle.Bin'],
  ['/img/$HOME/x', '/img//Users/x/x'],
  ['/img/$UNSET.Bin', '/img/.Bin'],
  ['/img/a$', '/img/a$'],
  ['/img/a$/b', '/img/a$/b'],
  ['/img/a$-b', '/img/ab'],
  ['/img/$1abc', '/img/oneabc'],
  ['/img/$$x', '/img/PIDx'],
  ['/img/${}x', '/img/x'],
  ['/img/${unclosed', '/img/unclosed'],
  ['/img/${1}x', '/img/onex'],
  ['/img/${*}x', '/img/x'],
  ['/img/$_under_9.x', '/img/.x'],
  ['/img/$ä', '/img/$ä'],
  ['/img/C$/x', '/img/C$/x'],
  ['/img/${A}x', '/img/${B}x'],
  ['$', '$'],
  ['$$', 'PID'],
  ['a$b$c', 'a'],
  ['/img/$Extend/$MFT', '/img//'],
  ['/img/$WINDOWS.~BT', '/img/.~BT'],
  ['/img/{$x}', '/img/{}'],
  ['/img/$.x', '/img/$.x'],
  ['/img/$/x', '/img/$/x'],
  ['/img/${a-b}x', '/img/x']
]

describe("THOR's environment expansion", () => {
  it('reads $ the way Go does', () => {
    for (const [input, output] of GO_CASES) expect(goExpand(input, (n) => GO_ENV[n] ?? ''), input).toBe(output)
  })

  it('is kept from changing folders and names of Windows systems, however often THOR expands them', () => {
    const values = ['/img/$Recycle.Bin', '/img/$Extend/$MFT', '/img/${Braced}x/$WINDOWS.~BT', '/img/$1abc', '/img/$$x', '/img/a$-b', '/img/C$/x', '/img/$ä', '$Recycle.Bin']
    const env = { HOME: '/Users/x', PATH: '/usr/bin' }
    const kept = literalEnv(values, env, 'darwin')
    expect(kept.refused).toEqual([])
    expect(kept.env).toMatchObject({ Recycle: '$Recycle', Extend: '$Extend', MFT: '$MFT', Braced: '${Braced}', WINDOWS: '$WINDOWS', '1': '$1', $: '$$', '-': '$-' })
    const lookup = (n: string) => kept.env[n] ?? (env as Record<string, string>)[n] ?? ''
    for (const v of values) expect(goExpand(goExpand(v, lookup), lookup), v).toBe(v)
  })

  it('adds nothing when no value has a $', () => {
    expect(literalEnv(['/Volumes/Evidence/Users', 'WKS-01'], { HOME: '/Users/x' }, 'linux')).toEqual({ env: {}, refused: [] })
  })

  it('refuses what it cannot keep, and says why', () => {
    const env = { HOME: '/Users/x' }
    expect(literalEnv(['/img/$HOME'], env, 'linux').refused).toEqual([{ value: '/img/$HOME', why: 'replaces “$HOME” with the value of the environment variable HOME' }])
    expect(literalEnv(['/img/${broken'], env, 'linux').refused[0].why).toBe('leaves out “${”')
    expect(literalEnv(['/img/${}x'], env, 'linux').refused[0].why).toBe('leaves out “${}”')
    expect(literalEnv(['/img/$X/${X}'], env, 'linux').refused[0].why).toBe('reads “$X” and “${X}” as the same environment variable')
  })

  it('on Windows leaves $ alone and refuses only a %NAME% that is set', () => {
    const env = { TEMP: 'C:\\Temp', Path: 'C:\\Windows' }
    expect(literalEnv(['D:\\img\\$Recycle.Bin', 'D:\\img\\%NOTSET%\\x'], env, 'win32')).toEqual({ env: {}, refused: [] })
    expect(literalEnv(['D:\\img\\%temp%\\x'], env, 'win32').refused).toEqual([{ value: 'D:\\img\\%temp%\\x', why: 'replaces “%temp%” with the value of the environment variable TEMP' }])
  })
})

describe('the command THOR UI shows', () => {
  it('sets the variables for THOR first, as a shell would', () => {
    expect(formatCommand('./thor-macosx', ['--path', '/img/$Recycle.Bin'], 'darwin', { Recycle: '$Recycle' })).toBe("Recycle='$Recycle' ./thor-macosx --path '/img/$Recycle.Bin'")
    expect(formatCommand('thor64.exe', ['--path', 'D:\\$Recycle.Bin'], 'win32', {})).toBe('thor64.exe --path "D:\\$Recycle.Bin"')
  })

  it('lists the values THOR expands: evidence, host name and results', () => {
    const cfg = {
      id: 'abc',
      mode: 'lab',
      rewriteHostname: true,
      sourceHostname: '$Recycle.Bin',
      roots: [{ path: '/img/$Recycle.Bin' }],
      mappings: [],
      targetOs: 'auto',
      threads: 1,
      excludePaths: ['/img/$Recycle.Bin/x'],
      outputDir: '/results/_Recycle.Bin_1',
      auditTrail: true
    } as unknown as RunConfig
    const values = expandedValues(cfg)
    expect(values).toContain('/img/$Recycle.Bin')
    expect(values).toContain('$Recycle.Bin')
    // The results files are joined the way this system joins paths (backslashes on Windows).
    expect(values).toContain(path.join('/results/_Recycle.Bin_1', 'thor.jsonl'))
    expect(values).toContain(path.join('/results/_Recycle.Bin_1', 'audit.jsonl.gz'))
    // Exclusions are not expanded by THOR, so they are not in the list.
    expect(values).not.toContain('/img/$Recycle.Bin/x')
  })
})
