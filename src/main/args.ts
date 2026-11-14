import path from 'node:path'
import { rewritesHostname, scanModeOf } from '../shared/mode'
import { rootText } from '../shared/scanForm'
import { DEEP_FILE_SIZE_LIMIT } from '../shared/sizelimit'
import type { RunConfig } from '../shared/types'
import { inferTargetOs, serializeMapping } from './pathmap'
import { literalEnv } from './thorEnv'

export interface RunPaths {
  jsonl: string
  html: string
  text: string
  csv: string
  progress: string
  usage: string
  skipped: string
  /** What the reader decided about the findings: exclusion filters and relevant marks (see triage.ts). */
  triage: string
  audit: string
  stdout: string
}

export function runPaths(cfg: RunConfig): RunPaths {
  return {
    jsonl: path.join(cfg.outputDir, 'thor.jsonl'),
    html: path.join(cfg.outputDir, 'thor.html'),
    text: path.join(cfg.outputDir, 'thor.log'),
    csv: path.join(cfg.outputDir, 'thor.csv'),
    progress: path.join(cfg.outputDir, 'progress.jsonl'),
    usage: path.join(cfg.outputDir, 'usage.jsonl'),
    skipped: path.join(cfg.outputDir, 'skipped-elements.jsonl'),
    triage: path.join(cfg.outputDir, 'triage.json'),
    audit: path.join(cfg.outputDir, 'audit.jsonl.gz'),
    stdout: path.join(cfg.outputDir, 'process-output.txt')
  }
}

/** Launch options that depend on the machine and on what this THOR build understands, not on the scan itself. */
export interface LaunchOptions {
  /** File THOR writes its JSON progress stream to (hidden flag --progress-output). */
  progressOutput?: string
  /** Socket or pipe THOR connects back to for live commands (hidden flag --command-pipe). */
  commandPipe?: string
  /** CPU limit, percent of the whole computer (--cpu-limit). */
  cpuLimit?: number
}

/**
 * What lab mode (--lab) switches on by itself, spelled out for the file scan module, as the THOR manual's "Filescan" fallback does for
 * licenses without lab mode. Every license allows these flags, THOR Lite included; they were checked against THOR Lite 11.0.0-rc.1.
 */
export const FILESCAN_PRESETS = [
  '-a', 'Filescan', // only the file system
  '--deep', // every file whatever its extension or header, with the larger file size limit
  '--no-resource-check', // no throttling: this is a forensic workstation
  '--cross-platform-paths', // IOCs match whatever path style the evidence has
  '--no-thordb', // an evidence scan leaves no scan database behind
  '--alert-reason-limit', '0', // every reason of a match, not only the first ones
  '--match-limit', '0' // no limit on how often a rule or IOC can match
]

/**
 * THOR reads --path, --path-remap and --exclude-path as lists separated by commas (the manual's `<path1,path2,...>`), in CSV: a value that
 * holds a comma or a quote has to be quoted, with the quotes inside doubled. Without that a folder called "Case 12, laptop" becomes two
 * paths that do not exist, and the pattern Windo{1,3}ws is cut in two.
 */
