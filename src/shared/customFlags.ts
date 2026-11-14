/**
 * Custom THOR flags: text typed under Settings → Advanced that is added to the command line of every scan.
 *
 * The text is split into arguments the way a shell splits a line, without its escape characters: white space (spaces, tabs, new
 * lines) separates arguments, and a pair of single or double quotes keeps what is between them together, so an argument with spaces
 * can be written "C:\Evidence 1\out". A backslash is an ordinary character, because Windows paths are full of them. The arguments
 * go to THOR as an array; no shell ever reads them.
 *
 * THOR UI refuses the flags it sets itself or depends on (the evidence paths, the result files, the CPU limit), the flags that only
 * make THOR print something and stop, and the flags that carry a key or a password. What is left is up to THOR, which is asked to
 * check the flags before a scan starts (checkCustomFlags in main/thor.ts).
 */

export const CUSTOM_FLAGS_MAX_CHARS = 4000
export const CUSTOM_FLAGS_MAX_ARGS = 200

export interface ParsedFlags {
  args: string[]
  /** The text cannot be split into arguments: a quote is never closed, a control character, too long. */
  error?: string
}

/** A short piece of the text, to point at where something went wrong. */
const excerpt = (s: string) => (s.length > 24 ? `${s.slice(0, 24)}…` : s)

export function parseCustomFlags(text: string): ParsedFlags {
  if (text.length > CUSTOM_FLAGS_MAX_CHARS) return { args: [], error: `The text is longer than ${CUSTOM_FLAGS_MAX_CHARS} characters.` }
  // eslint-disable-next-line no-control-regex
  const control = /[\u0000-\u0008\u000e-\u001f\u007f]/.exec(text)
  if (control) return { args: [], error: `The text holds a control character (code ${control[0].charCodeAt(0)}), which cannot be part of a command line.` }
  const args: string[] = []
  let current = ''
  let started = false // an argument is under way; it can still be empty ("")
  let quote: string | undefined
  let quoteAt = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === quote) quote = undefined
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      quoteAt = i
      started = true
    } else if (/\s/.test(ch)) {
      if (started) args.push(current)
      current = ''
      started = false
    } else {
      current += ch
      started = true
    }
  }
  if (quote) {
    const at = excerpt(text.slice(quoteAt + 1))
    return {
      args: [],
      error: `A ${quote === '"' ? 'double' : 'single'} quote opens ${at ? `before “${at}”` : 'at the very end'} and is never closed.${quote === "'" ? ' An apostrophe inside an argument needs the argument in double quotes, as in "it\'s".' : ''}`
    }
  }
  if (started) args.push(current)
  if (args.length > CUSTOM_FLAGS_MAX_ARGS) return { args: [], error: `That makes ${args.length} arguments; ${CUSTOM_FLAGS_MAX_ARGS} is the most.` }
  return { args }
}

/** THOR's own words for what it did not accept, as a sentence of its own: the way this application quotes THOR everywhere. */
export const thorSaid = (problem: string): string => `It reported “${problem}”.`

