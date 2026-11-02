import { describe, expect, it } from 'vitest'
import { buildArgs, formatCommand } from '../src/main/args'
import { addArgs, CUSTOM_FLAGS_MAX_ARGS, CUSTOM_FLAGS_MAX_CHARS, checkFlagsText, flagProblems, hasArgs, parseCustomFlags, showFlags, SUGGESTED_FLAGS, takeFileSizeLimit } from '../src/shared/customFlags'
import type { RunConfig } from '../src/shared/types'

// Typographic characters are built from their codes, so that no invisible or look-alike character sits in this file.
const EM_DASH = String.fromCharCode(0x2014)
const EN_DASH = String.fromCharCode(0x2013)
const NBSP = String.fromCharCode(0xa0)
const LEFT_QUOTE = String.fromCharCode(0x201c)
const RIGHT_QUOTE = String.fromCharCode(0x201d)

const args = (text: string) => parseCustomFlags(text).args

describe('splitting the text into arguments', () => {
  it('splits at spaces, tabs and new lines, however many', () => {
    expect(args('--low-priority   --timeout\t24\n--no-html\r\n  --no-csv ')).toEqual(['--low-priority', '--timeout', '24', '--no-html', '--no-csv'])
  })
  it('takes a pasted non-breaking space for a space (a web page puts them where a space was)', () => {
    expect(args(`--timeout${NBSP}24`)).toEqual(['--timeout', '24'])
  })
  it('has no arguments for no text', () => {
    expect(args('')).toEqual([])
    expect(args(' \n\t ')).toEqual([])
  })
  it('keeps what is in double or single quotes together, and the other kind of quote is an ordinary character', () => {
    expect(args('--stats-csv "C:\\Case 12\\stats.csv"')).toEqual(['--stats-csv', 'C:\\Case 12\\stats.csv'])
    expect(args("--x 'a b'")).toEqual(['--x', 'a b'])
    expect(args(`--x "it's here"`)).toEqual(['--x', "it's here"])
    expect(args(`--x 'say "hi"'`)).toEqual(['--x', 'say "hi"'])
  })
  it('joins quoted and bare parts that touch, as a shell does', () => {
    expect(args('--stats-csv="C:\\My Dir\\s.csv"')).toEqual(['--stats-csv=C:\\My Dir\\s.csv'])
    expect(args('a"b c"d')).toEqual(['ab cd'])
  })
  it('keeps an empty quoted argument', () => {
    expect(args('--x ""')).toEqual(['--x', ''])
  })
  it('gives a backslash no meaning of its own: Windows paths stay as typed, also before a closing quote', () => {
    expect(args('--x C:\\Evidence\\out')).toEqual(['--x', 'C:\\Evidence\\out'])
    expect(args('--x "C:\\Evidence 1\\"')).toEqual(['--x', 'C:\\Evidence 1\\'])
    expect(args('--exclude-component a\\ b')).toEqual(['--exclude-component', 'a\\', 'b'])
  })
  it('says where a quote is never closed, and what to do about an apostrophe', () => {
    const r = parseCustomFlags('--stats-csv "C:\\Case 12\\stats.csv')
    expect(r.args).toEqual([])
    expect(r.error).toBe(`A double quote opens before ${LEFT_QUOTE}C:\\Case 12\\stats.csv${RIGHT_QUOTE} and is never closed.`)
    expect(parseCustomFlags("--x it's").error).toBe(`A single quote opens before ${LEFT_QUOTE}s${RIGHT_QUOTE} and is never closed. An apostrophe inside an argument needs the argument in double quotes, as in "it's".`)
    expect(parseCustomFlags('--x "').error).toBe('A double quote opens at the very end and is never closed.')
    expect(parseCustomFlags(`--x "${'y'.repeat(40)}`).error).toContain(`${'y'.repeat(24)}…`) // a long rest is cut short
  })
  it('refuses control characters, a text that is too long and too many arguments', () => {
    expect(parseCustomFlags(`--x ${String.fromCharCode(0)}`).error).toMatch(/control character \(code 0\)/)
    expect(parseCustomFlags('-'.repeat(CUSTOM_FLAGS_MAX_CHARS + 1)).error).toMatch(/longer than/)
    expect(parseCustomFlags(Array.from({ length: CUSTOM_FLAGS_MAX_ARGS + 1 }, () => '-x').join(' ')).error).toMatch(/is the most/)
  })
  it('reads back what it shows: arguments with spaces or quotes are quoted again', () => {
    const list = ['--low-priority', '--stats-csv', 'C:\\Case 12\\s.csv', '', 'say "hi"', "it's"]
    expect(showFlags(list)).toBe(`--low-priority --stats-csv "C:\\Case 12\\s.csv" "" 'say "hi"' "it's"`)
    expect(args(showFlags(list))).toEqual(list)
  })
})

