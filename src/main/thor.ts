import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LicenseInfo, ThorInfo } from '../shared/types'

export function findBinary(thorDir: string): string | undefined {
  const names = process.platform === 'win32' ? ['thor64.exe', 'thor.exe'] : ['thor-linux-64', 'thor-macosx', 'thor-linux-arm64', 'thor']
  return names.map((n) => path.join(thorDir, n)).find((p) => fs.existsSync(p))
}

function capture(bin: string, args: string[], cwd: string, timeoutMs: number): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let out = ''
    const c = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    const t = setTimeout(() => c.kill(), timeoutMs)
    c.stdout.on('data', (d) => (out += d))
    c.stderr.on('data', (d) => (out += d))
    c.on('error', (e) => resolve({ code: null, out: String(e) }))
    c.on('close', (code) => {
      clearTimeout(t)
      resolve({ code, out })
    })
  })
}

/**
 * Validate licenses with THOR itself: a lab scan of an empty temp folder emits "License file found"
 * messages (valid / reason) before doing any work. No evidence is touched.
 */
export interface ProbeResult {
  /** Only licenses THOR reported on (it logs them when they are rejected). */
  licenses: LicenseInfo[]
  messages: { level: string; message: string }[]
  /** True when the probe scan started without a license error. THOR logs nothing for an accepted license. */
  usable: boolean
}

export async function probeLicenses(
  thorDir: string,
  extraArgs: string[] = []
): Promise<ProbeResult> {
  const bin = findBinary(thorDir)
  if (!bin) return { licenses: [], messages: [], usable: false }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-probe-'))
  const empty = path.join(tmp, 'empty')
  fs.mkdirSync(empty)
  const json = path.join(tmp, 'p.jsonl')
  try {
    await capture(
      bin,
      ['--lab', '--path', empty, '--overwrite-hostname', 'license-check', '--threads', '1', '--json', json, '--no-html', '--no-csv', '--silent', '--output-directory', tmp, ...extraArgs],
      thorDir,
      120_000
    )
    const licenses: LicenseInfo[] = []
    const messages: { level: string; message: string }[] = []
    if (fs.existsSync(json)) {
      for (const line of fs.readFileSync(json, 'utf8').split('\n')) {
        if (!line.trim()) continue
        try {
          const o = JSON.parse(line)
          const f = o.fields?.file
          if (o.message === 'License file found' && f) {
            licenses.push({ path: f.path, type: f.type, owner: f.owner, expires: f.expires, valid: !!f.valid, reason: f.reason })
          } else if (o.meta?.level === 'Error' || o.meta?.level === 'Warning') {
            messages.push({ level: o.meta.level, message: String(o.message) })
          }
        } catch {
          /* ignore */
        }
      }
    }
    const usable = fs.existsSync(json) && !messages.some((m) => m.level === 'Error' && /licen/i.test(m.message))
    return { licenses, messages, usable }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

export async function getThorInfo(thorDir: string, withLicenses: boolean): Promise<ThorInfo> {
  const workstationHostname = os.hostname()
  const bin = thorDir ? findBinary(thorDir) : undefined
  if (!bin) return { ok: false, error: 'No THOR executable found in the selected folder', licenses: [], workstationHostname }
  const v = await capture(bin, ['--version'], thorDir, 20_000)
  if (v.code !== 0) return { ok: false, binary: bin, error: `THOR did not start: ${v.out.split('\n')[0]}`, licenses: [], workstationHostname }
  const version = v.out.split('\n').slice(0, 2).join(' ').trim()
  const probe = withLicenses ? await probeLicenses(thorDir) : undefined
  return { ok: true, binary: bin, version, licenses: probe?.licenses ?? [], licenseUsable: probe?.usable, workstationHostname }
}

/**
 * Portal retrieval through THOR itself. The key goes into a 0600 temp YAML (--config) so it never
 * appears on a command line; the file is deleted afterwards.
 * existingOnly=true maps to --portal-existing-license (download only, never issues a new license).
 */
export async function portalRetrieve(
  thorDir: string,
  apiKey: string,
  opts: { existingOnly: boolean; contracts?: string }
): Promise<ProbeResult> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-cfg-'))
  const cfg = path.join(dir, 'portal.yml')
  const yaml = [`portal-api-key: ${JSON.stringify(apiKey)}`]
  if (opts.contracts) yaml.push(`portal-contracts: ${JSON.stringify(opts.contracts)}`)
  if (opts.existingOnly) yaml.push('portal-existing-license: true')
  fs.writeFileSync(cfg, yaml.join('\n') + '\n', { mode: 0o600 })
  try {
    return await probeLicenses(thorDir, ['--config', cfg])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export function importLicenseFile(thorDir: string, file: string): string {
  if (!/\.lic$/i.test(file)) throw new Error('Select a .lic file')
  const dest = path.join(thorDir, path.basename(file))
  if (fs.existsSync(dest) && !fs.readFileSync(dest).equals(fs.readFileSync(file))) {
    throw new Error(`A different license named ${path.basename(file)} already exists in the THOR folder`)
  }
  fs.copyFileSync(file, dest)
  return dest
}
