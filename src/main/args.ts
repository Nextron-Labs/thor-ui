import path from 'node:path'
import type { RunConfig } from '../shared/types'
import { inferTargetOs, serializeMapping } from './pathmap'

export interface RunPaths {
  jsonl: string
  html: string
  text: string
  audit: string
  stdout: string
}

export function runPaths(cfg: RunConfig): RunPaths {
  return {
    jsonl: path.join(cfg.outputDir, 'thor.jsonl'),
    html: path.join(cfg.outputDir, 'thor.html'),
    text: path.join(cfg.outputDir, 'thor.log'),
    audit: path.join(cfg.outputDir, 'audit.jsonl.gz'),
    stdout: path.join(cfg.outputDir, 'process-output.txt')
  }
}

/** Single place that turns a validated RunConfig into THOR arguments (argument array, never a shell string). */
export function buildArgs(cfg: RunConfig): string[] {
  if (cfg.roots.length === 0) throw new Error('No scan roots')
  const p = runPaths(cfg)
  const args = ['--lab']
  for (const r of cfg.roots) args.push('--path', r.path)
  const os = cfg.targetOs === 'auto' ? inferTargetOs(cfg.mappings) : cfg.targetOs
  if (os !== 'auto') args.push('--target-os', os)
  for (const m of cfg.mappings) args.push('--path-remap', serializeMapping(m))
  args.push('--overwrite-hostname', cfg.sourceHostname)
  args.push('--scan-id', `lab-${cfg.id}`)
  args.push('--threads', String(Math.max(1, Math.floor(cfg.threads))))
  if (cfg.fileSizeLimit) args.push('--file-size-limit', cfg.fileSizeLimit)
  for (const e of cfg.excludePaths) args.push('--exclude-path', e)
  args.push('--output-directory', cfg.outputDir)
  args.push('--json', p.jsonl, '--html', p.html, '--text', p.text)
  args.push('--no-csv')
  if (cfg.auditTrail) args.push('--audit-trail', p.audit)
  args.push('--silent')
  return args
}

export function redactedCommand(binary: string, cfg: RunConfig): string {
  const q = (s: string) => (/[\s"']/.test(s) ? JSON.stringify(s) : s)
  return [binary, ...buildArgs(cfg)].map(q).join(' ')
}
