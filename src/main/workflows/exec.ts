import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { SHELLS } from '../../shared/workflow/steps'
import type { ShellInfo, ShellKind } from '../../shared/workflow/types'
import { StreamRedactor } from './redact'

/**
 * Runs the scripts of Command steps. The script is written to a file and the chosen interpreter runs that file, so a one-line command and a
 * long script take the same way and nothing has to be quoted for a command line. Workflow values arrive as environment variables only.
 * Nothing is translated between platforms: a PowerShell script needs PowerShell.
 */

/** Every executable of that name on PATH (with PATHEXT on Windows), in the order PATH gives. */
export function findExecutables(name: string, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string[] {
  const sep = platform === 'win32' ? ';' : ':'
  const exts = platform === 'win32' ? ['', ...(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : ['']
  const pathVar = env.PATH ?? env.Path ?? ''
  const found: string[] = []
  for (const dir of pathVar.split(sep).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = path.join(dir.replace(/^"|"$/g, ''), name + ext)
      try {
        const st = fs.statSync(candidate)
        if (st.isFile() && (platform === 'win32' || (st.mode & 0o111) !== 0) && !found.includes(candidate)) found.push(candidate)
      } catch {
        /* not here */
      }
    }
  }
  return found
}

/** An executable on PATH (with PATHEXT on Windows), or undefined. */
export function findExecutable(name: string, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string | undefined {
  return findExecutables(name, env, platform)[0]
}

/** A batch file cannot be the interpreter of a script: Windows starts it only through cmd (a .bat shim of python or bash). */
const isBatch = (file: string) => /\.(bat|cmd)$/i.test(file)

/** Git for Windows' bash, which sees Windows paths as they are. */
function gitBash(env: NodeJS.ProcessEnv): string[] {
  return [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')]
    .filter((d): d is string => !!d)
    .map((d) => path.join(d, 'Git', 'bin', 'bash.exe'))
    .filter((p) => fs.existsSync(p))
}

const WSL_NOTE = 'this is the bash of WSL: it runs in Linux, where C:\\ is /mnt/c'
const isWslBash = (file: string) => /\\system32\\bash\.exe$/i.test(file)

/** Where each shell may be, best first: what the shell list offers is the first of these that can run a script. */
function shellCandidates(kind: ShellKind, env: NodeJS.ProcessEnv, platform: string): string[] {
  const win = platform === 'win32'
  const onPath = (...names: string[]) => names.flatMap((n) => findExecutables(n, env, platform)).filter((f) => !win || kind === 'cmd' || !isBatch(f))
  switch (kind) {
    case 'bash':
      // System32\bash.exe starts WSL, where C:\ is /mnt/c: Git for Windows' bash comes first.
      return win ? [...new Set([...gitBash(env), ...onPath('bash')])] : onPath('bash')
    case 'sh':
      return onPath('sh')
    case 'pwsh':
      return onPath('pwsh')
    case 'powershell':
      return win ? [...new Set([...onPath('powershell'), POWERSHELL()].filter((f) => fs.existsSync(f)))] : []
    case 'cmd':
      return win ? [...new Set([env.ComSpec ?? env.COMSPEC, ...onPath('cmd')].filter((f): f is string => !!f))] : []
    case 'python':
      return onPath('python3', 'python')
  }
}

/** The shells of this computer and where they are. */
export function detectShells(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): ShellInfo[] {
  const win = platform === 'win32'
  const found = (kind: ShellKind, file: string | undefined, missing: string, note?: string): ShellInfo =>
    file ? { kind, available: true, path: file, ...(note ? { note } : {}) } : { kind, available: false, note: missing }
  const onlyWindows = (kind: ShellKind): ShellInfo => ({ kind, available: false, note: `${SHELLS[kind].label} exists only on Windows` })

  const first = (kind: ShellKind) => shellCandidates(kind, env, platform)[0]
  const bash = first('bash')
  return [
    found('bash', bash, 'bash was not found on PATH', bash && win && isWslBash(bash) ? WSL_NOTE : undefined),
    found('sh', first('sh'), 'sh was not found on PATH'),
    found('pwsh', first('pwsh'), 'pwsh (PowerShell 7) was not found on PATH'),
    win ? found('powershell', first('powershell'), 'powershell.exe was not found on PATH') : onlyWindows('powershell'),
    win ? found('cmd', first('cmd'), 'cmd.exe was not found') : onlyWindows('cmd'),
    found('python', first('python'), 'python3 was not found on PATH')
  ]
}

const PROBE_TOKEN = 'thor-ui-shell-check'
const PROBE_SCRIPT: Record<ShellKind, string> = {
  bash: `echo ${PROBE_TOKEN}`,
  sh: `echo ${PROBE_TOKEN}`,
  pwsh: `Write-Output '${PROBE_TOKEN}'`,
  powershell: `Write-Output '${PROBE_TOKEN}'`,
  cmd: `echo ${PROBE_TOKEN}`,
  python: `print("${PROBE_TOKEN}")`
}
/** Windows PowerShell can take several seconds to start the first time (a cold CI runner took 5 s). */
const PROBE_MS = 20_000

/** Why this interpreter cannot run a script file the way a step runs one, or undefined when it can. */
function probe(kind: ShellKind, interpreter: string, dir: string): Promise<string | undefined> {
  const file = path.join(dir, `check-${kind}.${SHELLS[kind].ext}`)
  return new Promise((resolve) => {
    try {
      fs.writeFileSync(file, scriptContent(kind, PROBE_SCRIPT[kind]))
    } catch (e: any) {
      return resolve(`the check could not be written (${e?.code ?? e?.message})`)
    }
    const { args, verbatim } = invocation(kind, file)
    execFile(
      interpreter,
      args,
      { cwd: dir, env: { ...process.env, ...scriptEnv(kind, file) }, timeout: PROBE_MS, windowsHide: true, windowsVerbatimArguments: !!verbatim, maxBuffer: 64 * 1024 },
      (err, stdout, stderr) => {
        if (!err && String(stdout).includes(PROBE_TOKEN)) return resolve(undefined)
        const said = `${stderr}\n${stdout}`.split(/\r?\n/).map((l) => l.trim()).find(Boolean)
        const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: string | number }) | null
        if (e?.killed) return resolve(`it did not answer within ${PROBE_MS / 1000} s`)
        const how = e && typeof e.code === 'string' ? e.message : e?.code !== undefined ? `exit code ${e.code}` : 'it printed something else'
        resolve(said ? `${how}: ${said.slice(0, 200)}` : how)
      }
    )
  })
}

/**
 * The shells of this computer, each tried on a small script first (audit L-65: the shell list offered interpreters that cannot run one,
 * such as the bash of WSL, the python3 of the Microsoft Store that only opens the Store, and .bat shims). Of the candidates for a shell the
 * first that works is offered; when none works the shell is not available, with what the first one said.
 */
export async function checkShells(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): Promise<ShellInfo[]> {
  const listed = detectShells(env, platform)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-ui-shells-'))
  try {
    return await Promise.all(
      listed.map(async (info): Promise<ShellInfo> => {
        const candidates = shellCandidates(info.kind, env, platform)
        if (!candidates.length) return info
        let firstProblem: { file: string; why: string } | undefined
        for (const file of candidates) {
          const why = await probe(info.kind, file, dir)
          if (!why) return { kind: info.kind, available: true, path: file, ...(platform === 'win32' && isWslBash(file) ? { note: WSL_NOTE } : {}) }
          firstProblem ??= { file, why }
        }
        const { file, why } = firstProblem!
        const wsl = platform === 'win32' && isWslBash(file) ? ` (${WSL_NOTE})` : ''
        return { kind: info.kind, available: false, note: `${file} could not run a script${wsl}: ${why}` }
      })
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

/** The file a script is saved as, in the form its interpreter reads best. */
export function scriptContent(shell: ShellKind, script: string): string | Buffer {
  const lf = script.replace(/\r\n?/g, '\n')
  switch (shell) {
    case 'pwsh':
    case 'powershell':
      // Windows PowerShell reads a file without a byte order mark in the ANSI code page.
      return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(lf, 'utf8')])
    case 'cmd':
      // UTF-8 from the third line on, and the commands themselves are not echoed, as in any batch file that starts with @echo off. Delayed
      // expansion is switched on here, inside the script: !NAME! expands after the line is read, so characters like & and | in a value
      // stay text. On cmd's command line it would also expand a ! in the path of the script (audit L-65).
      return `@echo off\r\nsetlocal EnableDelayedExpansion\r\nchcp 65001 >nul\r\n${lf.replace(/\n/g, '\r\n')}\r\n`
    default:
      return lf.endsWith('\n') ? lf : lf + '\n'
  }
}

/** What the interpreter needs in its environment to find the script: cmd takes its path from THOR_UI_SCRIPT. */
export function scriptEnv(shell: ShellKind, file: string): Record<string, string> {
  return shell === 'cmd' ? { THOR_UI_SCRIPT: file } : {}
}

/** How the interpreter is started for a script file. */
export function invocation(shell: ShellKind, file: string): { args: string[]; verbatim?: boolean } {
  switch (shell) {
    case 'bash':
      return { args: ['--noprofile', '--norc', file] }
    case 'sh':
      return { args: [file] }
    case 'pwsh':
    case 'powershell':
      // The execution policy applies to this one process only; without it Windows refuses to run a script file it did not sign.
      return { args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file] }
    case 'cmd':
      // cmd reads its own command line, so it is passed as written (/s drops the outer quotes). The path of the script comes from the
      // environment (scriptEnv): cmd expands %…% on its command line once, and does not expand what that put there again, so a ! or a %NAME%
      // in the path of the results folder stays as it is (audit L-65). Delayed expansion is switched on inside the script (scriptContent).
      return { args: ['/d', '/v:off', '/s', '/c', '""%THOR_UI_SCRIPT%""'], verbatim: true }
    case 'python':
      return { args: ['-X', 'utf8', file] }
  }
}

export type KillOutcome = 'exited' | 'forced' | 'unconfirmed'

const isAlive = (pid: number, group: boolean) => {
  try {
    process.kill(group ? -pid : pid, 0)
    return true
  } catch (e: any) {
    return e?.code === 'EPERM'
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Windows programs by their full path: a bare name is looked for in the current folder first, which may be an evidence or download folder
 * with a planted taskkill.exe in it.
 */
const system32 = () => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
const TASKKILL = () => path.join(system32(), 'taskkill.exe')
const POWERSHELL = () => path.join(system32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe')

/** Every process on Windows with its parent and creation time, from Win32_Process (best effort: empty when it cannot be read within a few seconds). */
function windowsProcesses(): Promise<{ pid: number; parent: number; created: string }[]> {
  return new Promise((resolve) => {
    execFile(
      POWERSHELL(),
      ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.ToFileTimeUtc())" }'],
      { windowsHide: true, timeout: 5000, maxBuffer: 4 * 1024 * 1024 },
      (err, out) => {
        if (err) return resolve([])
        const all: { pid: number; parent: number; created: string }[] = []
        for (const line of String(out).split(/\r?\n/)) {
          const [p, parent, created] = line.trim().split(/\s+/)
          if (!Number(p) || Number.isNaN(Number(parent))) continue
          all.push({ pid: Number(p), parent: Number(parent), created: created ?? '' })
        }
        resolve(all)
      }
    )
  })
}

/** A process and everything below it on Windows, each with its creation time (to tell it from a later process that got the same id). */
async function windowsTree(root: number): Promise<{ pid: number; created: string }[]> {
  const all = await windowsProcesses()
  const children = new Map<number, typeof all>()
  for (const p of all) children.set(p.parent, [...(children.get(p.parent) ?? []), p])
  const tree: { pid: number; created: string }[] = []
  const walk = (pid: number) => {
    for (const c of children.get(pid) ?? []) {
      if (c.pid === root || tree.some((t) => t.pid === c.pid)) continue
      tree.push({ pid: c.pid, created: c.created })
      walk(c.pid)
    }
  }
  walk(root)
  return tree
}

/**
 * Ends a command with everything it started. POSIX: the command runs in a process group of its own, which is asked to end (SIGTERM) and
 * killed after the grace time. Windows: taskkill ends the process tree, forced after the grace time. 'unconfirmed' when processes of it
 * are still there afterwards: whatever they hold (a mount, a connection) may still be in use.
 */
export async function killTree(child: ChildProcess, graceMs = 10_000, platform: string = process.platform): Promise<KillOutcome> {
  const pid = child.pid
  if (!pid) return 'exited'
  const exited = () => child.exitCode !== null || child.signalCode !== null
  if (platform === 'win32') {
    const taskkill = (force: boolean) =>
      new Promise<void>((resolve) => execFile(TASKKILL(), ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])], { windowsHide: true }, () => resolve()))
    // The processes it started, listed before anything ends: afterwards the parent links are gone.
    const tree = await windowsTree(pid)
    const survivors = () => tree.filter((p) => isAlive(p.pid, false))
    await taskkill(false)
    for (let t = 0; t < graceMs && (!exited() || survivors().length); t += 200) await sleep(200)
    if (exited() && !survivors().length) return 'exited'
    await taskkill(true)
    // Ended by number only when the process with that number is still the one listed: after the grace time the number may belong to another.
    const now = await windowsProcesses()
    for (const p of survivors()) {
      if (!now.some((q) => q.pid === p.pid && q.created === p.created)) continue
      try {
        process.kill(p.pid)
      } catch {
        /* gone, or not ours to end */
      }
    }
    for (let t = 0; t < 5000 && (!exited() || survivors().length); t += 200) await sleep(200)
    return exited() && !survivors().length ? 'forced' : 'unconfirmed'
  }
  const signal = (s: NodeJS.Signals) => {
    try {
      process.kill(-pid, s)
    } catch {
      /* the group is gone */
    }
  }
  signal('SIGTERM')
  for (let t = 0; t < graceMs && isAlive(pid, true); t += 100) await sleep(100)
  if (!isAlive(pid, true)) return 'exited'
  signal('SIGKILL')
  for (let t = 0; t < 3000 && isAlive(pid, true); t += 100) await sleep(100)
  return isAlive(pid, true) ? 'unconfirmed' : 'forced'
}

/** The commands that run now (their process, or process group on POSIX): what endAllNow ends when the application ends. */
const running = new Set<ChildProcess>()

/**
 * Ends every command that still runs, at once: the application is ending (audit L-39). killTree cannot do it then: it waits between its
 * signals, and the application is gone before the second one, so a command that ignores SIGTERM kept running. POSIX: each process group is
 * asked to end and killed after a short wait (the application waits, nothing else runs meanwhile); Windows: taskkill ends each process tree,
 * forced, and is waited for.
 */
export function endAllNow(graceMs = 250, platform: string = process.platform) {
  const pids = [...running].map((c) => c.pid).filter((p): p is number => !!p)
  running.clear()
  if (!pids.length) return
  if (platform === 'win32') {
    for (const pid of pids) spawnSync(TASKKILL(), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 })
    return
  }
  const signal = (pid: number, s: NodeJS.Signals) => {
    try {
      process.kill(-pid, s)
    } catch {
      /* the group is gone */
    }
  }
  for (const pid of pids) signal(pid, 'SIGTERM')
  // A process that has ended stays listed until this application collects it, which it cannot do while it waits here: the wait is short.
  const tick = new Int32Array(new SharedArrayBuffer(4))
  for (const end = Date.now() + graceMs; Date.now() < end && pids.some((p) => isAlive(p, true)); ) Atomics.wait(tick, 0, 0, 25)
  for (const pid of pids) if (isAlive(pid, true)) signal(pid, 'SIGKILL')
}

