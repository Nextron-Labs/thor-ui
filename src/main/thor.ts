import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ALREADY_RUNNING } from '../shared/mode'
import type { DownloadRecord, FlagCheck, LicenseCapabilities, LicenseInfo, ScanMode, ThorInfo } from '../shared/types'
import { FILESCAN_PRESETS } from './args'

/** What docs/manifest.yml of a THOR package says. THOR Lite packages say `lite: true`. */
export interface PackageManifest {
  version?: string
  os?: string
  lite?: boolean
  packageName?: string
  /** The THOR executable, relative to the package folder. */
  thor?: string
  /** thor-util (thor-lite-util in THOR Lite), relative to the package folder. */
  util?: string
}

/** The manifest is generated and flat, so a few patterns read it; that spares a YAML library. */
export function parseManifest(text: string): PackageManifest {
  const unquote = (v: string | undefined) => v?.replace(/^['"]|['"]$/g, '')
  const line = (key: string) => unquote(new RegExp(`^${key}:[ \\t]*(.+?)[ \\t]*$`, 'm').exec(text)?.[1])
  const lite = line('lite')
  return {
    version: line('version'),
    os: line('os'),
    lite: lite === undefined ? undefined : lite === 'true',
    packageName: line('package_name'),
    thor: unquote(/^executables:[ \t]*\r?\n[ \t]+thor:[ \t]*\r?\n[ \t]+-[ \t]+path:[ \t]*(\S+)/m.exec(text)?.[1]),
    util: unquote(/^[ \t]+thor_util:[ \t]*\r?\n[ \t]+-[ \t]+path:[ \t]*(\S+)/m.exec(text)?.[1])
  }
}

export function readManifest(thorDir: string): PackageManifest | undefined {
  try {
    return parseManifest(fs.readFileSync(path.join(thorDir, 'docs', 'manifest.yml'), 'utf8'))
  } catch {
    return undefined
  }
}

/** Names the THOR executable has in the packages of the three systems (THOR Lite's carry "lite"). The manifest, when there is one, comes first. */
const BINARY_NAMES =
  process.platform === 'win32'
    ? ['thor64.exe', 'thor-lite64.exe', 'thor64-lite.exe', 'thor-arm64.exe', 'thor-lite-arm64.exe', 'thor.exe', 'thor-lite.exe']
    : ['thor-linux-64', 'thor-lite-linux-64', 'thor-macosx', 'thor-lite-macosx', 'thor-linux-arm64', 'thor-lite-linux-arm64', 'thor', 'thor-lite']

export function findBinary(thorDir: string): string | undefined {
  const fromManifest = readManifest(thorDir)?.thor
  return [...(fromManifest ? [fromManifest] : []), ...BINARY_NAMES].map((n) => path.join(thorDir, n)).find((p) => fs.existsSync(p))
}

/**
 * The top-level entries of a THOR folder that come with the package and are replaced by a new download: the programs (under the names
 * of every system's package), the signatures, the documentation (with the manifest) and the bundled tools. Everything else in the folder
 * is the person's (licenses, custom signatures, configuration, plugins, reports THOR wrote there) and is taken over.
 */
export function isPackagePart(name: string): boolean {
  const n = name.toLowerCase()
  return ['signatures', 'docs', 'tools'].includes(n) || /^thor(-lite)?(-util|64|-arm64|-macosx|-linux-64|-linux-arm64)?(-lite)?(\.exe)?$/.test(n) || /^thor(-lite)?-util(\.exe)?$/.test(n)
}

/** thor-util updates the signatures and upgrades THOR; the THOR Lite package calls it thor-lite-util. The manifest, when there is one, comes first. */
const UTIL_NAMES = process.platform === 'win32' ? ['thor-util.exe', 'thor-lite-util.exe'] : ['thor-util', 'thor-lite-util']

export function findThorUtil(thorDir: string): string | undefined {
  const fromManifest = readManifest(thorDir)?.util
  return [...(fromManifest ? [fromManifest] : []), ...UTIL_NAMES].map((n) => path.join(thorDir, n)).find((p) => fs.existsSync(p))
}

/** Whether this folder holds THOR Lite: its manifest says so, and without a manifest the executable is named thor-lite-... */
export function isLite(thorDir: string, binary?: string): boolean {
  const manifest = readManifest(thorDir)
  if (manifest?.lite !== undefined) return manifest.lite
  return /lite/i.test(path.basename(binary ?? ''))
}

export type ThorLauncher = (bin: string, args: string[], options: SpawnOptions) => ChildProcess
const directLaunch: ThorLauncher = (bin, args, options) => spawn(bin, args, options)
let launcher: ThorLauncher = directLaunch

/**
 * Starts THOR: a scan, or a short check (version, license, flags). Every start goes through here so that tests can put a stand-in in its
 * place on every platform: Windows cannot start a script file as a program, so a stand-in written as a script needs node to start it.
 */
export function startThor(bin: string, args: string[], options: SpawnOptions): ChildProcess {
  return launcher(bin, args, options)
}

/** For tests only: replaces how THOR is started (see tests/helpers/standin-thor.ts). Without an argument, THOR is started directly again. */
export function setThorLauncher(next?: ThorLauncher) {
  launcher = next ?? directLaunch
}

/** Short-lived helper runs (version, license check). Stopped when the app quits so none is left behind. */
const helpers = new Set<ChildProcess>()
export function killHelpers() {
  for (const c of helpers) c.kill('SIGKILL')
  if (privateDir) {
    try {
      fs.rmSync(privateDir, { recursive: true, force: true })
    } catch {
      /* left for the system */
    }
  }
}

/** How long a short THOR run may take before it is stopped, and how long it then has to end before it is killed. Tests shorten them. */
export const HELPER_TIMEOUTS = { flags: 20_000, probe: 120_000, kill: 3000 }

/** A folder of this application's own for names handed to THOR: in the shared temporary folder another user could put a file of the same name first. */
let privateDir: string | undefined
const privatePath = (name: string) => path.join((privateDir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-'))), name)

/**
 * Runs THOR for a short answer. On a timeout THOR is asked to stop and, when it does not within 3 s, killed; the answer comes when THOR has
 * exited (and its output has been read, at most 1 s later: a process THOR started could keep the output open), so a THOR that ignores the
 * request never holds up whatever waits for it. `timedOut` says that it was stopped.
 */
function capture(bin: string, args: string[], cwd: string, timeoutMs: number): Promise<{ code: number | null; out: string; timedOut?: boolean }> {
  return new Promise((resolve) => {
    let out = ''
    let timedOut = false
    let settled = false
    let hard: NodeJS.Timeout | undefined
    const done = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(t)
      clearTimeout(hard)
      resolve({ code, out, ...(timedOut ? { timedOut } : {}) })
    }
    const c = startThor(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }) as ChildProcess & { stdout: NodeJS.ReadableStream; stderr: NodeJS.ReadableStream }
    helpers.add(c)
    c.once('close', () => helpers.delete(c))
    const t = setTimeout(() => {
      timedOut = true
      c.kill()
      hard = setTimeout(() => c.kill('SIGKILL'), HELPER_TIMEOUTS.kill)
    }, timeoutMs)
    c.stdout.on('data', (d) => (out += d))
    c.stderr.on('data', (d) => (out += d))
    c.on('error', (e) => {
      out += String(e)
      done(null)
    })
    c.on('exit', (code) => setTimeout(() => done(code), 1000))
    c.on('close', (code) => done(code))
  })
}

/**
 * What a THOR license allows is found by asking THOR itself. THOR validates the license against the flags it is started with and
 * refuses a flag the license does not cover ("The current license type doesn't allow lab mode scans"), logging it as a rejected
 * license. So a small scan of an empty temp folder is started with the flag in question; no evidence is touched. A flag THOR refuses
 * fails within a fraction of a second, one it accepts costs one start (a few seconds).
 */
export interface ProbeResult {
  /** Licenses THOR rejected, with its reason (it logs nothing for an accepted license). */
  licenses: LicenseInfo[]
  messages: { level: string; message: string }[]
  /** A scan can be started: lab mode or at least file scan mode works. */
  usable: boolean
  /**
   * Why THOR could not be used when the license is not what it complained about (a broken installation, a crash, a run that did not
   * finish): its Error messages without repeats, or how the run ended. Empty when the license is the problem, absent when THOR is usable.
   */
  problems?: string[]
  capabilities?: LicenseCapabilities
  scanMode?: ScanMode
  /** Nothing could be concluded: another THOR instance holds the scan lock, so THOR stopped before it looked at the license. */
  busy?: boolean
}

interface ProbeRun {
  /** THOR started the scan: its log exists and holds no license error. */
  ok: boolean
  /** THOR refused to start because another instance runs. */
  busy: boolean
  /** THOR itself reported an error about the license (none found, none valid). The diagnostics this application adds do not count. */
  licenseError: boolean
  licenses: LicenseInfo[]
  messages: { level: string; message: string }[]
  /** Features THOR turned off because the license edition does not include them (the audit trail in THOR Lite). */
  unavailable: string[]
}

/** `{empty}` in an argument stands for the empty folder of the probe. */
async function probeRun(bin: string, thorDir: string, args: string[], extra: string[] = []): Promise<ProbeRun> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-probe-'))
  const empty = path.join(tmp, 'empty')
  fs.mkdirSync(empty)
  const json = path.join(tmp, 'p.jsonl')
  const fill = (a: string) => a.split('{empty}').join(empty)
  try {
    const run = await capture(
      bin,
      [...args.map(fill), '--path', empty, '--threads', '1', '--json', json, '--no-html', '--no-csv', '--silent', '--output-directory', tmp, ...extra.map(fill)],
      thorDir,
      HELPER_TIMEOUTS.probe
    )
    const licenses: LicenseInfo[] = []
    const messages: { level: string; message: string }[] = []
    const unavailable: string[] = []
    let finished = false
    const logged = fs.existsSync(json)
    if (logged) {
      for (const line of fs.readFileSync(json, 'utf8').split('\n')) {
        if (!line.trim()) continue
        try {
          const o = JSON.parse(line)
          if (o.type === 'THOR message' && o.meta?.module === 'Report' && o.message === 'Thor Scan finished') finished = true
          const f = o.fields?.file
          if (o.message === 'License file found' && f) {
            licenses.push({ path: f.path, type: f.type, owner: f.owner, expires: f.expires, valid: !!f.valid, reason: f.reason })
          } else if (o.message === 'Disabled components' && /not available/i.test(String(o.fields?.reason ?? ''))) {
            for (const name of [...(o.fields?.features ?? []), ...(o.fields?.modules ?? [])]) unavailable.push(String(name))
          } else if (o.meta?.level === 'Error' || o.meta?.level === 'Warning') {
            messages.push({ level: o.meta.level, message: String(o.message) })
          }
        } catch {
          /* ignore */
        }
      }
    } else if (run.out.trim()) {
      // THOR did not get as far as a log: a usage error, a crash. Its own words are the best explanation.
      messages.push({ level: 'Error', message: run.out.trim().split('\n')[0].slice(0, 300) })
    }
    const busy = messages.some((m) => m.level === 'Error' && ALREADY_RUNNING.test(m.message))
    // Decided before this application adds its own explanation below: that one says "license check" without THOR having said anything about the license.
    const licenseError = messages.some((m) => m.level === 'Error' && /licen/i.test(m.message))
    if (!busy && !messages.some((m) => m.level === 'Error') && (run.code !== 0 || !finished)) {
      messages.push({
        level: 'Error',
        message: run.code !== 0
          ? `THOR's license check exited with ${run.code === null ? 'a signal or process error' : `code ${run.code}`}${run.out.trim() ? `: ${run.out.trim().split('\n')[0].slice(0, 300)}` : '.'}`
          : "THOR's license check did not log successful scan completion."
      })
    }
    return { ok: run.code === 0 && logged && finished && !busy && !messages.some((m) => m.level === 'Error'), busy, licenseError, licenses, messages, unavailable }
  } finally {
    // A folder THOR still holds (Windows) must not turn the answer into an error.
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    } catch {
      /* left for the system */
    }
  }
}

