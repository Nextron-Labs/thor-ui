import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, Notification, screen, shell, utilityProcess } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { notificationSettings } from '../shared/notifications'
import { NotificationTracker, type ScanNotification } from './notifications'
import { CUSTOM_FLAGS_MAX_CHARS, checkFlagsText, thorSaid } from '../shared/customFlags'
import { excludeIssues } from '../shared/excludes'
import { plural } from '../shared/format'
import { isOpenableLink } from '../shared/links'
import { clampThreads } from '../shared/resources'
import type { Capabilities, FindingQuery, FlagCheck, RunActionResult, RunConfig, ScanDraft, Settings, SetupPick, SetupProgress, SetupResult, UtilAction } from '../shared/types'
import { appFolder, dataDirFor, ensureWritableDir, freeSpace, fromStoredPath, resolveReal, toStoredPath, unwritableMessage } from './paths'
import { inferTargetOs, validateScope } from './pathmap'
import { createQuitGuard } from './quitGuard'
import { handoverHtml } from './handover'
import { RunManager } from './runner'
import { sourceProbe, sourceAvailable, utilityProbeProcess } from './sourceHealth'
import { runSmokeTest, smokeFile, writeSmokeFailure } from './smoke'
import { lookup, PORTAL_URL, SetupError } from './portal'
import { install, installForLicenseFile } from './setup'
import { splashEnabled } from './splash'
import { defaultWindowSize, WINDOW_MIN } from './windowSize'
import { checkCustomFlags, findBinary, getThorInfo, importLicenseFile, killHelpers, licenseProbe } from './thor'
import { UPDATE_URL } from './update'
import { cancelUtil, runThorUtil, utilRunning } from './util'
import { cpuCores } from './usage'
import windowIconFile from '../../build/icons/512x512.png?asset'

const launch ={ platform: process.platform, execPath: process.execPath, env: process.env }
const smoke = smokeFile(process.argv)

/**
 * Strict portable mode (packaged builds): settings, the browser profile and the default results folder live in
 * ThorLabData beside the application, so nothing is left in the user profile. This must run before the app is ready.
 */
let portable: { root: string; dataDir: string } | undefined
let portableProblem: string | undefined
if (process.env.THORLAB_USER_DATA) {
  // Test harness hook (never set in normal use): isolate settings and results.
  app.setPath('userData', process.env.THORLAB_USER_DATA)
} else if (app.isPackaged) {
  const dataDir = dataDirFor(launch)
  const writable = ensureWritableDir(dataDir)
  if (writable.ok) {
    portable = { root: resolveReal(appFolder(launch)), dataDir: resolveReal(dataDir) }
    app.setPath('userData', dataDir)
    app.setPath('sessionData', path.join(dataDir, 'session'))
    app.setPath('logs', path.join(dataDir, 'logs'))
  } else {
    portableProblem = unwritableMessage(dataDir, writable.error, process.execPath)
    // While the problem is explained, keep Chromium from creating a profile in the user's home.
    app.setPath('userData', path.join(os.tmpdir(), 'thor-forensic-lab-unwritable'))
  }
}

/** Where the program goes when it is downloaded and no THOR folder is set. */
const defaultThorDir = () => path.join(portable?.dataDir ?? app.getPath('userData'), 'THOR')

const capabilities = (): Capabilities => ({
  notifications: Notification.isSupported(),
  defaultThorDir: defaultThorDir(),
  portableDataDir: portable?.dataDir,
  settingsFile: settingsFile(),
  cpuCores: cpuCores(),
  appVersion: app.getVersion(),
  electron: process.versions.electron,
  platform: `${process.platform} ${process.arch}`
})

