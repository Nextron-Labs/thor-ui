import path from 'node:path'
import { rewritesHostname, scanModeOf } from '../shared/mode'
import { DEEP_FILE_SIZE_LIMIT } from '../shared/sizelimit'
import type { RunConfig } from '../shared/types'
import { inferTargetOs, serializeMapping } from './pathmap'

export interface RunPaths {
  jsonl: string
  html: string
  text: string
  csv: string
  progress: string
  usage: string
  skipped: string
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

/** Single place that turns a validated RunConfig into THOR arguments (argument array, never a shell string). */
export function buildArgs(cfg: RunConfig, opts: LaunchOptions = {}): string[] {
  if (cfg.roots.length === 0) throw new Error('No scan roots')
  const p = runPaths(cfg)
  const mode = scanModeOf(cfg)
  const args = mode === 'lab' ? ['--lab'] : [...FILESCAN_PRESETS]
  for (const r of cfg.roots) args.push('--path', r.path)
  const os = cfg.targetOs === 'auto' ? inferTargetOs(cfg.mappings) : cfg.targetOs
  if (os !== 'auto') args.push('--target-os', os)
  for (const m of cfg.mappings) args.push('--path-remap', serializeMapping(m))
  if (rewritesHostname(cfg)) args.push('--overwrite-hostname', cfg.sourceHostname)
  args.push('--scan-id', `${mode === 'lab' ? 'lab' : 'scan'}-${cfg.id}`)
  args.push('--threads', String(Math.max(1, Math.floor(cfg.threads))))
  if (opts.cpuLimit) args.push('--cpu-limit', String(Math.round(opts.cpuLimit)))
  const sizeLimit = cfg.fileSizeLimit ?? (mode === 'filescan' ? DEEP_FILE_SIZE_LIMIT : undefined)
  if (sizeLimit) args.push('--file-size-limit', sizeLimit)
  for (const e of cfg.excludePaths) args.push('--exclude-path', e)
  args.push('--output-directory', cfg.outputDir)
  // Every output gets an explicit file name, so this application knows where each one is without guessing: THOR's own default
  // names contain the host name and a time stamp. (The CSV lists file hashes and scores.)
  args.push('--json', p.jsonl, '--html', p.html, '--text', p.text, '--csv', p.csv)
  if (cfg.auditTrail) args.push('--audit-trail', p.audit)
  // Hidden THOR flag: a JSON progress stream. Only passed when this THOR build was checked to understand it.
  if (opts.progressOutput) args.push('--progress-output', opts.progressOutput)
  if (opts.commandPipe) args.push('--command-pipe', opts.commandPipe)
  args.push('--silent')
  return args
}

export function redactedCommand(binary: string, cfg: RunConfig, opts: LaunchOptions = {}): string {
  return formatCommand(binary, buildArgs(cfg, opts))
}

/** Format the recorded argument array without rebuilding it from a configuration that may since have moved. */
export function formatCommand(binary: string, args: string[]): string {
  const q = (s: string) => (/[\s"']/.test(s) ? JSON.stringify(s) : s)
  return [binary, ...args].map(q).join(' ')
}