/** What went wrong with THOR itself, in its words, when a start failed and the license is not the reason (none rejected, none reported missing). */
function problemsOf(r: ProbeRun): string[] {
  if (r.licenseError || r.licenses.some((l) => !l.valid)) return []
  const errors = r.messages.filter((m) => m.level === 'Error').map((m) => m.message.slice(0, 300))
  // THOR logs the same error once per component, so it is listed once.
  return [...new Set(errors)].slice(0, 5)
}

/** The first sentence of THOR's explanation: the rest points to the manual. */
const firstSentence = (reason?: string) => reason?.split(/(?<=\.)\s/)[0]?.trim() || undefined

const BASE_FILESCAN = ['-a', 'Filescan']

/**
 * Finds out which of lab mode, host name rewrite and original locations (path remap) the license covers, and whether a scan works at
 * all. One probe tries them together (what a Forensic Lab license allows); only when THOR refuses does each get its own probe.
 */
export async function probeLicenses(thorDir: string): Promise<ProbeResult> {
  const bin = findBinary(thorDir)
  if (!bin) return { licenses: [], messages: [], usable: false }
  const together = await probeRun(bin, thorDir, ['--lab', '--target-os', 'Windows'], ['--path-remap', '{empty}:C', '--overwrite-hostname', 'license-check'])
  if (together.busy) return { licenses: [], messages: together.messages, usable: false, busy: true }
  if (together.ok) {
    const capabilities: LicenseCapabilities = { lab: true, hostname: true, pathRemap: true, fileScan: true, auditTrail: !together.unavailable.includes('AuditTrail'), reasons: {} }
    return { licenses: [], messages: together.messages, usable: true, capabilities, scanMode: 'lab' }
  }
  // Something is missing. Ask for each on its own (a refusal takes no time), then for a plain file scan, which every license allows.
  const lab = await probeRun(bin, thorDir, ['--lab'])
  const hostname = await probeRun(bin, thorDir, BASE_FILESCAN, ['--overwrite-hostname', 'license-check'])
  const remap = await probeRun(bin, thorDir, [...BASE_FILESCAN, '--target-os', 'Windows'], ['--path-remap', '{empty}:C'])
  const plain = await probeRun(bin, thorDir, FILESCAN_PRESETS)
  if ([lab, hostname, remap, plain].some((r) => r.busy)) return { licenses: [], messages: plain.messages, usable: false, busy: true }
  const why = (r: ProbeRun) => (r.ok ? undefined : firstSentence(r.licenses.find((l) => !l.valid)?.reason))
  const capabilities: LicenseCapabilities = {
    lab: lab.ok,
    hostname: hostname.ok,
    pathRemap: remap.ok,
    fileScan: plain.ok,
    auditTrail: plain.ok && !plain.unavailable.includes('AuditTrail'),
    reasons: { lab: why(lab), hostname: why(hostname), pathRemap: why(remap) }
  }
  const usable = capabilities.lab || capabilities.fileScan
  return {
    // What THOR rejected about the license itself is what the plain scan reports; the refusals of single flags are not "rejected licenses".
    licenses: usable ? [] : plain.licenses.filter((l) => !l.valid),
    messages: plain.messages,
    usable,
    ...(usable ? {} : { problems: problemsOf(plain) }),
    capabilities,
    scanMode: capabilities.lab ? 'lab' : capabilities.fileScan ? 'filescan' : undefined
  }
}