/** Tests point the portal and the update server at stand-ins. A packaged build never lets an environment variable redirect an API key. */
const endpoints = () => ({
  portal: (!app.isPackaged && process.env.THORLAB_PORTAL_URL) || PORTAL_URL,
  update: (!app.isPackaged && process.env.THORLAB_UPDATE_URL) || UPDATE_URL
})

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json')
const defaults = (): Settings => ({
  thorDir: '',
  resultsDir: portable ? path.join(portable.dataDir, 'results') : path.join(app.getPath('documents'), 'THOR Lab Results'),
  maxConcurrent: 2,
  // The CPU budget starts at every core: a single scan uses the whole computer unless the user lowers it.
  threadBudget: cpuCores(),
  // Off: the audit trail needs 400 MB to 8 GB of disk per scanned system.
  auditTrail: false,
  customFlags: '',
  notifications: notificationSettings()
})
let settings: Settings
function loadSettings() {
  try {
    settings = { ...defaults(), ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }
    // Paths under the application folder are saved relative to it so they survive a moved drive.
    settings.thorDir = fromStoredPath(settings.thorDir, portable?.root)
    settings.resultsDir = fromStoredPath(settings.resultsDir, portable?.root)
    // Settings can travel with a portable drive to a computer with fewer cores.
    settings.threadBudget = clampThreads(settings.threadBudget, cpuCores())
    // The file can be edited by hand: anything but text is no flags.
    settings.notifications = notificationSettings(settings.notifications)
    settings.customFlags = typeof settings.customFlags === 'string' ? settings.customFlags : ''
  } catch {
    settings = defaults()
  }
}
// Settings never hold secrets; API keys live in memory only (OS credential store is a later step).
function saveSettings(s: Settings) {
  settings = {
    ...s,
    notifications: notificationSettings(s.notifications),
    threadBudget: clampThreads(s.threadBudget, cpuCores()),
    maxConcurrent: Math.max(1, Math.floor(s.maxConcurrent) || 1),
    customFlags: typeof s.customFlags === 'string' ? s.customFlags.trim().slice(0, CUSTOM_FLAGS_MAX_CHARS) : ''
  }
  s = settings
  const stored = { ...s, thorDir: toStoredPath(s.thorDir, portable?.root, path, resolveReal), resultsDir: toStoredPath(s.resultsDir, portable?.root, path, resolveReal) }
  fs.writeFileSync(settingsFile(), JSON.stringify(stored, null, 2))
}

const real = (p: string) => {
  try {
    return fs.realpathSync(p)
  } catch {
    return p
  }
}