export interface ExecRequest {
  shell: ShellKind
  interpreter: string
  script: string
  /** Path of the script file without its extension (it is added for the shell). */
  scriptBase: string
  cwd?: string
  /** Added to this application's environment: the inputs and the THOR_UI_* values. */
  env: Record<string, string>
  timeoutMs?: number
  logFile: string
  /** Concealed in the log and the tail. */
  secrets: string[]
  /** Also looked for in the output (a success check), before anything is concealed. */
  expectText?: string
  /** Ends the command (Stop). */
  signal?: AbortSignal
  onSpawn?: (pid: number) => void
  /** The end of the output so far (concealed), and how much there was, as it comes. */
  onOutput?: (tail: string, bytes: number) => void
  graceMs?: number
}

export interface ExecResult {
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  cancelled: boolean
  /** It was asked to end and processes of it are still there. */
  terminationUnconfirmed: boolean
  startedAt: string
  endedAt: string
  durationMs: number
  outputTail: string
  outputBytes: number
  /** The text of `expectText` appeared in the output. */
  sawText: boolean
  /** It could not be started at all. */
  error?: string
  scriptFile: string
}

const LOG_LIMIT = 50 * 1024 * 1024
const TAIL = 16 * 1024
/**
 * After the command has ended, its output is taken as complete once nothing more arrived for this long (or after 3 s at most). What a
 * process it left running writes later still goes into the log (audit L-38).
 */