/** The license files that sit in the THOR folder. Whether THOR accepts them is another question (it checks the host name and the dates). */
export function listLicenseFiles(thorDir: string): string[] {
  try {
    return fs.readdirSync(thorDir).filter((n) => /\.lic$/i.test(n)).sort()
  } catch {
    return []
  }
}

const DOWNLOAD_RECORD = '.thorlab-download.json'

/** Remembers in the THOR folder which download it holds. */
export function writeDownloadRecord(thorDir: string, r: DownloadRecord) {
  fs.writeFileSync(path.join(thorDir, DOWNLOAD_RECORD), JSON.stringify(r, null, 2))
}

/** The download that filled this folder, when the app did it. */
export function readDownloadRecord(thorDir: string): DownloadRecord | undefined {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(thorDir, DOWNLOAD_RECORD), 'utf8'))
    return typeof r?.product === 'string' && typeof r?.channel === 'string' ? { product: r.product, name: r.name, version: r.version, channel: r.channel, at: String(r.at ?? '') } : undefined
  } catch {
    return undefined
  }
}

/** What the answer depends on: the executable and the license files (a license that is imported or renewed must be asked about again). */
function probeKey(thorDir: string, bin: string): string {
  const stamp = (f: string) => {
    try {
      const st = fs.statSync(f)
      // The mode too: a program made executable again (or no longer) is another answer, though its contents did not change (audit L-50).
      return `${path.basename(f)}:${st.size}:${st.mtimeMs}:${st.mode}`
    } catch {
      return path.basename(f)
    }
  }
  return [thorDir, stamp(bin), ...listLicenseFiles(thorDir).map((n) => stamp(path.join(thorDir, n)))].join('|')
}