async function prepare(draft: ScanDraft) {
  const roots = draft.roots.map((p) => ({ path: p }))
  const id = crypto.randomBytes(4).toString('hex')
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const safeHost = draft.sourceHostname.replace(/[^\w.-]+/g, '_').slice(0, 40) || 'evidence'
  const outputDir = path.join(settings.resultsDir, `${safeHost}_${stamp}_${id}`)
  const sources = await Promise.all(roots.map((r) => sourceProbe.check(r.path)))
  const issues = validateScope({
    roots,
    mappings: draft.mappings,
    outputDir,
    sourceHostname: draft.sourceHostname,
    realRoots: sources.map((s) => s.identity?.realPath ?? s.path),
    realOutputDir: path.join(real(settings.resultsDir), path.basename(outputDir))
  })
  sources.forEach((source, index) => {
    if (!sourceAvailable(source)) issues.push({ field: 'roots', index, message: `Source unavailable: ${source.path}. ${source.detail ?? ''}` })
  })
  // An exclusion that matches the evidence directory itself leaves THOR nothing to scan, and it says nothing about that.
  issues.push(...excludeIssues(draft.excludePaths, sources.map((s) => ({ path: s.path, real: s.identity?.realPath ?? s.path }))))
  // The custom flags (Settings → Advanced): THOR UI refuses the ones it sets itself, and THOR, which reads all its flags before it acts on
  // any, says whether it understands the rest. One flag it refuses would fail every scan, so that is found here and not in a failed run.
  const flags = checkFlagsText(settings.customFlags ?? '')
  for (const message of flags.problems) issues.push({ field: 'customFlags', message: `Custom flags in Settings: ${message}` })
  if (!flags.problems.length && flags.args.length && settings.thorDir && !utilRunning()) {
    const check = await checkCustomFlags(settings.thorDir, flags.args)
    if (check.status === 'rejected') issues.push({ field: 'customFlags', message: `THOR does not accept the custom flags in Settings → Advanced. ${thorSaid(check.message ?? '')}${check.hint ? ` ${check.hint}` : ''}` })
  }
  // A thread count chosen for this scan is used as given; without one, the scan gets the CPU budget. More threads than cores can
  // help on slow storage, so this only guards against nonsense.
  const manual = draft.threads
  if (manual !== undefined && !(Number.isInteger(manual) && manual >= 1 && manual <= 256)) {
    issues.push({ field: 'threads', message: 'Use a whole number from 1 to 256, or leave it empty to use the CPU budget' })
  }
  // What the license covers decides how THOR is started. The answer is cached, so only the first scan after a new license waits for it.
  // While thor-util replaces the program and the signatures THOR is not started at all.
  const updating = utilRunning()
  const license = settings.thorDir && !updating ? await licenseProbe(settings.thorDir) : undefined
  const caps = license?.capabilities
  const mode = license?.scanMode
  if (updating) {
    issues.push({ field: 'license', message: 'thor-util is updating THOR. Start the scan when it has finished.' })
  } else if (!license || license.busy) {
    issues.push({ field: 'license', message: license?.busy ? 'Another THOR scan is running, so the license cannot be checked right now. Try again when it has finished.' : 'Choose the THOR folder in Settings first.' })
  } else if (!license.usable || !mode || !caps) {
    // THOR can fail for a reason that is not the license (a broken installation): then its own words say what, not "import a license".
    const [first, ...more] = license.problems ?? []
    issues.push({
      field: 'license',
      message: first
        ? `THOR could not complete its license check. It reported “${first}”${more.length ? ` and ${more.length} more` : ''}. See Settings.`
        : 'THOR has no usable license on this computer. Import one in Settings.'
    })
  } else if (draft.mappings.length > 0 && !caps.pathRemap) {
    issues.push({ field: 'mappings', message: `Original locations need a Forensic Lab license. ${caps.reasons.pathRemap ?? ''}`.trim() })
  }
  const config: RunConfig = {
    id,
    mode,
    rewriteHostname: caps?.hostname,
    evidenceLabel: draft.sourceHostname,
    sourceHostname: draft.sourceHostname.trim(),
    roots,
    sourceBaseline: sources,
    mappings: draft.mappings,
    targetOs: draft.targetOs === 'auto' ? inferTargetOs(draft.mappings) : draft.targetOs,
    threads: manual === undefined ? clampThreads(settings.threadBudget, cpuCores()) : Math.max(1, Math.floor(manual) || 1),
    threadsAuto: manual === undefined,
    fileSizeLimit: draft.fileSizeLimit || undefined,
    excludePaths: draft.excludePaths.filter(Boolean),
    // Kept with the scan, split into arguments: a scan that waits in the queue still starts with what was set when it was created.
    customFlags: flags.args.length && !flags.problems.length ? flags.args : undefined,
    // The audit trail is part of some editions only (THOR Lite has none).
    auditTrail: (draft.auditTrail ?? settings.auditTrail) && caps?.auditTrail !== false,
    outputDir,
    createdAt: new Date().toISOString()
  }
  return { config, issues }
}

let win: BrowserWindow | null = null
let runs: RunManager

/** Tells the page something. Once the window has been closed there is nobody to tell, and a closed window must not be touched. */
function send(channel: string, ...args: unknown[]) {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, ...args)
}

const nativeNotifications = new Set<Notification>()
let notificationProblem: string | undefined
function showNotification(n: ScanNotification): Promise<{ ok: boolean; error?: string }> {
  if (!Notification.isSupported()) return Promise.resolve({ ok: false, error: 'Desktop notifications are not supported on this system.' })
  return new Promise((resolve) => {
    let notice: Notification
    let done = false
    const finish = (ok: boolean, error?: string) => {
      if (done) return
      done = true; clearTimeout(timer)
      notificationProblem = error
      resolve({ ok, error })
    }
    const timer = setTimeout(() => finish(false, 'The operating system did not confirm the notification. Check notification permissions and Do Not Disturb.'), 5000)
    try {
      notice = new Notification({ title: n.title, body: n.body, silent: true })
      nativeNotifications.add(notice)
      if (nativeNotifications.size > 32) { const first = nativeNotifications.values().next().value!; first.close(); nativeNotifications.delete(first) }
      notice.once('show', () => finish(true))
      notice.once('failed', (_event, error) => { nativeNotifications.delete(notice); finish(false, error || 'Notification could not be shown.') })
      notice.once('close', () => nativeNotifications.delete(notice))
      notice.once('click', () => {
        if (!win || win.isDestroyed()) return
        if (win.isMinimized()) win.restore()
        win.show(); win.focus()
        if (runs.get(n.runId)) send('app:openRun', n.runId)
      })
      notice.show()
    } catch (e: any) { finish(false, e.message) }
  })
}