describe('what THOR UI does not take', () => {
  const problems = (text: string) => checkFlagsText(text).problems

  it('accepts the flags a person adds for every scan', () => {
    for (const text of [
      '--low-priority --timeout 24',
      '--no-html --no-csv',
      '--sigma-ruleset core+ --exclude-component DeepDive,Amcache',
      '-x 60 --alert-reason-limit 5 --match-limit 1000',
      '--log-object file --archive-depth 6 --follow-symlinks',
      '--stats-csv "C:\\Case 12\\stats.csv" --min=60',
      '--made-up-flag x' // a flag THOR UI has never heard of is for THOR to judge
    ]) {
      expect(problems(text), text).toEqual([])
    }
  })

  it('refuses what the New scan page and Settings control, and says where to set it', () => {
    expect(problems('--path /evidence')[0]).toMatch(/^--path is not accepted here\. .*New scan page/)
    expect(problems('--exclude-path x')[0]).toMatch(/New scan page.*Advanced.*evidence directory/)
    expect(problems('--threads 4')[0]).toMatch(/--threads is not accepted here\. .*Performance/)
    expect(problems('--cpu-limit 50')[0]).toMatch(/CPU budget/)
    expect(problems('--audit-trail x.zst')[0]).toMatch(/Audit trail/)
    for (const f of ['--path-remap', '--target-os', '--overwrite-hostname', '--scan-id', '--lab']) expect(problems(`${f} x`), f).toHaveLength(1)
  })

  it('refuses the result files and the live view, which THOR UI reads, but not leaving the HTML report or the CSV out', () => {
    for (const f of ['--json', '--no-json', '--html', '--text', '--csv', '--output-directory', '--progress-output', '--command-pipe', '--encryption-key']) expect(problems(`${f} x`), f).toHaveLength(1)
    expect(problems('--json x')[0]).toMatch(/--no-html or --no-csv/)
    expect(problems('--no-html --no-csv')).toEqual([])
  })

  it('refuses flags that only print something', () => {
    for (const f of ['--help', '-h', '--version', '--list-licenses', '--list-signatures', '--completions', '--config-preview']) expect(problems(`${f} long`)[0], f).toMatch(/stops without scanning/)
  })

  it('refuses keys, tokens and passwords, which would be saved as plain text and recorded with every scan', () => {
    for (const f of ['--vt-key', '--management-center-token', '--portal-api-key', '--remote-password']) expect(problems(`${f} secret`)[0], f).toMatch(/keeps no keys, tokens or passwords.*config\/thor\.yml/)
  })

  it('knows a flag in every form it can be written: --name=value, short names, short names with the value attached', () => {
    expect(problems('--path=/evidence')).toHaveLength(1)
    expect(problems('-p /evidence')[0]).toMatch(/^-p is not accepted here/)
    expect(problems('-p/evidence')[0]).toMatch(/^-p is not accepted here/)
    expect(problems('-c 50')).toHaveLength(1)
    expect(problems('-e out')).toHaveLength(1)
    expect(problems('-x 60')).toEqual([]) // minimum score: nothing THOR UI relies on
    expect(problems('--threads -2')).toHaveLength(1) // a negative number is the value of --threads, not a flag
    expect(problems('--timeout -2')).toEqual([])
  })

  it('names a flag once, however often it is typed, and every one of several', () => {
    expect(problems('--path a --path b')).toHaveLength(1)
    expect(problems('--path a --threads 2 --json x')).toHaveLength(3)
  })

  it('asks for flags, not the name of the program in front of them', () => {
    expect(problems('thor64.exe --low-priority')[0]).toMatch(/does not start with a hyphen.*without the name of the THOR program/)
    expect(problems('./thor-macosx --low-priority')).toHaveLength(1)
    expect(problems('--low-priority')).toEqual([])
  })

  it('recognizes what a word processor or a web page turns the typing into', () => {
    expect(problems(`${EM_DASH}low-priority`)[0]).toMatch(/starts with a long dash/)
    expect(problems(`${EN_DASH}${EN_DASH}timeout 24`)[0]).toMatch(/starts with a long dash/)
    expect(problems(`--stats-csv ${LEFT_QUOTE}C:\\Case 12\\s.csv${RIGHT_QUOTE}`).join(' ')).toMatch(/curly quote/)
    // A curly apostrophe inside a name is a name, not a mistake.
    expect(problems(`--log-object O${String.fromCharCode(0x2019)}Brien`)).toEqual([])
  })

  it('has THOR UI nothing against an empty text, and one message when the text cannot be read at all', () => {
    expect(checkFlagsText('')).toEqual({ args: [], problems: [] })
    const bad = checkFlagsText('--x "never closed')
    expect(bad.args).toEqual([])
    expect(bad.problems).toHaveLength(1)
  })
})