const probes = new Map<string, { key: string; pending?: Promise<ProbeResult>; value?: ProbeResult }>()

/** The answer THOR gave last time for this folder and these files, when there is one (no THOR run). */
export function knownLicense(thorDir: string): ProbeResult | undefined {
  const bin = findBinary(thorDir)
  const entry = probes.get(thorDir)
  return bin && entry && entry.key === probeKey(thorDir, bin) ? entry.value : undefined
}

/**
 * Asks THOR what the license covers, once per executable and set of license files. Concurrent callers share one probe. An answer
 * that could not be given (another THOR instance runs) is not kept, and the last real answer stands in for it.
 */
export async function licenseProbe(thorDir: string, force = false): Promise<ProbeResult> {
  const bin = findBinary(thorDir)
  if (!bin) return { licenses: [], messages: [], usable: false }
  const key = probeKey(thorDir, bin)
  let entry = probes.get(thorDir)
  if (!entry || entry.key !== key) {
    entry = { key }
    probes.set(thorDir, entry)
  } else if (!force && (entry.pending || entry.value)) {
    return entry.pending ?? entry.value!
  }
  const mine = entry
  const run = probeLicenses(thorDir)
  mine.pending = run
  try {
    const result = await run
    if (result.busy) return mine.value ?? result
    mine.value = result
    return result
  } finally {
    if (mine.pending === run) mine.pending = undefined
  }
}