/** Closing the window and quitting ask first while scans run (see quitGuard.ts). */
const quitGuard = createQuitGuard({
  activeCount: () => runs?.activeCount() ?? 0,
  ask: async (active) => {
    const options = {
      type: 'warning' as const,
      message: `${plural(active, 'scan')} ${active === 1 ? 'is' : 'are'} still running.`,
      detail: 'Exiting cancels them; what they found so far is kept. Or keep the application open until they have finished.',
      buttons: ['Keep open', 'Cancel scans and exit'],
      defaultId: 0,
      cancelId: 0
    }
    const r = win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
    return r.response === 1
  },
  cancelAll: () => runs.cancelAll(),
  exit: () => app.quit()
})

/**
 * The window and taskbar icon on Linux and Windows (macOS shows the icon of the app bundle). It is read into memory because the
 * file sits inside the app archive when packaged; without it the window keeps the default icon.
 */
function windowIcon() {
  try {
    return nativeImage.createFromBuffer(fs.readFileSync(windowIconFile))
  } catch {
    return undefined
  }
}

async function createWindow() {
  win = new BrowserWindow({
    ...defaultWindowSize(screen.getPrimaryDisplay().workAreaSize),
    minWidth: WINDOW_MIN.width,
    minHeight: WINDOW_MIN.height,
    show: !process.env.THORLAB_E2E_HIDDEN && !smoke,
    backgroundColor: '#080F14',
    title: 'THOR UI',
    icon: windowIcon(),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  // A link opens in the person's browser only when it is one this application offers (shared/links.ts); a page never gets a window of its own.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isOpenableLink(url)) shell.openExternal(url).catch(() => undefined)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.on('close', (e) => {
    if (!quitGuard.allow()) e.preventDefault()
  })
  win.on('closed', () => {
    win = null
  })
  // The page shows the logo at the start when its address says so (ui/Splash.tsx).
  const splash = splashEnabled(process.env, !!smoke)
  if (process.env.ELECTRON_RENDERER_URL) await win.loadURL(splash ? `${process.env.ELECTRON_RENDERER_URL}?splash=1` : process.env.ELECTRON_RENDERER_URL)
  else await win.loadFile(path.join(__dirname, '../renderer/index.html'), splash ? { query: { splash: '1' } } : undefined)
}

function restoreRuns() {
  const dirs: string[] = []
  try {
    for (const d of fs.readdirSync(settings.resultsDir)) {
      const p = path.join(settings.resultsDir, d)
      if (fs.existsSync(path.join(p, 'run.json'))) dirs.push(p)
    }
  } catch {
    /* results dir not created yet */
  }
  return runs.restore(dirs)
}