describe('common flags that Settings offers', () => {
  it('are the ones that were asked for, THOR 10’s --printshim as --log-object first and Sigma at low, not at the medium that deep scans have already', () => {
    expect(SUGGESTED_FLAGS.map((s) => showFlags(s.args))).toEqual([
      '--log-object "shim cache entry:all"',
      '--sigma-threshold low',
      '--timestamp-utc',
      '--truncate 0',
      '--alert-reason-limit 0',
      '--file-size-limit 256MB',
      '--cross-platform-paths',
      '--memory-dumps'
    ])
    expect(SUGGESTED_FLAGS[0].what).toMatch(/--printshim/)
    expect(SUGGESTED_FLAGS.filter((s) => /already do this/.test(s.what)).map((s) => s.args[0])).toEqual(['--alert-reason-limit', '--cross-platform-paths', '--memory-dumps'])
    expect(SUGGESTED_FLAGS.some((s) => s.args.includes('--wsl'))).toBe(false)
  })
  it('are not refused by THOR UI, and are read back as the arguments they were', () => {
    for (const s of SUGGESTED_FLAGS) {
      expect(flagProblems(s.args), s.args.join(' ')).toEqual([])
      expect(parseCustomFlags(showFlags(s.args)).args).toEqual(s.args)
    }
  })
  it('are found in the text however it was written, and only as a whole', () => {
    const shim = SUGGESTED_FLAGS[0].args
    expect(hasArgs(parseCustomFlags('--low-priority\n--log-object "shim cache entry:all"').args, shim)).toBe(true)
    expect(hasArgs(parseCustomFlags("--log-object 'shim cache entry:all' --truncate 0").args, shim)).toBe(true)
    expect(hasArgs(parseCustomFlags('--log-object file').args, shim)).toBe(false) // the flag with another value is another setting
    expect(hasArgs(parseCustomFlags('--log-object').args, shim)).toBe(false)
    const truncate = SUGGESTED_FLAGS.find((s) => s.args[0] === '--truncate')!.args
    expect(hasArgs(parseCustomFlags('--truncate 0').args, truncate)).toBe(true)
    expect(hasArgs(parseCustomFlags('--truncate 2048').args, truncate)).toBe(false)
    expect(hasArgs([], shim)).toBe(false)
  })
  it('are added on a line of their own, after what is there, and make the text they are found in', () => {
    expect(addArgs('', ['--timestamp-utc'])).toBe('--timestamp-utc')
    expect(addArgs('  \n', ['--timestamp-utc'])).toBe('--timestamp-utc')
    expect(addArgs('--low-priority --timeout 24\n\n', SUGGESTED_FLAGS[0].args)).toBe('--low-priority --timeout 24\n--log-object "shim cache entry:all"')
    let text = ''
    for (const s of SUGGESTED_FLAGS) text = addArgs(text, s.args)
    expect(parseCustomFlags(text).args).toEqual(SUGGESTED_FLAGS.flatMap((s) => s.args))
    expect(SUGGESTED_FLAGS.every((s) => hasArgs(parseCustomFlags(text).args, s.args))).toBe(true)
    expect(checkFlagsText(text).problems).toEqual([])
  })
})

const cfg = (o: Partial<RunConfig> = {}): RunConfig => ({
  id: 'abc', evidenceLabel: 'x', sourceHostname: 'WKS001', roots: [{ path: '/mnt/image1' }], mappings: [{ current: '/mnt/image1', original: 'C:\\' }], targetOs: 'auto', threads: 4,
  excludePaths: ['\\\\Windows\\\\'], fileSizeLimit: '200MB', rewriteHostname: true, auditTrail: true, outputDir: '/tmp/out', createdAt: '', ...o
})