const QUIET_MS = 200
const AFTER_EXIT_MS = 3000

/** Merges the inputs into the environment. Windows does not tell names apart by letter case, so an input replaces a variable of any case. */
export function mergedEnv(base: NodeJS.ProcessEnv, add: Record<string, string>, platform: string = process.platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base }
  if (platform === 'win32') {
    const names = new Set(Object.keys(add).map((k) => k.toUpperCase()))
    for (const k of Object.keys(env)) if (names.has(k.toUpperCase())) delete env[k]
  }
  return { ...env, ...add }
}

export async function runScript(req: ExecRequest): Promise<ExecResult> {
  const scriptFile = `${req.scriptBase}.${SHELLS[req.shell].ext}`
  const startedAt = new Date()
  const result = (extra: Partial<ExecResult>): ExecResult => {
    const endedAt = new Date()
    return {
      exitCode: null,
      signal: null,
      timedOut: false,
      cancelled: false,
      terminationUnconfirmed: false,
      startedAt: startedAt.toISOString(),
      endedAt: endedAt.toISOString(),
      durationMs: endedAt.getTime() - startedAt.getTime(),
      outputTail: '',
      outputBytes: 0,
      sawText: false,
      scriptFile,
      ...extra
    }
  }
  try {
    fs.mkdirSync(path.dirname(scriptFile), { recursive: true })
    fs.writeFileSync(scriptFile, scriptContent(req.shell, req.script), { mode: 0o600 })
  } catch (e: any) {
    return result({ error: `The script could not be saved (${e?.code ?? e?.message}): ${scriptFile}` })
  }
  if (req.cwd) {
    try {
      if (!fs.statSync(req.cwd).isDirectory()) return result({ error: `The working directory is not a directory: ${req.cwd}` })
    } catch (e: any) {
      return result({ error: `The working directory is not available (${e?.code ?? e?.message}): ${req.cwd}` })
    }
  }
  if (req.signal?.aborted) return result({ cancelled: true, error: 'Stopped before it started.' })

  const out = fs.createWriteStream(req.logFile, { flags: 'a', mode: 0o600 })
  out.on('error', () => undefined)
  let written = 0
  let tail = ''
  let truncated = false
  let sawText = false
  const expect = req.expectText ?? ''
  /** The command has ended and its result is given: what still arrives (from a process it left running) only goes into the log. */
  let after = false
  let lastData = Date.now()
  const write = (text: string) => {
    if (!text) return
    const bytes = Buffer.byteLength(text)
    if (written + bytes > LOG_LIMIT) {
      if (!truncated) out.write('\n[THOR UI: the output is longer than 50 MB; the rest is not kept in this file. The end is shown in the run view.]\n')
      truncated = true
    } else out.write(text)
    written += bytes
    if (after) return
    tail = (tail + text).slice(-TAIL)
    req.onOutput?.(tail, written)
  }
  /** stdout and stderr each have their own decoder, redactor and search window: a secret split on one is not mixed with the other. */
  const stream = () => {
    const decoder = new StringDecoder('utf8')
    const redactor = new StreamRedactor(req.secrets)
    let seen = ''
    const look = (text: string) => {
      if (!expect || sawText) return
      // The text can be split between two pieces of output: the end of each piece is kept for the next.
      const hay = seen + text
      if (hay.includes(expect)) sawText = true
      seen = hay.slice(Math.max(0, hay.length - (expect.length - 1)))
    }
    return {
      data: (d: Buffer) => {
        lastData = Date.now()
        const text = decoder.write(d)
        look(text)
        write(redactor.push(text))
      },
      end: () => {
        const text = decoder.end()
        look(text)
        write(redactor.push(text) + redactor.end())
      }
    }
  }

  const { args, verbatim } = invocation(req.shell, scriptFile)
  let child: ChildProcess
  try {
    child = spawn(req.interpreter, args, {
      cwd: req.cwd || path.dirname(scriptFile),
      env: mergedEnv(process.env, { ...req.env, ...scriptEnv(req.shell, scriptFile) }),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
      windowsVerbatimArguments: !!verbatim
    })
  } catch (e: any) {
    out.end()
    return result({ error: `${SHELLS[req.shell].label} could not be started: ${e?.message ?? e}` })
  }
  running.add(child)
  const stdout = stream()
  const stderr = stream()
  child.stdout?.on('data', stdout.data)
  child.stderr?.on('data', stderr.data)

  let timedOut = false
  let cancelled = false
  let killing: Promise<KillOutcome> | undefined
  const end = (why: 'timeout' | 'stop') => {
    if (killing) return
    if (why === 'timeout') timedOut = true
    else cancelled = true
    killing = killTree(child, req.graceMs ?? 10_000)
  }
  const timer = req.timeoutMs ? setTimeout(() => end('timeout'), req.timeoutMs) : undefined
  const onAbort = () => end('stop')
  req.signal?.addEventListener('abort', onAbort)

  const finished = await new Promise<{ code: number | null; signal: string | null; error?: string }>((resolve) => {
    let done = false
    const finish = (r: { code: number | null; signal: string | null; error?: string }) => {
      if (done) return
      done = true
      resolve(r)
    }
    child.once('spawn', () => child.pid && req.onSpawn?.(child.pid))
    child.once('error', (e) => finish({ code: null, signal: null, error: `${SHELLS[req.shell].label} could not be started: ${e.message}` }))
    // A process it left running (started with &) can hold the pipes open for as long as it runs; the command itself has ended, so its
    // result does not wait for that: once its own output has stopped coming, it is complete.
    child.once('exit', (code, signal) => {
      const exited = Date.now()
      const check = () => {
        const quiet = Date.now() - lastData
        if (quiet >= QUIET_MS || Date.now() - exited >= AFTER_EXIT_MS) finish({ code, signal })
        else setTimeout(check, QUIET_MS - quiet).unref?.()
      }
      setTimeout(check, QUIET_MS).unref?.()
    })
    child.once('close', (code, signal) => finish({ code, signal }))
  })
  if (timer) clearTimeout(timer)
  running.delete(child)
  req.signal?.removeEventListener('abort', onAbort)
  const killed = killing ? await killing : undefined
  const closeLog = () => {
    stdout.end()
    stderr.end()
    return new Promise<void>((r) => out.end(r))
  }
  const held = [child.stdout, child.stderr].filter((p): p is NonNullable<typeof p> => !!p && !p.readableEnded && !p.destroyed)
  if (!held.length) await closeLog()
  else {
    // A process it left running still holds the pipes. They are not cut off: it would die at its next write (audit L-38, a tunnel or mount
    // helper started with &). Its output goes on into the log until it ends; what is in the log so far is written out first.
    after = true
    let open = held.length
    for (const p of held) p.once('close', () => void (--open === 0 && closeLog()))
    await new Promise<void>((r) => out.write('', () => r()))
  }
  return result({
    exitCode: finished.code,
    signal: finished.signal,
    timedOut,
    cancelled,
    terminationUnconfirmed: killed === 'unconfirmed',
    outputTail: tail,
    outputBytes: written,
    sawText,
    ...(finished.error ? { error: finished.error } : {})
  })
}