export async function getThorInfo(thorDir: string, withLicenses: boolean, force = false): Promise<ThorInfo> {
  const workstationHostname = os.hostname()
  const licenseFiles = thorDir ? listLicenseFiles(thorDir) : []
  const download = thorDir ? readDownloadRecord(thorDir) : undefined
  const bin = thorDir ? findBinary(thorDir) : undefined
  // A folder whose THOR does not start (a bad build, a missing file) is the one that needs an upgrade most.
  const utilAvailable = thorDir ? !!findThorUtil(thorDir) : false
  if (!bin) return { ok: false, error: thorDir ? 'No THOR executable found in the selected folder' : 'No THOR folder has been chosen yet', licenses: [], licenseFiles, download, utilAvailable, workstationHostname }
  const v = await capture(bin, ['--version'], thorDir, HELPER_TIMEOUTS.flags)
  if (v.code !== 0) return { ok: false, binary: bin, error: `THOR did not start: ${v.out.split('\n')[0]}`, licenses: [], licenseFiles, download, utilAvailable, workstationHostname }
  // Without licenses=true THOR is not started for the license: the answer of an earlier check is attached when there is one.
  const probe = withLicenses ? await licenseProbe(thorDir, force) : knownLicense(thorDir)
  const manifest = readManifest(thorDir)
  return {
    ok: true,
    binary: bin,
    ...parseVersionOutput(v.out),
    lite: isLite(thorDir, bin),
    packageName: manifest?.packageName,
    licenses: probe?.licenses ?? [],
    // undefined: not known (not asked yet, or THOR could not be asked while another instance runs)
    licenseUsable: probe && !probe.busy ? probe.usable : undefined,
    checkProblems: probe && !probe.busy && probe.problems?.length ? probe.problems : undefined,
    capabilities: probe?.capabilities,
    scanMode: probe?.scanMode,
    licenseFiles,
    download,
    utilAvailable,
    workstationHostname
  }
}