/** The arguments as one line, quoted where they contain white space or quotes: what a notice shows, and what parseCustomFlags reads back. */
export const showFlags = (args: string[]): string => args.map((a) => (a === '' || /[\s"']/.test(a) ? (a.includes('"') ? `'${a}'` : `"${a}"`) : a)).join(' ')

/** A flag that people often want on every scan. Settings → Advanced lists them, each with a button that adds it to the text. */
export interface SuggestedFlag {
  /** The arguments, as they are added to the text. */
  args: string[]
  /** What it does, in a sentence. */
  what: string
}

/**
 * Checked with THOR 11.0.0-rc.2 (and the June 11.0.0-dev.260609): THOR accepts all of them, and `--log-object "shim cache entry:all"` logged
 * all 158 Shim Cache entries of a Windows SYSTEM hive where it logged none without the flag. `all` after the colon is THOR's alias for no
 * limit (so is leaving the limit out); `unlimited` is refused; a number is the limit. THOR 10 had one flag per object type for this
 * (--printshim, --printamcache); in THOR 11 they are all --log-object.
 *
 * Sigma: the default threshold is high, but a deep scan, which lab mode and the file scan mode of this application are, makes it medium
 * (thorx scanmodes.go; 4016 rules compiled with no flag, with medium and with high, 2393 in a normal scan). So `medium` would change nothing
 * here; `low` loads 4304 rules and `informational` 4328.
 *
 * --alert-reason-limit 0 is what file scan mode presets (args.ts); lab mode leaves THOR's default of 2 (thorx scanmodes.go sets only the file
 * size limit for a deep scan), so there it is a change. --file-size-limit 256MB is above the 200 MB of a deep scan; the limit of the New scan
 * page wins over it (takeFileSizeLimit).
 *
 * The last two are on in both modes already (lab mode sets CrossPlatformPaths itself and file scan mode passes the flag; a deep scan scans
 * memory dumps: the real scans with and without them wrote the same log) and say so. --wsl is not offered: on Windows it adds the WSL
 * distributions installed on the analysis computer itself to the scan, on macOS and Linux it does nothing, and it never looks into the
 * WSL data of the evidence.
 */
export const SUGGESTED_FLAGS: SuggestedFlag[] = [
  { args: ['--log-object', 'shim cache entry:all'], what: 'Log every Shim Cache entry as an info message. This is what --printshim did in THOR 10.' },
  { args: ['--sigma-threshold', 'low'], what: 'Also load Sigma rules of low severity, so that Sigma matches more. Lab and file scans load medium and above; THOR’s own default is high.' },
  { args: ['--timestamp-utc'], what: 'Print timestamps in UTC instead of the local time zone, which helps with timelines.' },
  { args: ['--truncate', '0'], what: 'Do not cut long values in the logs short; THOR stops at 2048 characters by default.' },
  { args: ['--alert-reason-limit', '0'], what: 'Show every reason of a match in the reports, not only the first two, which is THOR’s default. File scans already do this.' },
  { args: ['--file-size-limit', '256MB'], what: 'Read the content of files up to 256 MB. Lab and file scans stop at 200 MB; a higher limit uses more memory. A limit typed on the New scan page wins.' },
  { args: ['--cross-platform-paths'], what: 'Match filename IOCs against Windows and Unix paths alike. Lab and file scans already do this.' },
  { args: ['--memory-dumps'], what: 'Analyze memory dump files found during the scan. Lab and file scans, which are deep scans, already do this.' }
]

/** Whether the arguments contain these, one right after the other: the flag with its value. */
export const hasArgs = (args: string[], wanted: string[]): boolean => args.some((_, i) => wanted.every((w, j) => args[i + j] === w))

/** The text with these arguments added on a line of their own, quoted where they need it. */
export function addArgs(text: string, add: string[]): string {
  const line = showFlags(add)
  const kept = text.replace(/\s+$/, '')
  return kept === '' ? line : `${kept}\n${line}`
}

interface Refusal {
  flags: string[]
  /** Why THOR UI does not take the flag here, and where to do the same instead. */
  why: string
}

/**
 * What cannot be added, and why: THOR 11's names with the aliases its --fullhelp lists (THOR 10's spellings among them), which used to pass
 * (audit L-01). Three kinds: flags THOR UI sets from its own controls, so that
 * the checks and the record of a scan stay right; flags that make THOR do something other than scan the evidence or leave THOR UI
 * without results; and flags that carry secrets, which THOR UI keeps out of its settings file and the record of every scan.
 */
const REFUSALS: Refusal[] = [
  { flags: ['--path', '-p'], why: 'The evidence directories are entered on the New scan page.' },
  { flags: ['--path-remap', '--virtual-map'], why: 'Original locations are entered on the New scan page.' },
  { flags: ['--exclude-path'], why: 'Exclusions are entered on the New scan page, under Advanced. It also checks that a pattern does not match the evidence directory itself.' },
  { flags: ['--target-os'], why: 'The source operating system is chosen on the New scan page, under Advanced.' },
  { flags: ['--overwrite-hostname', '-j'], why: 'The source host name is entered on the New scan page.' },
  { flags: ['--scan-id', '-i'], why: 'THOR UI gives every scan an ID of its own.' },
  { flags: ['--lab'], why: 'THOR UI uses lab mode whenever the license includes it.' },
  { flags: ['--threads'], why: 'Threads are chosen for a scan on the New scan page, under Advanced; without a choice a scan follows the CPU budget under Performance.' },
  { flags: ['--cpu-limit', '-c', '--cpulimit'], why: 'THOR UI sets the CPU limit from the CPU budget under Performance, and changes it while scans run.' },
  { flags: ['--audit-trail'], why: 'The audit trail is switched on under Audit trail, or for one scan on the New scan page.' },
  {
    flags: ['--json', '--jsonfile', '--no-json', '--html', '--htmlfile', '--text', '-l', '--log', '--csv', '-o', '--csvfile', '--output-directory', '-e', '--rebase-dir'],
    why: 'THOR UI reads the results from files it names itself in the scan’s results folder, the JSON log above all. To leave out the HTML report or the CSV, add --no-html or --no-csv.'
  },
  { flags: ['--progress-output', '--command-pipe'], why: 'THOR UI uses this to follow the scan while it runs.' },
  { flags: ['--encryption-key', '--pubkey'], why: 'THOR UI could not read an encrypted log.' },
  {
    flags: [
      '--help', '-h', '--fullhelp', '--version', '--list-licenses',
      '--list-signatures', '--print-signatures', '--list-signatures-json', '--print-signatures-json', '--list-deepscan-criteria', '--print-deepscan-criteria',
      '--completions', '--describe-object-type',
      '--config-preview', '--generate-config', '--collector-config-preview', '--collector-print-config', '--collector-preview', '--collector-dry-run'
    ],
    why: 'THOR prints information with this flag and stops without scanning.'
  },
  {
    flags: ['--vt-key', '--management-center-token', '--asgard-token', '--portal-api-key', '--portal-key', '--remote-password'],
    why: 'THOR UI keeps no keys, tokens or passwords: here they would be saved as plain text and recorded with every scan. THOR reads them from its own configuration, config/thor.yml, too.'
  }
]

const REFUSED = new Map<string, string>(REFUSALS.flatMap((r) => r.flags.map((f) => [f, r.why] as const)))

/** A flag that carries a secret by its name, whether THOR knows it today or not (a key of another service, a later THOR's token). */
const SECRET_NAME = /(?:token|password|passwd|secret|api-?key|apikey)$/i
const SECRET_WHY = REFUSALS[REFUSALS.length - 1].why
/** Why a flag is refused, when it is. */
const refusedWhy = (flag: string) => REFUSED.get(flag) ?? (flag.startsWith('--') && SECRET_NAME.test(flag) ? SECRET_WHY : undefined)

const chars = (...codes: number[]) => codes.map((c) => String.fromCharCode(c)).join('')
/** The dashes a word processor or a web page puts where a hyphen was typed: hyphen, non-breaking hyphen, figure dash, en dash, em dash, horizontal bar, minus sign. */
const TYPOGRAPHIC_DASHES = chars(0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2212)
/** Curly quotes, as the same sources turn straight ones into. */
const TYPOGRAPHIC_QUOTES = chars(0x2018, 0x2019, 0x201a, 0x201c, 0x201d, 0x201e)

/** The flag an argument names, when it names one: --name, --name=value, -x, -xvalue. */
function flagOf(arg: string): string | undefined {
  if (arg.startsWith('--')) {
    const eq = arg.indexOf('=')
    return eq < 0 ? arg : arg.slice(0, eq)
  }
  return /^-[A-Za-z]/.test(arg) ? arg.slice(0, 2) : undefined
}

/** The names THOR reads for the file size limit (`--max_file_size` and `--max-file-size` are aliases). */
const FILE_SIZE_LIMIT_FLAGS = new Set(['--file-size-limit', '--max_file_size', '--max-file-size'])

/**
 * The arguments without the file size limit, and the limit itself (the last one given, as THOR takes the later of two). The limit is a
 * setting of the scan that the Configuration tab, the hand-over and the checks of the limit read, so a limit in the custom flags becomes
 * the scan's own and is passed once, where THOR UI puts it. A flag without a value stays, for THOR to refuse.
 */
export function takeFileSizeLimit(args: string[]): { args: string[]; limit?: string } {
  const rest: string[] = []
  let limit: string | undefined
  for (let i = 0; i < args.length; i++) {
    const flag = flagOf(args[i])
    if (!flag || !FILE_SIZE_LIMIT_FLAGS.has(flag)) {
      rest.push(args[i])
    } else if (args[i].includes('=')) {
      limit = args[i].slice(args[i].indexOf('=') + 1)
    } else if (i + 1 < args.length) {
      limit = args[++i]
    } else {
      rest.push(args[i])
    }
  }
  return { args: rest, ...(limit ? { limit } : {}) }
}

/** Everything that is wrong with these arguments before THOR has been asked, one message per cause. */
export function flagProblems(args: string[]): string[] {
  const problems: string[] = []
  const add = (m: string) => {
    if (!problems.includes(m)) problems.push(m)
  }
  args.forEach((arg, i) => {
    if (i === 0 && !arg.startsWith('-') && !TYPOGRAPHIC_DASHES.includes(arg[0] ?? '')) {
      add(`“${arg}” does not start with a hyphen. Write only the flags, without the name of the THOR program in front.`)
    }
    if (arg && TYPOGRAPHIC_DASHES.includes(arg[0])) {
      add(`“${arg}” starts with a long dash (${arg[0]}), not with hyphens (--). Word processors and web pages swap them in: type the flag again, or paste it as plain text.`)
    }
    if (arg && (TYPOGRAPHIC_QUOTES.includes(arg[0]) || TYPOGRAPHIC_QUOTES.includes(arg[arg.length - 1]))) {
      add(`“${arg}” has a curly quote at its start or end. Keep an argument together with plain quotes (" or ').`)
    }
    const flag = flagOf(arg)
    const why = flag && refusedWhy(flag)
    if (flag && why) add(`${flag} is not accepted here. ${why}`)
    // Short flags written together (-xp is -x -p): a refused one among them is refused too.
    if (flag && !why && /^-[A-Za-z]{2,}/.test(arg) && !arg.includes('=')) {
      for (const c of arg.slice(2).match(/^[A-Za-z]+/)?.[0] ?? '') {
        const w = REFUSED.get(`-${c}`)
        if (w) {
          add(`-${c} (written together with ${flag} in ${arg}) is not accepted here. ${w}`)
          break
        }
      }
    }
  })
  return problems
}

export interface FlagsCheck {
  /** The arguments, when the text could be split. */
  args: string[]
  /** What makes the text unusable, in words for the person who typed it. Empty when THOR UI has nothing against it. */
  problems: string[]
}

/** The text as arguments, and what is wrong with it that THOR UI can tell without asking THOR. */
export function checkFlagsText(text: string): FlagsCheck {
  const parsed = parseCustomFlags(text)
  if (parsed.error) return { args: [], problems: [parsed.error] }
  return { args: parsed.args, problems: flagProblems(parsed.args) }
}