app.whenReady().then(async () => {
  if (portableProblem) {
    // Strict portable: say why instead of silently writing to the user profile.
    if (smoke) {
      writeSmokeFailure(smoke, { portableError: portableProblem })
      return app.exit(1)
    }
    dialog.showErrorBox('THOR UI cannot start', portableProblem)
    return app.quit()
  }
  // Utility processes work with the release's runAsNode fuse disabled.
  sourceProbe.setLauncher((root) => {
    const child = utilityProcess.fork(path.join(__dirname, 'source-probe.js'), [root], { stdio: ['ignore', 'pipe', 'ignore'], serviceName: 'Evidence source check' })
    return utilityProbeProcess(child)
  })
  loadSettings()
  // THORLAB_NO_COMMAND=1 runs scans without the live command channel (the CPU limit is then fixed when a scan starts).
  runs = new RunManager(() => settings, { command: process.env.THORLAB_NO_COMMAND !== '1' })
  runs.on('update', (s) => send('runs:update', s))
  await restoreRuns()
  if (process.platform === 'win32') app.setAppUserModelId('com.nextron-systems.thor-ui')
  const notifications = new NotificationTracker(() => settings.notifications, n => { void showNotification(n) })
  notifications.seed(runs.list())
  runs.on('update', s => notifications.update(s))
  let checkingDisk = false
  const diskTimer = setInterval(async () => {
    if (checkingDisk || !notificationSettings(settings.notifications).enabled) return
    checkingDisk = true
    try {
      const folders = new Map<string, (ReturnType<RunManager['list']>)[number]>()
      for (const run of runs.list()) if (['Starting', 'Running', 'Finalizing'].includes(run.state)) folders.set(path.dirname(run.config.outputDir), run)
      for (const [folder, run] of folders) notifications.disk(folder, await freeSpace(folder), run)
    } finally { checkingDisk = false }
  }, 30000)
  diskTimer.unref()
  app.once('will-quit', () => { clearInterval(diskTimer); for (const notice of nativeNotifications) notice.close() })
  ipcMain.handle('notifications:test', () => showNotification({ runId: '', title: 'THOR UI - Test notification', body: 'Desktop notifications are working.' }))
  ipcMain.handle('notifications:status', () => ({ supported: Notification.isSupported(), error: notificationProblem }))

  ipcMain.handle('settings:get', () => settings)
  ipcMain.handle('settings:set', (_e, s: Settings) => {
    saveSettings(s)
    // The CPU budget also governs scans that are already running.
    runs.applyBudget()
    return settings
  })
  // THOR is not started for the license while thor-util replaces its files.
  ipcMain.handle('thor:info', (_e, withLicenses: boolean, force?: boolean) => getThorInfo(settings.thorDir, withLicenses && !utilRunning(), !!force))
  ipcMain.handle('thor:openFolder', () => (settings.thorDir ? shell.openPath(settings.thorDir) : undefined))
  ipcMain.handle('dialog:folder', async (_e, title: string) => {
    const r = await dialog.showOpenDialog(win!, { title, properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('dialog:lic', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Select license', properties: ['openFile'], filters: [{ name: 'THOR license', extensions: ['lic'] }] })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('license:import', (_e, file: string) => importLicenseFile(settings.thorDir, file))
  // The API key is used for these calls only. It is not stored or logged.
  ipcMain.handle('setup:lookup', async (_e, key: string) => {
    const client = { base: endpoints().portal, key: String(key).trim() }
    if (!client.key) throw new SetupError('Enter your Customer Portal API key.')
    return lookup(client, os.hostname())
  })
  let setupRun: AbortController | undefined
  /** One download at a time. Without a working THOR in the folder, THOR is downloaded to the default folder; otherwise only the license is added. */
  const runSetup = async (work: (w: { thorDir: string; program: boolean; signal: AbortSignal; onProgress: (p: SetupProgress) => void }) => Promise<SetupResult>) => {
    if (setupRun) throw new SetupError('A download is already running.')
    const abort = (setupRun = new AbortController())
    const program = !(settings.thorDir && findBinary(settings.thorDir))
    try {
      const r = await work({ thorDir: program ? defaultThorDir() : settings.thorDir, program, signal: abort.signal, onProgress: (p) => send('setup:progress', p) })
      if (program) saveSettings({ ...settings, thorDir: r.thorDir })
      return r
    } finally {
      setupRun = undefined
    }
  }
  ipcMain.handle('setup:install', (_e, key: string, pick: SetupPick, development: boolean) =>
    runSetup((w) =>
      install({
        portal: { base: endpoints().portal, key: String(key).trim(), signal: w.signal },
        updateBase: endpoints().update,
        thorDir: w.thorDir,
        program: w.program,
        pick,
        hostname: os.hostname(),
        platform: process.platform,
        arch: process.arch,
        development: !!development,
        onProgress: w.onProgress,
        signal: w.signal
      })
    )
  )
  // A license file the user already has, and no THOR folder: THOR is downloaded for that license.
  ipcMain.handle('setup:licenseFile', (_e, file: string, development: boolean) =>
    runSetup((w) => {
      if (!w.program) throw new SetupError('A THOR folder is already set up. Import the license into it instead.')
      return installForLicenseFile({ file: String(file), updateBase: endpoints().update, thorDir: w.thorDir, platform: process.platform, arch: process.arch, development: !!development, onProgress: w.onProgress, signal: w.signal })
    })
  )
  ipcMain.handle('util:run', (_e, action: UtilAction, development: boolean) => {
    if (action !== 'update' && action !== 'upgrade') return { ok: false, output: '', error: 'Unknown action.' }
    // The program and the signatures are in use while a scan runs.
    if (runs.activeCount() > 0) return { ok: false, output: '', error: 'A scan is running. Wait until it has finished.' }
    return runThorUtil(settings.thorDir, action, !!development, (line) => send('util:progress', line))
  })
  ipcMain.handle('util:cancel', () => cancelUtil())
  ipcMain.handle('setup:cancel', () => setupRun?.abort())
  // Settings → Advanced asks while the flags are typed. THOR UI's own objections are the page's to show (it has the same function); this is THOR's.
  ipcMain.handle('flags:check', async (_e, text: unknown): Promise<FlagCheck> => {
    const { args, problems } = checkFlagsText(typeof text === 'string' ? text : '')
    if (problems.length) return { status: 'unchecked', message: problems[0] }
    if (utilRunning()) return { status: 'unchecked', message: 'thor-util is replacing files in the THOR folder. Try again when it has finished.' }
    return checkCustomFlags(settings.thorDir, args)
  })
  ipcMain.handle('scan:validate', async (_e, d: ScanDraft) => (await prepare(d)).issues)
  ipcMain.handle('scan:start', async (_e, d: ScanDraft) => {
    const { config, issues } = await prepare(d)
    if (issues.length) return { issues }
    return { summary: runs.enqueue(config), issues: [] }
  })
  ipcMain.handle('runs:search', (_e, query) => runs.search(query))
  ipcMain.handle('runs:list', () => runs.list())
  ipcMain.handle('run:cancel', (_e, id: string) => runs.cancel(id))
  ipcMain.handle('run:findings', (_e, id: string, q: FindingQuery) => runs.findings(id, q))
  ipcMain.handle('run:issues', (_e, id: string) => runs.issues(id))
  ipcMain.handle('run:command', (_e, id: string) => runs.command(id))
  ipcMain.handle('run:finding', (_e, id: string, seq: number) => runs.finding(id, seq))
  // What the reader decides about the findings (hide by text, mark relevant). Saved with the scan; see main/triage.ts.
  ipcMain.handle('run:triage', (_e, id: unknown) => (typeof id === 'string' ? runs.triage(id) : undefined))
  ipcMain.handle('run:filter:add', (_e, id: unknown, text: unknown) => (typeof id === 'string' && typeof text === 'string' ? runs.addFilter(id, text.slice(0, 5000)) : { ok: false, error: 'That is not a text.' }))
  ipcMain.handle('run:filter:remove', (_e, id: unknown, filterId: unknown) => (typeof id === 'string' && typeof filterId === 'string' ? runs.removeFilter(id, filterId.slice(0, 80)) : undefined))
  ipcMain.handle('run:filter:clear', (_e, id: unknown) => (typeof id === 'string' ? runs.clearFilters(id) : undefined))
  ipcMain.handle('run:relevant', (_e, id: unknown, seq: unknown, on: unknown) => (typeof id === 'string' && typeof seq === 'number' && typeof on === 'boolean' ? runs.setRelevant(id, seq, on) : undefined))
  ipcMain.handle('run:note', (_e, id: string, seq: number) => runs.note(id, seq))
  ipcMain.handle('run:note:set', (_e, id: unknown, seq: unknown, key: unknown, text: unknown, expectedAt: unknown) => {
    if (typeof id !== 'string' || !Number.isInteger(seq) || typeof key !== 'string' || typeof text !== 'string' || (expectedAt !== undefined && typeof expectedAt !== 'string')) throw new Error('Invalid note')
    return runs.setNote(id, seq as number, key, text, expectedAt as string | undefined)
  })
  ipcMain.handle('run:handover', async (_e, id: string, format: string) => {
    if (format !== 'html' && format !== 'json') return { ok: false, error: 'Unknown export format.' }
    try {
      const data = await runs.handover(id)
      const file = await dialog.showSaveDialog(win!, { title: 'Export analyst handover', defaultPath: `handover-${id}.${format}`, filters: [{ name: format === 'html' ? 'HTML handover' : 'JSON handover', extensions: [format] }] })
      if (file.canceled || !file.filePath) return { ok: false, cancelled: true }
      const dest = path.resolve(file.filePath)
      const actual = path.join(real(path.dirname(dest)), path.basename(dest))
      const under = (root: string) => { const rel = path.relative(root, actual); return !rel || (!rel.startsWith('..') && !path.isAbsolute(rel)) }
      if (data.scan.config.roots.some(r => under(path.resolve(r.path)) || under(data.scan.config.sourceBaseline?.find(s => s.path === r.path)?.identity?.realPath ?? path.resolve(r.path)))) throw new Error('Choose an export destination outside the evidence directories.')
      // Never replace a scan log, manifest, notes or another operational file.
      if (under(real(data.scan.config.outputDir)) && !/^handover[-.].*\.(html|json)$/i.test(path.basename(dest))) throw new Error('Use a filename beginning with handover- inside the scan results folder.')
      const body = format === 'html' ? handoverHtml(data) : JSON.stringify(data, null, 2) + '\n'
      const tmp = `${dest}.${crypto.randomBytes(6).toString('hex')}.tmp`
      try { await fs.promises.writeFile(tmp, body, { flag: 'wx' }); await fs.promises.rename(tmp, dest) }
      finally { await fs.promises.rm(tmp, { force: true }).catch(() => undefined) }
      return { ok: true, path: dest }
    } catch (e: any) { return { ok: false, error: e.message } }
  })
  ipcMain.handle('run:reasons', (_e, id: string, seq: number, q: { search?: string; offset: number; limit: number }) => runs.reasons(id, seq, q))
  ipcMain.handle('run:raw', (_e, id: string, seq: number) => runs.raw(id, seq))
  ipcMain.handle('run:diagnostics', (_e, id: string) => runs.diagnostics(id))
  ipcMain.handle('run:progress', (_e, id: string) => runs.progressDetail(id))
  ipcMain.handle('run:usage', (_e, id: string) => runs.usage(id))
  ipcMain.handle('run:workers', (_e, id: string) => runs.workers(id))
  ipcMain.handle('run:skip', (_e, id: string, taskId: string) => runs.skipElement(String(id), String(taskId).slice(0, 200)))
  ipcMain.handle('app:copy', (_e, text: string) => clipboard.writeText(String(text)))
  ipcMain.handle('app:capabilities', () => capabilities())
  // Only the settings file can be shown, and it is named here, not by the page: the renderer cannot ask for another path.
  ipcMain.handle('app:reveal', (_e, what: string) => {
    if (what !== 'settings') return
    const file = settingsFile()
    if (fs.existsSync(file)) shell.showItemInFolder(file)
    else return shell.openPath(path.dirname(file)) // nothing has been saved yet: the folder it will be in
  })
  ipcMain.handle('app:freeSpace', (_e, dir: string) => freeSpace(String(dir)))
  ipcMain.handle('run:archive', (_e, id: unknown, on: unknown): RunActionResult => (typeof id === 'string' && typeof on === 'boolean' ? runs.archive(id, on) : { ok: false, error: 'That is not a scan.' }))
  ipcMain.handle('run:folderBytes', (_e, id: unknown) => (typeof id === 'string' ? runs.folderBytes(id) : undefined))
  // For good: Archive is the way to keep a scan out of the list. The page asks first and says that it cannot be undone.
  ipcMain.handle('run:delete', (_e, id: unknown): Promise<RunActionResult> | RunActionResult => (typeof id === 'string' ? runs.remove(id) : { ok: false, error: 'That is not a scan.' }))
  ipcMain.handle('run:open', async (_e, id: string, what: 'folder' | 'report') => {
    const s = runs.get(id)
    if (!s) return
    if (what === 'folder') return shell.openPath(s.config.outputDir)
    if (s.reportPath && fs.existsSync(s.reportPath)) return shell.openPath(s.reportPath)
  })
  await createWindow()
  if (smoke) app.exit((await runSmokeTest(win!, smoke, { dataDir: portable?.dataDir })) ? 0 : 1)
})

app.on('before-quit', (e) => {
  if (!quitGuard.allow()) e.preventDefault()
})

app.on('will-quit', () => { killHelpers(); sourceProbe.close() })
app.on('window-all-closed', () => app.quit())