/** `thor --version` prints "THOR <version>", "Build <hash> (<date>) (<os>, <arch>)", then library versions. */
export function parseVersionOutput(out: string): Pick<ThorInfo, 'version' | 'platform' | 'versionLines'> {
  const lines = out
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const version = /^THOR\s+(\S+)/.exec(lines[0] ?? '')?.[1]
  const platform = /\(([^()]+,[^()]+)\)\s*$/.exec(lines.find((l) => l.startsWith('Build')) ?? '')?.[1]
  return { version, platform, versionLines: lines }
}

const flagSupport = new Map<string, Promise<boolean>>()

/**
 * Some flags are hidden ones. A THOR build that does not know a flag exits with a usage error, which would fail the whole scan, so
 * such a flag is only used after a cheap check: a build that knows it prints its version for `<flag> <value> --version`, one that
 * does not prints the usage banner. The answer is cached per executable (and its modification time) and flag.
 */
function supportsFlag(bin: string, cwd: string, flag: string, value: string): Promise<boolean> {
  let key = `${bin}:${flag}`
  try {
    key = `${bin}:${fs.statSync(bin).mtimeMs}:${flag}`
  } catch {
    /* use the path alone */
  }
  let known = flagSupport.get(key)
  if (!known) {
    const asked = capture(bin, [flag, value, '--version'], cwd, HELPER_TIMEOUTS.flags)
    known = asked.then((r) => r.code === 0 && /^THOR\s+\S+/m.test(r.out))
    flagSupport.set(key, known)
    // A THOR that did not answer in time (or could not be started) has said nothing about the flag: asked again next time.
    void asked.then((r) => {
      if ((r.timedOut || r.code === null) && flagSupport.get(key) === known) flagSupport.delete(key)
    })
  }
  return known
}

/** `--progress-output`: the JSON progress stream. */
export const supportsProgressOutput = (bin: string, cwd: string) => supportsFlag(bin, cwd, '--progress-output', privatePath('progress-probe'))

/** `--command-pipe`: the live command channel (ThorCommand). The value is only checked for being understood, never connected to. */
export const supportsCommandPipe = (bin: string, cwd: string) =>
  supportsFlag(bin, cwd, '--command-pipe', process.platform === 'win32' ? `\\\\.\\pipe\\thorlab-probe-${process.pid}-${Date.now().toString(36)}` : privatePath('command-probe'))

/**
 * What THOR says when it does not accept the flags it was started with. It prints its list of flags and then names the problem: "Problem:
 * unknown flag: --bogus" below a "Usage Error" heading, or, for an argument that belongs to no flag, "Positional arguments specified, but
 * THOR only uses flags: [B]". Both are the same in THOR 11.0.0-dev.260609, 11.0.0-rc.2 and THOR Lite 11.0.0-rc.2. Undefined when the
 * output says nothing of that kind.
 */