export const listValue = (v: string) => (/[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)

/** Single place that turns a validated RunConfig into THOR arguments (argument array, never a shell string). */
export function buildArgs(cfg: RunConfig, opts: LaunchOptions = {}): string[] {
  if (cfg.roots.length === 0) throw new Error('No scan roots')
  const p = runPaths(cfg)
  const mode = scanModeOf(cfg)
  const args = mode === 'lab' ? ['--lab'] : [...FILESCAN_PRESETS]
  // The suffix goes inside the quoted value: THOR splits the list first, then reads :NOWALK at the end of each path.
  for (const r of cfg.roots) args.push('--path', listValue(rootText(r)))
  const os = cfg.targetOs === 'auto' ? inferTargetOs(cfg.mappings) : cfg.targetOs
  if (os !== 'auto') args.push('--target-os', os)
  for (const m of cfg.mappings) args.push('--path-remap', listValue(serializeMapping(m)))
  if (rewritesHostname(cfg)) args.push('--overwrite-hostname', cfg.sourceHostname)
  args.push('--scan-id', `${mode === 'lab' ? 'lab' : 'scan'}-${cfg.id}`)
  args.push('--threads', String(Math.max(1, Math.floor(cfg.threads))))
  if (opts.cpuLimit) args.push('--cpu-limit', String(Math.round(opts.cpuLimit)))
  const sizeLimit = cfg.fileSizeLimit ?? (mode === 'filescan' ? DEEP_FILE_SIZE_LIMIT : undefined)
  if (sizeLimit) args.push('--file-size-limit', sizeLimit)
  for (const e of cfg.excludePaths) args.push('--exclude-path', listValue(e))
  args.push('--output-directory', cfg.outputDir)
  // Every output gets an explicit file name, so this application knows where each one is without guessing: THOR's own default
  // names contain the host name and a time stamp. (The CSV lists file hashes and scores.)
  args.push('--json', p.jsonl, '--html', p.html, '--text', p.text, '--csv', p.csv)
  if (cfg.auditTrail) args.push('--audit-trail', p.audit)
  // Hidden THOR flag: a JSON progress stream. Only passed when this THOR build was checked to understand it.
  if (opts.progressOutput) args.push('--progress-output', opts.progressOutput)
  if (opts.commandPipe) args.push('--command-pipe', opts.commandPipe)
  args.push('--silent')
  // The custom flags (Settings → Advanced) come last, as they were checked (see checkCustomFlags). A flag given twice takes its later
  // value, so these can replace what this application presets in file scan mode (--alert-reason-limit, --match-limit); a list such as
  // --exclude-component adds to what is there. What THOR UI sets from its own controls is refused before it gets here (shared/customFlags.ts).
  if (cfg.customFlags?.length) args.push(...cfg.customFlags)
  return args
}

/**
 * The values of buildArgs that THOR runs through its environment expansion (see thorEnv.ts): the evidence directories, the host name, the
 * results folder and files. The custom flags are left out on purpose: whoever writes $HOME there may mean it.
 */
export function expandedValues(cfg: RunConfig): string[] {
  const p = runPaths(cfg)
  return [
    ...cfg.roots.map(rootText),
    ...(rewritesHostname(cfg) ? [cfg.sourceHostname] : []),
    cfg.outputDir,
    p.jsonl,
    p.html,
    p.text,
    p.csv,
    ...(cfg.auditTrail ? [p.audit] : [])
  ]
}

export function redactedCommand(binary: string, cfg: RunConfig, opts: LaunchOptions = {}, form: 'shell' | 'powershell' = 'shell'): string {
  const args = buildArgs(cfg, opts)
  return form === 'powershell' ? formatPowerShell(binary, args) : formatCommand(binary, args, process.platform, literalEnv(expandedValues(cfg), process.env).env)
}

/**
 * The command for PowerShell, which Windows opens by default: every argument a single-quoted string, in which $, ( ) and backticks are
 * plain characters. The form for the Command Prompt (formatCommand) pasted into PowerShell ran $(…) in a path (audit L-16). PowerShell
 * 7.3 and later hand an argument with double quotes in it (a list value with a comma) to THOR as it is; Windows PowerShell 5.1 drops them.
 */
export const powerShellQuote = (arg: string) => `'${arg.replace(/['\u2018\u2019\u201a\u201b]/g, (q) => q + q)}'`
export function formatPowerShell(binary: string, args: string[]): string {
  return ['&', ...[binary, ...args].map(powerShellQuote)].join(' ')
}

/**
 * One argument the way the shell of this system reads it, so that the command can be pasted and hands THOR exactly these arguments.
 * POSIX shells: single quotes, in which a backslash is just a backslash (a pattern such as \\Windows\\ stays as it was typed). Windows: double
 * quotes, with the rules of CommandLineToArgvW (backslashes count only in front of a quote).
 */
export function shellQuote(arg: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    if (/^[\w@%+=:,./\\-]+$/.test(arg)) return arg
    let out = '"'
    let slashes = 0
    for (const ch of arg) {
      if (ch === '\\') slashes++
      else if (ch === '"') {
        out += `${'\\'.repeat(slashes * 2 + 1)}"`
        slashes = 0
      } else {
        out += '\\'.repeat(slashes) + ch
        slashes = 0
      }
    }
    return `${out}${'\\'.repeat(slashes * 2)}"`
  }
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`
}

/**
 * Format the recorded argument array without rebuilding it from a configuration that may since have moved. The variables THOR was started
 * with to keep a $ in a path come first, as a shell sets them for one command (NAME='value' thor …).
 */
export function formatCommand(binary: string, args: string[], platform: NodeJS.Platform = process.platform, env: Record<string, string> = {}): string {
  const vars = platform === 'win32' ? [] : Object.entries(env).map(([k, v]) => `${k}=${shellQuote(v, platform)}`)
  return [...vars, ...[binary, ...args].map((a) => shellQuote(a, platform))].join(' ')
}