describe('custom flags on the command line of a scan', () => {
  it('come last, after what THOR UI sets, and in the order they were typed', () => {
    const a = buildArgs(cfg({ customFlags: ['--low-priority', '--timeout', '24'] }), { progressOutput: '/tmp/out/progress.jsonl', commandPipe: '/tmp/x/c.sock', cpuLimit: 50 })
    expect(a.slice(-4)).toEqual(['--silent', '--low-priority', '--timeout', '24'])
    expect(a.indexOf('--low-priority')).toBeGreaterThan(a.indexOf('--command-pipe'))
  })
  it('add nothing when there are none, and leave a scan without them as it was', () => {
    const plain = buildArgs(cfg())
    expect(buildArgs(cfg({ customFlags: [] }))).toEqual(plain)
    expect(buildArgs(cfg({ customFlags: undefined }))).toEqual(plain)
    expect(plain[plain.length - 1]).toBe('--silent')
  })
  it('reach THOR as the arguments they are, and are quoted for a shell in the recorded command', () => {
    const a = buildArgs(cfg({ customFlags: ['--stats-csv', 'C:\\Case 12\\s.csv', '--log-object', "it's"] }))
    expect(a.slice(-4)).toEqual(['--stats-csv', 'C:\\Case 12\\s.csv', '--log-object', "it's"])
    expect(formatCommand('/opt/thor/thor-macosx', a, 'darwin')).toMatch(/--stats-csv 'C:\\Case 12\\s\.csv' --log-object 'it'\\''s'$/)
    expect(formatCommand('C:\\thor\\thor64.exe', a, 'win32')).toMatch(/--stats-csv "C:\\Case 12\\s\.csv" --log-object "it's"$/)
  })
  it('never contain a flag THOR UI sets itself: every flag buildArgs adds is either refused for custom flags or a preset that they may replace', () => {
    const all = buildArgs(cfg({ mode: 'filescan', rewriteHostname: true, mappings: [{ current: '/mnt/image1', original: 'C:\\' }], targetOs: 'Windows' }), {
      progressOutput: '/tmp/out/progress.jsonl',
      commandPipe: '/tmp/x/c.sock',
      cpuLimit: 50
    })
    const lab = buildArgs(cfg({ mode: 'lab' }), { progressOutput: '/tmp/out/progress.jsonl', commandPipe: '/tmp/x/c.sock', cpuLimit: 50 })
    const flags = [...new Set([...all, ...lab].filter((a) => a.startsWith('-')))]
    const allowed = flags.filter((f) => flagProblems([f]).length === 0)
    // The presets of file scan mode and the options that change nothing for THOR UI. A new flag in buildArgs that is not in this list must be
    // decided about: refuse it for custom flags (shared/customFlags.ts), or add it here.
    // (--file-size-limit is one of the options: a limit in the custom flags is taken over as the scan's own, see takeFileSizeLimit.)
    expect(allowed.sort()).toEqual(['--alert-reason-limit', '--cross-platform-paths', '--deep', '--file-size-limit', '--match-limit', '--no-resource-check', '--no-thordb', '--silent', '-a'].sort())
  })
})

describe('a file size limit among the custom flags', () => {
  it('is not refused, in any of the spellings THOR reads', () => {
    for (const f of ['--file-size-limit 256MB', '--file-size-limit=256MB', '--max_file_size 256MB', '--max-file-size 0']) expect(flagProblems(args(f)), f).toEqual([])
  })
  it('is taken out of the arguments and becomes the limit of the scan, the last one given', () => {
    expect(takeFileSizeLimit(args('--low-priority\n--file-size-limit 256MB\n--timeout 24'))).toEqual({ args: ['--low-priority', '--timeout', '24'], limit: '256MB' })
    expect(takeFileSizeLimit(args('--file-size-limit=1GB --max_file_size 512MB'))).toEqual({ args: [], limit: '512MB' })
    expect(takeFileSizeLimit(args('--file-size-limit 0')).limit).toBe('0')
  })
  it('leaves everything else alone, and a flag without a value for THOR to refuse', () => {
    expect(takeFileSizeLimit(args('--low-priority --timeout 24'))).toEqual({ args: ['--low-priority', '--timeout', '24'] })
    expect(takeFileSizeLimit(args('--timeout 24 --file-size-limit'))).toEqual({ args: ['--timeout', '24', '--file-size-limit'] })
    expect(takeFileSizeLimit([])).toEqual({ args: [] })
  })
  it('reaches THOR once, where THOR UI puts the limit of a scan, and the common flag adds to a text that is read back whole', () => {
    const { args: rest, limit } = takeFileSizeLimit(args(addArgs('--timeout 24', SUGGESTED_FLAGS.find((s) => s.args[0] === '--file-size-limit')!.args)))
    const a = buildArgs(cfg({ fileSizeLimit: limit, customFlags: rest }))
    expect(a.filter((x) => x === '--file-size-limit')).toHaveLength(1)
    expect(a[a.indexOf('--file-size-limit') + 1]).toBe('256MB')
    expect(a.slice(-3)).toEqual(['--silent', '--timeout', '24'])
  })
})