export function commandLineProblem(output: string): string | undefined {
  const problem = /^Problem:[ \t]*(.+)$/m.exec(output)?.[1] ?? /^(Positional arguments specified[^\r\n]*)$/m.exec(output)?.[1]
  return problem?.trim().slice(0, 300) || undefined
}

const flagChecks = new Map<string, Promise<FlagCheck>>()
const MAX_REMEMBERED_FLAG_CHECKS = 40

/**
 * Asks THOR whether it accepts these flags. THOR reads all of its flags before it acts on any, so `thor --version <flags>` prints the
 * version when every flag is understood, and stops with exit code 1 and the problem when one is not: an unknown flag, a value that is
 * missing or of the wrong kind, an argument that belongs to no flag. That takes a few milliseconds, scans nothing and needs no license.
 * `--version` goes first so that a flag at the end that lacks its value says so, instead of taking the --version of this check as its
 * value. THOR's answer is kept for the executable (with its modification time) and the flags; one that could not be had is not.
 */
export function checkCustomFlags(thorDir: string, args: string[]): Promise<FlagCheck> {
  // An empty folder name would find a program relative to the working directory of the application, which is never run.
  if (!thorDir) return Promise.resolve({ status: 'unchecked', message: 'Choose the THOR folder first.' })
  const bin = findBinary(thorDir)
  if (!bin) return Promise.resolve({ status: 'unchecked', message: 'There is no THOR program in the THOR folder.' })
  if (args.length === 0) return Promise.resolve({ status: 'ok' })
  let modified = ''
  try {
    modified = String(fs.statSync(bin).mtimeMs)
  } catch {
    /* the path alone has to do */
  }
  const key = [bin, modified, ...args].join('\0')
  const known = flagChecks.get(key)
  if (known) return known
  const asked = capture(bin, ['--version', ...args], thorDir, HELPER_TIMEOUTS.flags).then((r): FlagCheck => {
    if (r.code === 0 && /^THOR\s+\S+/m.test(r.out)) return { status: 'ok' }
    if (r.timedOut) return { status: 'unchecked', message: `THOR did not answer within ${Math.round(HELPER_TIMEOUTS.flags / 1000)} seconds. Try again.` }
    if (r.code === null) return { status: 'unchecked', message: `THOR could not be started to read the flags: ${r.out.trim().split('\n')[0].slice(0, 200)}` }
    const problem = commandLineProblem(r.out)
    return {
      status: 'rejected',
      message: problem ?? (r.code === 0 ? 'THOR did not print its version, so it read these flags as something other than a scan.' : `THOR stopped with exit code ${r.code} instead of printing its version.`),
      // Words on the usual cause of an argument that belongs to no flag: a space in a value, or a list written with spaces.
      ...(problem?.startsWith('Positional') ? { hint: 'An argument with spaces needs quotes, and a flag with several values takes them separated by commas, as in --exclude-component A,B.' } : {})
    }
  })
  flagChecks.set(key, asked)
  if (flagChecks.size > MAX_REMEMBERED_FLAG_CHECKS) flagChecks.delete(flagChecks.keys().next().value!)
  void asked.then((c) => {
    if (c.status === 'unchecked' && flagChecks.get(key) === asked) flagChecks.delete(key)
  })
  return asked
}

export function importLicenseFile(thorDir: string, file: string): string {
  if (!/\.lic$/i.test(file)) throw new Error('Select a .lic file')
  const dest = path.join(thorDir, path.basename(file))
  // The file may be picked from inside the THOR folder (a license downloaded straight into it): then there is nothing to copy.
  if (fs.existsSync(dest)) {
    const a = fs.statSync(file, { bigint: true })
    const b = fs.statSync(dest, { bigint: true })
    if (a.dev === b.dev && a.ino === b.ino) return dest
  }
  if (fs.existsSync(dest) && !fs.readFileSync(dest).equals(fs.readFileSync(file))) {
    throw new Error(`A different license named ${path.basename(file)} already exists in the THOR folder`)
  }
  fs.copyFileSync(file, dest)
  return dest
}
