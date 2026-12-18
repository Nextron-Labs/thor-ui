import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, net, Notification, screen, session, shell, utilityProcess, type ContextMenuParams, type IpcMainInvokeEvent } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { notificationSettings } from '../shared/notifications'
import { NotificationTracker, type ScanNotification } from './notifications'
import { thorPreflight } from './workflows/preflight'
import { CUSTOM_FLAGS_MAX_CHARS, checkFlagsText } from '../shared/customFlags'
import { checkSetDescription, checkSetName, filterSetFileName, filterSetJson, FILTER_SET_SUFFIX, MAX_FILTER_SET_BYTES, parseFilterSet } from '../shared/filterSet'
import { plural } from '../shared/format'
import { MAX_RULES_OFF } from '../shared/rules'
import { MAX_FILTERS } from '../shared/triage'
import { isOpenableLink } from '../shared/links'
import type { Capabilities, FilterExportResult, FilterImportOpen, FindingQuery, RuleChangeResult, FlagCheck, RunActionResult, ScanDraft, Settings, SetupPick, SetupProgress, SetupResult, UtilAction } from '../shared/types'
import { appFolder, dataDirFor, ensureWritableDir, freeSpace, fromStoredPath, resolveReal, toStoredPath, unwritableMessage } from './paths'
import { initLog, log, logFile, logTail } from './appLog'
import { exportDestinationProblem, writeWhole } from './exportDest'
import { crossScanQuery, findingQuery, Grants, int, reasonsQuery, RULE_KEY_MAX, scanDraft, text as checkedText, textList } from './ipcInput'
import { installAppMenu } from './appMenu'
import { createQuitGuard } from './quitGuard'
import { normaliseSettings, readSettings, SETTING_LABELS, SETTINGS_VERSION, type SettingsFileState, writeSettings } from './settingsFile'
import { handoverHtml } from './handover'
import { RunManager } from './runner'
import { prepareScan } from './scanPrepare'
import { sourceProbe, utilityProbeProcess } from './sourceHealth'
import { runSmokeTest, smokeFile, writeSmokeFailure } from './smoke'
import { setHttpFetch } from './http'
import { checkedKey, lookup, PORTAL_URL, SetupError } from './portal'
import { cleanStaging, install, installForLicenseFile, IssuedLicenseKept } from './setup'
import { splashEnabled } from './splash'
import { defaultWindowSize, WINDOW_MIN } from './windowSize'
import { checkCustomFlags, getThorInfo, importLicenseFile, killHelpers, setThorLauncher } from './thor'
import { standInLauncher } from './standin'
import { UPDATE_URL } from './update'
import { cancelUtil, killUtil, runThorUtil, utilRunning } from './util'
import { cpuCores } from './usage'
import { DefinitionService } from './workflows/definitions'
import { WorkflowEngine } from './workflows/engine'
import { checkShells, detectShells } from './workflows/exec'
import { runManagerScans } from './workflows/scans'
import { WorkflowStore } from './workflows/store'
import { EXAMPLES, exampleDefinition } from '../shared/workflow/examples'
import type { ExecTarget, ParamValue } from '../shared/workflow/types'
import { validateDefinition } from '../shared/workflow/validate'
import windowIconFile from '../../build/icons/512x512.png?asset'

const launch ={ platform: process.platform, execPath: process.execPath, env: process.env }
// Test harness hook, never in a packaged build: THOR stand-ins written as Node scripts can be started on Windows too (src/main/standin.ts).
if (!app.isPackaged && process.env.THORLAB_STANDIN === '1') setThorLauncher(standInLauncher)
const smoke = smokeFile(process.argv)

/**
 * Strict portable mode (packaged builds): settings, the browser profile and the default results folder live in
 * ThorLabData beside the application, so nothing is left in the user profile. This must run before the app is ready.
 */
let portable: { root: string; dataDir: string } | undefined
let portableProblem: string | undefined
/**
 * Test harness hooks are read by development builds only: a packaged build must not let an environment variable load another page with
 * the bridge to the main process (ELECTRON_RENDERER_URL), move its settings and profile (THORLAB_USER_DATA) or hide its window.
 */
const devHooks = !app.isPackaged
if (devHooks && process.env.THORLAB_USER_DATA) {
  // Test harness hook (never set in normal use): isolate settings and results.
  app.setPath('userData', process.env.THORLAB_USER_DATA)
  app.setPath('logs', path.join(process.env.THORLAB_USER_DATA, 'logs'))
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

/**
 * One THOR UI per profile (the lock follows the userData folder set above). A second start would restore this instance's running
 * and queued scans as interrupted, rewrite their manifests, offer to delete folders THOR is still writing, and both would overwrite
 * each other's settings, decisions and notes. The second start shows the window that is already open and ends.
 */
const primary = app.requestSingleInstanceLock()
if (!primary) app.exit(0)
else {
  // The application's own log (see appLog.ts), and what reaches no handler of its own goes there instead of disappearing.
  try {
    initLog(app.getPath('logs'))
  } catch {
    /* no log rather than no application */
  }
  log('info', `THOR UI ${app.getVersion()} starts (Electron ${process.versions.electron}, ${process.platform} ${process.arch}${app.isPackaged ? (portable ? ', portable' : '') : ', development build'})`, { userData: app.getPath('userData') })
  let errorShown = false
  process.on('uncaughtException', (e) => {
    log('error', 'Uncaught exception in the main process', e)
    if (errorShown || !app.isReady()) return
    errorShown = true
    dialog.showErrorBox('THOR UI ran into an error', `It keeps running, but something may not work as expected. The details are in the log${logFile() ? `: ${logFile()}` : '.'}\n\n${String(e?.message ?? e).slice(0, 500)}`)
  })
  process.on('unhandledRejection', (r) => log('error', 'Unhandled promise rejection in the main process', r))
  app.on('child-process-gone', (_e, d) => {
    if (d.reason !== 'clean-exit') log('warn', `A helper process of the application ended: ${d.type}${d.name ? ` (${d.name})` : ''}, ${d.reason}, exit code ${d.exitCode}`)
  })
}
app.on('second-instance', () => {
  if (!win || win.isDestroyed()) return // still starting: the window appears when it is ready
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
})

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
  platform: `${process.platform} ${process.arch}`,
  settingsProblem: settingsState.problem,
  restoring,
  restoreProgress,
  logFile: logFile()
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
/** What settings.json held besides the settings, and what was wrong with it at the start (see settingsFile.ts). */
let settingsState: SettingsFileState = { extras: {}, version: SETTINGS_VERSION }
function loadSettings() {
  const { settings: loaded, ...state } = readSettings(settingsFile(), defaults(), cpuCores())
  settingsState = state
  // Paths under the application folder are saved relative to it so they survive a moved drive.
  settings = { ...loaded, thorDir: fromStoredPath(loaded.thorDir, portable?.root), resultsDir: fromStoredPath(loaded.resultsDir, portable?.root) }
}
/**
 * Settings never hold secrets; API keys live in memory only (OS credential store is a later step). The settings in memory change only
 * once the file has been written: a save that fails throws, and the app goes on with what is on disk.
 */
function saveSettings(input: unknown) {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const { settings: next, replaced } = normaliseSettings(raw, settings ?? defaults(), cpuCores())
  if (replaced.length) throw new Error(`The settings were not saved: ${replaced.map((k) => SETTING_LABELS[k] ?? k).join(', ')} ${replaced.length === 1 ? 'is' : 'are'} not valid.`)
  next.customFlags = (next.customFlags ?? '').trim().slice(0, CUSTOM_FLAGS_MAX_CHARS)
  if (settingsState.locked) {
    // The file could not be read at the start. Written over only once it can be read now, so its settings are not lost unseen.
    const again = readSettings(settingsFile(), defaults(), cpuCores())
    if (again.locked) throw new Error(`The settings were not saved: ${again.problem ?? 'the settings file cannot be read.'}`)
    settingsState = { extras: again.extras, version: again.version }
  }
  const file = settingsFile()
  const stored = { ...next, thorDir: toStoredPath(next.thorDir, portable?.root, path, resolveReal), resultsDir: toStoredPath(next.resultsDir, portable?.root, path, resolveReal) }
  try {
    writeSettings(file, stored, settingsState)
  } catch (e: any) {
    throw new Error(`The settings could not be saved to ${file} (${e?.code ?? e?.message}). Nothing was changed.`)
  }
  settings = next
  // Saved settings are this version's: what the start reported about the file no longer applies.
  settingsState = { extras: settingsState.extras, version: settingsState.version }
}

let win: BrowserWindow | null = null
/** The scans and workflow runs of the results folder are still being read (see restoreAll), and how far that has got. */
let restoring = true
let restoreProgress = { done: 0, total: 0 }
let runs: RunManager
let workflows: WorkflowEngine | undefined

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
        if (n.workflowRunId) send('app:openWorkflowRun', n.workflowRunId)
        else if (runs.get(n.runId)) send('app:openRun', n.runId)
      })
      notice.show()
    } catch (e: any) { finish(false, e.message) }
  })
}

/** What the page has not saved, as it says (see app:unsaved): "Settings", "The workflow “Triage”". */
let unsavedWork: string | undefined

/** Closing the window and quitting ask first while scans or workflows run, or while the page has unsaved changes (see quitGuard.ts). */
const quitGuard = createQuitGuard({
  unsaved: () => unsavedWork,
  askUnsaved: async (what) => {
    const options = {
      type: 'warning' as const,
      message: `${what} ${/^Settings$/.test(what) ? 'have' : 'has'} unsaved changes.`,
      detail: 'Exiting discards them. Keep editing to save them first.',
      buttons: ['Keep editing', 'Exit without saving'],
      defaultId: 0,
      cancelId: 0
    }
    const r = win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
    return r.response === 1
  },
  activeCount: () => (runs?.activeCount() ?? 0) + (workflows?.activeCount() ?? 0) + (utilRunning() ? 1 : 0),
  waitingCount: () => workflows?.waiting().length ?? 0,
  ask: async () => {
    const scans = runs?.activeCount() ?? 0
    const flows = workflows?.activeCount() ?? 0
    const util = utilRunning()
    // Runs that wait for the person keep what they set up until they go on: named, so that closing does not leave it behind unnoticed (audit L-59).
    const waiting = workflows?.waiting() ?? []
    const names = waiting.length > 2 ? plural(waiting.length, 'workflow') : waiting.map((n) => `“${n}”`).join(' and ')
    const what = [scans ? plural(scans, 'scan') : '', flows ? plural(flows, 'workflow') : '', util ? 'thor-util' : ''].filter(Boolean)
    const show = async (options: Electron.MessageBoxOptions) => (win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)).response
    if (!what.length) {
      const one = waiting.length === 1
      const r = await show({
        type: 'warning',
        message: `${one ? 'The workflow' : 'The workflows'} ${names} ${one ? 'waits' : 'wait'} for your decision.`,
        detail: `What ${one ? 'it' : 'they'} set up (a mounted image, a connection) stays in place until ${one ? 'it is' : 'they are'} continued after the next start, or stopped. Stop and exit stops ${one ? 'it' : 'them'} now and runs the cleanup steps before the application closes.`,
        buttons: ['Keep open', 'Exit', 'Stop and exit'],
        defaultId: 0,
        cancelId: 0
      })
      return r === 2 ? true : r === 1 ? 'leave' : false
    }
    const r = await show({
      type: 'warning',
      message: `${what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what[what.length - 1]}` : what[0]} ${scans + flows + (util ? 1 : 0) === 1 ? 'is' : 'are'} still running.`,
      detail:
        (flows
          ? 'Exiting stops them: scans are cancelled (what they found so far is kept), commands are ended, and the cleanup steps of the workflows run before the application closes.'
          : scans
            ? 'Exiting cancels them; what they found so far is kept.'
            : 'Exiting stops it.') +
        (util ? ' thor-util is replacing files in the THOR folder: stopping it can leave the folder half updated, so that THOR does not start until Update or Upgrade has been run again.' : '') +
        (waiting.length ? ` ${waiting.length === 1 ? 'The workflow' : 'The workflows'} ${names} ${waiting.length === 1 ? 'waits' : 'wait'} for your decision: ${waiting.length === 1 ? 'it is' : 'they are'} stopped too, and the cleanup steps run.` : '') +
        ' Or keep the application open until they have finished.',
      buttons: ['Keep open', flows || waiting.length ? 'Stop and exit' : 'Cancel scans and exit'],
      defaultId: 0,
      cancelId: 0
    })
    return r === 1
  },
  cancelAll: (waiting) => {
    // Workflows first: their scans are then cancelled as part of a stop, not from outside. Nothing new starts afterwards.
    workflows?.stopAll('app-quit', waiting)
    runs.cancelAll(true)
    cancelUtil()
  },
  exit: () => app.quit(),
  // A cleanup command that hangs (an unmount of a share that is gone) kept the application open for ever (audit M-44).
  askStillStopping: async () => {
    const scans = runs?.activeCount() ?? 0
    const flows = workflows?.activeCount() ?? 0
    const util = utilRunning()
    const what = [scans ? plural(scans, 'scan') : '', flows ? plural(flows, 'workflow') : '', util ? 'thor-util' : ''].filter(Boolean)
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      message: `${what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what[what.length - 1]}` : (what[0] ?? 'Something')} ${scans + flows + (util ? 1 : 0) === 1 ? 'has' : 'have'} not ended yet.`,
      detail:
        (flows ? 'A cleanup command may hang, such as an unmount of a share that is gone. ' : '') +
        'Exit now ends everything that still runs at once.' +
        (flows ? ' Cleanup that has not finished is not done: what it should have undone stays in place, and the run lists it when THOR UI starts again.' : '') +
        (util ? ' thor-util is ended too, which can leave the THOR folder half updated.' : '') +
        ' Or keep waiting: the application closes by itself when everything has ended.',
      buttons: ['Keep waiting', 'Exit now'],
      defaultId: 0,
      cancelId: 0
    }
    const r = win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
    return r.response === 1
  },
  forceExit: () => {
    workflows?.killAll()
    runs.killAll()
    killUtil()
    app.quit()
  }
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
  // The window opens maximized: it fills the screen but keeps its title bar, and the taskbar or Dock stays visible (it is not full screen).
  // The size below is the one it returns to when it is restored. A window that a script drives stays hidden and keeps that size.
  const visible = !(devHooks && process.env.THORLAB_E2E_HIDDEN) && !smoke
  win = new BrowserWindow({
    ...defaultWindowSize(screen.getPrimaryDisplay().workAreaSize),
    minWidth: WINDOW_MIN.width,
    minHeight: WINDOW_MIN.height,
    show: false,
    backgroundColor: '#1B1C1F',
    title: 'THOR UI',
    icon: windowIcon(),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // No developer tools in a packaged build: they reach the page's bridge to the main process.
      devTools: devHooks,
      // The dictionary would be downloaded from Google's servers on Windows and Linux: no request leaves a lab for that.
      spellcheck: false
    }
  })
  // A link opens in the person's browser only when it is one this application offers (shared/links.ts); a page never gets a window of its own.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isOpenableLink(url)) shell.openExternal(url).catch(() => undefined)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  // The usual menu on a right click: Cut, Copy, Paste and Select all in a field, Copy on selected text. Electron shows none by itself.
  win.webContents.on('context-menu', (_e, p) => {
    const menu = editMenu(p)
    if (menu && win && !win.isDestroyed()) menu.popup({ window: win })
  })
  win.on('close', (e) => {
    if (!quitGuard.allow()) e.preventDefault()
  })
  // The page holds its unload while it has unsaved changes (useUnsavedWork). Closing has asked already (the quit guard); a reload has not.
  win.webContents.on('will-prevent-unload', (e) => {
    if (quitGuard.discarded() || !win || win.isDestroyed()) return e.preventDefault()
    const what = unsavedWork ?? 'This page'
    const r = dialog.showMessageBoxSync(win, {
      type: 'warning',
      message: `${what} ${/^Settings$/.test(what) ? 'have' : 'has'} unsaved changes.`,
      detail: 'Leaving the page discards them.',
      buttons: ['Keep editing', 'Discard changes'],
      defaultId: 0,
      cancelId: 0
    })
    if (r === 1) e.preventDefault()
  })
  win.on('closed', () => {
    win = null
  })
  // Maximized before it is shown, so that it does not appear at the smaller size first. maximize() shows the window as well.
  if (visible) {
    win.maximize()
    win.show()
  }
  // The page of the window crashed or was killed: say so and offer to load it again, instead of leaving an empty window.
  win.webContents.on('render-process-gone', async (_e, d) => {
    log('error', `The window's page stopped: ${d.reason}, exit code ${d.exitCode}`)
    if (d.reason === 'clean-exit' || !win || win.isDestroyed()) return
    const r = await dialog.showMessageBox(win, {
      type: 'error',
      message: 'The THOR UI window stopped working.',
      detail: `Scans go on. Reload the window to see them again.${logFile() ? ` The log is ${logFile()}.` : ''}`,
      buttons: ['Reload', 'Quit'],
      defaultId: 0,
      cancelId: 0
    })
    if (r.response === 0 && win && !win.isDestroyed()) win.webContents.reload()
    else app.quit()
  })
  // The page shows the logo at the start when its address says so (ui/Splash.tsx).
  const splash = splashEnabled(devHooks ? process.env : { ...process.env, THORLAB_E2E_HIDDEN: undefined }, !!smoke)
  if (devHooks && process.env.ELECTRON_RENDERER_URL) await win.loadURL(splash ? `${process.env.ELECTRON_RENDERER_URL}?splash=1` : process.env.ELECTRON_RENDERER_URL)
  else await win.loadFile(path.join(__dirname, '../renderer/index.html'), splash ? { query: { splash: '1' } } : undefined)
}

/** The scan folders of the results folder: those with a run.json. */
function scanDirs(): string[] {
  const dirs: string[] = []
  try {
    for (const d of fs.readdirSync(settings.resultsDir)) {
      const p = path.join(settings.resultsDir, d)
      if (fs.existsSync(path.join(p, 'run.json'))) dirs.push(p)
    }
  } catch {
    /* results dir not created yet */
  }
  return dirs
}

function restoreRuns(onProgress?: (done: number, total: number) => void) {
  return runs.restore(scanDirs(), onProgress)
}

/** The page this application loads: its own file, or in development the dev server that ELECTRON_RENDERER_URL names. */
function isAppPage(url: string): boolean {
  if (devHooks && process.env.ELECTRON_RENDERER_URL) {
    try {
      if (new URL(url).origin === new URL(process.env.ELECTRON_RENDERER_URL).origin) return true
    } catch {
      /* not a URL */
    }
  }
  try {
    return url.startsWith('file:') && path.resolve(fileURLToPath(url)) === path.resolve(path.join(__dirname, '../renderer/index.html'))
  } catch {
    return false
  }
}

/**
 * Every call from a page goes through here: only the application's own page in its own window may ask the main process for anything,
 * not a frame inside it and not another page (navigation is prevented as well, see createWindow).
 */
function handle(channel: string, fn: (e: IpcMainInvokeEvent, ...args: any[]) => unknown) {
  ipcMain.handle(channel, (e, ...args) => {
    if (!win || win.isDestroyed() || e.sender !== win.webContents || !e.senderFrame || e.senderFrame !== win.webContents.mainFrame || !isAppPage(e.senderFrame.url)) {
      log('warn', `A call to ${channel} from a page that is not the application's was refused`, e.senderFrame?.url)
      throw new Error('Not allowed.')
    }
    return fn(e, ...args)
  })
}

/**
 * The same for the one call that has to be answered while the page waits: notes typed just before the window closes are saved from the
 * page's beforeunload, where nothing asynchronous finishes.
 */
function handleSync(channel: string, fn: (...args: any[]) => unknown) {
  ipcMain.on(channel, (e, ...args) => {
    if (!win || win.isDestroyed() || e.sender !== win.webContents || !e.senderFrame || e.senderFrame !== win.webContents.mainFrame || !isAppPage(e.senderFrame.url)) {
      log('warn', `A call to ${channel} from a page that is not the application's was refused`, e.senderFrame?.url)
      e.returnValue = { error: 'Not allowed.' }
      return
    }
    try {
      e.returnValue = fn(...args)
    } catch (err: any) {
      e.returnValue = { error: err?.message ?? String(err) }
    }
  })
}

/** The right-click menu for a field or for selected text (see createWindow); none elsewhere. */
function editMenu(p: ContextMenuParams): Menu | null {
  if (p.isEditable) {
    return Menu.buildFromTemplate([
      { role: 'cut', enabled: p.editFlags.canCut },
      { role: 'copy', enabled: p.editFlags.canCopy },
      { role: 'paste', enabled: p.editFlags.canPaste },
      { type: 'separator' },
      { role: 'selectAll', enabled: p.editFlags.canSelectAll }
    ])
  }
  if (p.selectionText.trim()) return Menu.buildFromTemplate([{ role: 'copy' }])
  return null
}

/** Folders and license files the person chose in the application's own dialogs (see Grants in ipcInput.ts). */
const grants = new Grants()

app.whenReady().then(async () => {
  // Another instance holds this profile; this one is already exiting and must not read or write anything.
  if (!primary) return
  if (portableProblem) {
    // Strict portable: say why instead of silently writing to the user profile.
    if (smoke) {
      writeSmokeFailure(smoke, { portableError: portableProblem })
      return app.exit(1)
    }
    dialog.showErrorBox('THOR UI cannot start', portableProblem)
    return app.quit()
  }
  installAppMenu({ platform: process.platform, development: devHooks })
  // The Customer Portal and the update server through Chromium's network stack: the system's proxy and certificates (audit L-30).
  setHttpFetch(net.fetch as unknown as typeof fetch)
  // The page asks for no permission (camera, notifications, clipboard, location ...): every request is refused.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, done) => done(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  // Utility processes work with the release's runAsNode fuse disabled.
  sourceProbe.setLauncher((root) => {
    const child = utilityProcess.fork(path.join(__dirname, 'source-probe.js'), [root], { stdio: ['ignore', 'pipe', 'ignore'], serviceName: 'Evidence source check' })
    return utilityProbeProcess(child)
  })
  loadSettings()
  // A setup that did not end (the application was closed or crashed during a download) leaves a staging folder next to the THOR folder.
  setImmediate(() => cleanStaging(path.dirname(defaultThorDir())))
  // THORLAB_NO_COMMAND=1 runs scans without the live command channel (the CPU limit is then fixed when a scan starts).
  // While thor-util replaces files in the THOR folder, queued scans wait (the check before a scan is created says so as well).
  runs = new RunManager(() => settings, { command: process.env.THORLAB_NO_COMMAND !== '1', folderBusy: utilRunning })
  runs.on('update', (s) => send('runs:update', s))
  // Workflows after the scans: a scan step that was running is reconciled with what became of its scan (see restoreAll below).
  const workflowStore = new WorkflowStore(path.join(app.getPath('userData'), 'workflows'), () => path.join(settings.resultsDir, 'workflow-runs'))
  // What PATH offers, at once; then each shell is tried on a small script, and only one that can run it is offered (audit L-65).
  let shells = detectShells()
  const checkAllShells = () =>
    checkShells()
      .then((found) => (shells = found))
      .catch(() => shells)
  let shellCheck = checkAllShells()
  const engine = new WorkflowEngine({
    store: workflowStore,
    scans: runManagerScans(runs, (draft, origin) => prepareScan(draft, settings, { origin })),
    shells: () => shells,
    // THOR folder and license, once at the start instead of for every item (audit L-56).
    preflight: (def) => thorPreflight(def, settings.thorDir)
  })
  workflows = engine
  let runProblems: ReturnType<WorkflowEngine['restore']> = []
  const definitions = new DefinitionService(workflowStore)
  engine.on('update', (entry) => send('workflows:update', entry))
  if (process.platform === 'win32') app.setAppUserModelId('com.nextron-systems.thor-ui')
  const notifications = new NotificationTracker(() => settings.notifications, n => { void showNotification(n) })

  /**
   * The scans and workflow runs of the results folder, read after the window is there: every log is read again, which takes long for a
   * lab with a history, and a start that shows nothing for that long invites a second one. The page shows how far it has got.
   */
  const restoreAll = async () => {
    try {
      await restoreRuns((done, total) => {
        restoreProgress = { done, total }
        send('app:restoreProgress', restoreProgress)
      })
    } catch (e: any) {
      // Every scan folder is checked on its own (see RunManager.restore); this is for what nobody expected.
      log('error', 'Earlier scans could not be listed', e)
      dialog.showErrorBox('Earlier scans could not be listed', String(e?.message ?? e))
    }
    const unreadable = runs.unreadable()
    log(unreadable.length ? 'warn' : 'info', `Listed ${plural(runs.list().length, 'scan')} from ${settings.resultsDir}${unreadable.length ? `; ${plural(unreadable.length, 'scan folder')} could not be listed` : ''}`, unreadable.length ? unreadable : undefined)
    if (settingsState.problem) log('warn', `settings.json: ${settingsState.problem}`)
    // Each change of a scan's state goes into the log from here on (the scan's own folder has the details).
    const states = new Map(runs.list().map((r) => [r.config.id, r.state as string]))
    runs.on('update', (s) => {
      if (states.get(s.config.id) === s.state) return
      states.set(s.config.id, s.state)
      log(s.state === 'Failed' ? 'warn' : 'info', `Scan ${s.config.id} ${s.state}${s.issueErrors ? ` (${plural(s.issueErrors, 'error issue')})` : ''}`, s.state === 'Queued' ? { folder: s.config.outputDir } : undefined)
    })
    try {
      runProblems = engine.restore()
    } catch (e: any) {
      log('error', 'Earlier workflow runs could not be listed', e)
    }
    notifications.seed(runs.list())
    runs.on('update', (s) => notifications.update(s))
    notifications.seedWorkflows(engine.list())
    engine.on('update', (entry) => notifications.workflow(entry))
    restoring = false
    send('app:restored')
  }
  /**
   * The results folder was changed in Settings: its scans and workflow runs are listed instead of the old folder's, at once, not at the
   * next start (audit M-14). Nothing is queued or running (settings:set makes sure). The page shows how far the reading has got.
   */
  const reloadResults = async () => {
    restoring = true
    restoreProgress = { done: 0, total: 0 }
    try {
      await runs.reload(scanDirs(), (done, total) => {
        restoreProgress = { done, total }
        send('app:restoreProgress', restoreProgress)
      })
      try {
        runProblems = engine.restore()
      } catch (e: any) {
        log('error', 'Workflow runs could not be listed', e)
      }
      notifications.seed(runs.list())
      notifications.seedWorkflows(engine.list())
      log('info', `Results folder changed to ${settings.resultsDir}: listed ${plural(runs.list().length, 'scan')}`)
    } finally {
      restoring = false
    }
  }
  let checkingDisk = false
  /**
   * The drive of the results folder while scans write to it: low on space is said in the window (a banner, see app:lowDisk), whether or not
   * desktop notifications are on, which they are not by default (audit L-31). A scan that fills the drive leaves damaged records behind.
   */
  let lowDisk: { folder: string; free: number; limit: number } | undefined
  const diskTimer = setInterval(async () => {
    if (checkingDisk) return
    checkingDisk = true
    try {
      const limit = notificationSettings(settings.notifications).lowDiskGiB * 1024 ** 3
      const folders = new Map<string, (ReturnType<RunManager['list']>)[number]>()
      for (const run of runs.list()) if (['Starting', 'Running', 'Finalizing'].includes(run.state)) folders.set(path.dirname(run.config.outputDir), run)
      let low: typeof lowDisk
      for (const [folder, run] of folders) {
        const free = await freeSpace(folder)
        if (notificationSettings(settings.notifications).enabled) notifications.disk(folder, free, run)
        if (free !== undefined && free < limit && (!low || free < low.free)) low = { folder, free, limit }
      }
      if (JSON.stringify(low) !== JSON.stringify(lowDisk)) {
        lowDisk = low
        send('app:lowDisk', lowDisk ?? null)
      }
    } finally { checkingDisk = false }
  }, 30000)
  handle('app:lowDisk', () => lowDisk ?? null)
  diskTimer.unref()
  app.once('will-quit', () => { clearInterval(diskTimer); for (const notice of nativeNotifications) notice.close() })
  handle('notifications:test', () => showNotification({ runId: '', title: 'THOR UI - Test notification', body: 'Desktop notifications are working.' }))
  handle('notifications:status', () => ({ supported: Notification.isSupported(), error: notificationProblem }))

  handle('settings:get', () => settings)
  // The page says what it has not saved, so that closing, quitting and reloading ask first (audit M-28).
  handle('app:unsaved', (_e, what: unknown) => {
    unsavedWork = typeof what === 'string' && what.trim() ? what.trim().slice(0, 200) : undefined
  })
  handle('settings:set', async (_e, s: unknown) => {
    // The application runs the program in the THOR folder: another folder is taken only when the person chose it in the application's
    // dialog (or the application downloaded THOR into it), not because the page named it.
    const next = s && typeof s === 'object' ? (s as { thorDir?: unknown }).thorDir : undefined
    if (typeof next === 'string' && next && next !== settings.thorDir && !grants.has(next) && path.resolve(next) !== path.resolve(defaultThorDir()))
      throw new Error('Another THOR folder is only taken when it is chosen in the folder dialog.')
    // Another results folder: its scans are listed instead (audit M-14). Not while scans or workflows run or wait, nor while the list is
    // still being read: they belong to the folder they started in.
    const nextResults = s && typeof s === 'object' ? (s as { resultsDir?: unknown }).resultsDir : undefined
    const switching = typeof nextResults === 'string' && !!nextResults && path.resolve(nextResults) !== path.resolve(settings.resultsDir)
    if (switching) {
      if (restoring) throw new Error('The scans of the results folder are still being read. Change the results folder when that has finished.')
      const busy = runs.busyCount()
      if (busy) throw new Error(`${busy === 1 ? 'A scan is' : `${plural(busy, 'scan')} are`} queued or running. The results folder can be changed when ${busy === 1 ? 'it has' : 'they have'} finished or ${busy === 1 ? 'was' : 'were'} cancelled.`)
      const flows = workflows?.activeCount() ?? 0
      if (flows) throw new Error(`${flows === 1 ? 'A workflow is' : `${plural(flows, 'workflow')} are`} running. The results folder can be changed when ${flows === 1 ? 'it has' : 'they have'} finished.`)
    }
    saveSettings(s)
    if (switching) await reloadResults()
    // The CPU budget also governs scans that are already running, and a higher concurrency limit starts scans that wait.
    runs.settingsChanged()
    return settings
  })
  // THOR is not started for the license while thor-util replaces its files.
  handle('thor:info', (_e, withLicenses: boolean, force?: boolean) => getThorInfo(settings.thorDir, withLicenses && !utilRunning(), !!force))
  // A folder only: opening a file would run it.
  /**
   * Opens a folder or file in the system's file manager, and says so in a small dialog when that fails: an Open button that did nothing
   * when a drive was gone said nothing at all (audit L-68). Answers the message, or undefined when it opened.
   */
  const openOrSay = async (target: string | undefined, missing: string): Promise<string | undefined> => {
    const problem = !target || !fs.existsSync(target) ? missing : (await shell.openPath(target)) || undefined
    if (problem && win && !win.isDestroyed()) void dialog.showMessageBox(win, { type: 'warning', message: 'It could not be opened.', detail: problem, buttons: ['OK'] })
    return problem
  }
  handle('thor:openFolder', async () => {
    if (!settings.thorDir) return
    try {
      if (!fs.statSync(settings.thorDir).isDirectory()) return openOrSay(undefined, `The THOR folder ${settings.thorDir} is not a folder.`)
    } catch {
      return openOrSay(undefined, `The THOR folder is not there: ${settings.thorDir}. Its drive may have been removed.`)
    }
    return openOrSay(settings.thorDir, '')
  })
  handle('dialog:folder', async (_e, title: string) => {
    const r = await dialog.showOpenDialog(win!, { title: checkedText(title, 200, 'a title'), properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : grants.add(r.filePaths[0])
  })
  // A parameter of the kind "Folder or file" (audit L-62: only a folder could be chosen).
  handle('dialog:file', async (_e, title: string) => {
    const r = await dialog.showOpenDialog(win!, { title: checkedText(title, 200, 'a title'), properties: ['openFile'] })
    return r.canceled ? null : grants.add(r.filePaths[0])
  })
  handle('dialog:lic', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Select license', properties: ['openFile'], filters: [{ name: 'THOR license', extensions: ['lic'] }] })
    return r.canceled ? null : grants.add(r.filePaths[0])
  })
  // Only a license file the person chose in the application's dialog is copied (not any file the page names).
  handle('license:import', (_e, file: unknown) => {
    if (typeof file !== 'string' || !grants.has(file)) throw new Error('Choose the license file with Import license.')
    return importLicenseFile(settings.thorDir, file)
  })
  // Licenses issued on a contract in this session: when one of them is found again (a download that failed is tried again), the page
  // says that it is the license issued a moment ago, not one that "already existed" (audit M-20).
  const issuedHere = new Set<string>()
  /** Cancel: a request the person cancelled says so, whatever error the cancelled request ended with (audit L-67). */
  const cancelled = (e: unknown, signal: AbortSignal) => (signal.aborted && !(e instanceof IssuedLicenseKept) ? new SetupError('Cancelled.') : e)
  let lookupRun: AbortController | undefined
  // The API key is used for these calls only. It is not stored or logged.
  handle('setup:lookup', async (_e, key: unknown) => {
    const abort = (lookupRun = new AbortController())
    try {
      const r = await lookup({ base: endpoints().portal, key: checkedKey(key), signal: abort.signal }, os.hostname())
      return r.license && issuedHere.has(r.license.id) ? { ...r, license: { ...r.license, issuedHere: true } } : r
    } catch (e) {
      throw cancelled(e, abort.signal)
    } finally {
      if (lookupRun === abort) lookupRun = undefined
    }
  })
  let setupRun: AbortController | undefined
  /**
   * One download at a time. When THOR in the folder does not start (no folder, no program, or one that fails: a lost execute bit, the
   * wrong system, a quarantined file), THOR is downloaded to the default folder; otherwise only the license is added. The page decides by
   * the same answer (ThorInfo.ok), so it never offers "license and THOR" while only a license is fetched (audit M-21).
   */
  const runSetup = async (work: (w: { thorDir: string; program: boolean; signal: AbortSignal; onProgress: (p: SetupProgress) => void }) => Promise<SetupResult>) => {
    if (setupRun) throw new SetupError('A download is already running.')
    if (utilRunning()) throw new SetupError('thor-util is replacing files in the THOR folder. Try again when it has finished.')
    const abort = (setupRun = new AbortController())
    try {
      const program = !(settings.thorDir && (await getThorInfo(settings.thorDir, false)).ok)
      abort.signal.throwIfAborted()
      const r = await work({ thorDir: program ? defaultThorDir() : settings.thorDir, program, signal: abort.signal, onProgress: (p) => send('setup:progress', p) })
      if (program) saveSettings({ ...settings, thorDir: r.thorDir })
      return r
    } catch (e) {
      throw cancelled(e, abort.signal)
    } finally {
      setupRun = undefined
    }
  }
  handle('setup:install', async (_e, key: unknown, pick: SetupPick, development: boolean) => {
    const apiKey = checkedKey(key)
    try {
      const r = await runSetup((w) =>
        install({
          portal: { base: endpoints().portal, key: apiKey, signal: w.signal },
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
      if (r.license && !r.license.reused) issuedHere.add(r.license.id)
      return r.license && issuedHere.has(r.license.id) ? { ...r, license: { ...r.license, issuedHere: true } } : r
    } catch (e) {
      if (e instanceof IssuedLicenseKept) issuedHere.add(e.licenseId)
      throw e
    }
  })
  // A license file the user already has, and no THOR folder: THOR is downloaded for that license.
  handle('setup:licenseFile', (_e, file: unknown, development: boolean) =>
    runSetup((w) => {
      if (typeof file !== 'string' || !grants.has(file)) throw new SetupError('Choose the license file with the button.')
      if (!w.program) throw new SetupError('A THOR folder is already set up. Import the license into it instead.')
      return installForLicenseFile({ file: String(file), updateBase: endpoints().update, thorDir: w.thorDir, platform: process.platform, arch: process.arch, development: !!development, onProgress: w.onProgress, signal: w.signal })
    })
  )
  handle('util:run', (_e, action: UtilAction, development: boolean) => {
    if (action !== 'update' && action !== 'upgrade') return { ok: false, output: '', error: 'Unknown action.' }
    // The program and the signatures are in use while a scan runs.
    if (runs.activeCount() > 0) return { ok: false, output: '', error: 'A scan is running. Wait until it has finished.' }
    // Scans that were queued while it ran start once it has finished.
    return runThorUtil(settings.thorDir, action, !!development, (line) => send('util:progress', line)).finally(() => runs.settingsChanged())
  })
  handle('util:cancel', () => cancelUtil())
  handle('setup:cancel', () => {
    setupRun?.abort()
    lookupRun?.abort()
  })
  // Settings → Advanced asks while the flags are typed. THOR UI's own objections are the page's to show (it has the same function); this is THOR's.
  handle('flags:check', async (_e, text: unknown): Promise<FlagCheck> => {
    const { args, problems } = checkFlagsText(typeof text === 'string' ? text : '')
    if (problems.length) return { status: 'unchecked', message: problems[0] }
    if (utilRunning()) return { status: 'unchecked', message: 'thor-util is replacing files in the THOR folder. Try again when it has finished.' }
    return checkCustomFlags(settings.thorDir, args)
  })
  // While the form is typed in: the look at an evidence directory of the last few seconds is used again, not a new process for every key (audit
  // L-42). Start always looks again.
  const recentSources = new Map<string, { at: number; check: ReturnType<typeof sourceProbe.check> }>()
  const recentSource = (p: string) => {
    const now = Date.now()
    for (const [k, v] of recentSources) if (now - v.at > 10_000) recentSources.delete(k)
    const known = recentSources.get(p)
    if (known) return known.check
    const check = sourceProbe.check(p)
    recentSources.set(p, { at: now, check })
    return check
  }
  handle('scan:validate', async (_e, d: unknown) => (await prepareScan(scanDraft(d), settings, { checkSource: recentSource })).issues)
  handle('scan:start', async (_e, d: unknown) => {
    if (quitGuard.leaving()) throw new Error('THOR UI is closing: no new scan starts.')
    const { config, issues } = await prepareScan(scanDraft(d), settings)
    if (issues.length) return { issues }
    return { summary: runs.enqueue(config), issues: [] }
  })
  handle('runs:search', (_e, query: unknown) => runs.search(crossScanQuery(query)))
  handle('runs:list', () => runs.list())
  handle('runs:unreadable', () => runs.unreadable())
  // Only a folder from that list can be opened: the page names it, main checks it.
  handle('runs:openUnreadable', (_e, dir: unknown) => (runs.unreadable().some((u) => u.dir === dir) ? shell.openPath(dir as string) : 'This folder is not available.'))
  handle('run:cancel', (_e, id: string) => runs.cancel(id))
  handle('run:findings', (_e, id: unknown, q: unknown) => runs.findings(checkedText(id, 64, 'a scan'), findingQuery(q)))
  handle('run:issues', (_e, id: string) => runs.issues(id))
  handle('run:issueGroups', (_e, id: unknown) => (typeof id === 'string' ? runs.issueGroups(id) : []))
  handle('run:issuePaths', (_e, id: unknown, key: unknown) => (typeof id === 'string' && typeof key === 'string' && key.length <= 10_000 ? runs.issuePaths(id, key) : []))
  handle('run:command', (_e, id: string, form?: unknown) => runs.command(id, form === 'powershell' ? 'powershell' : 'shell'))
  handle('run:finding', (_e, id: string, seq: number) => runs.finding(id, seq))
  // What the reader decides about the findings (hide by text, mark relevant). Saved with the scan; see main/triage.ts.
  handle('run:triage', (_e, id: unknown) => (typeof id === 'string' ? runs.triage(id) : undefined))
  handle('run:filter:add', (_e, id: unknown, text: unknown) => (typeof id === 'string' && typeof text === 'string' ? runs.addFilter(id, text.slice(0, 5000)) : { ok: false, error: 'That is not a text.' }))
  handle('run:filter:remove', (_e, id: unknown, filterId: unknown) => (typeof id === 'string' && typeof filterId === 'string' ? runs.removeFilter(id, filterId.slice(0, 80)) : undefined))
  handle('run:filter:clear', (_e, id: unknown) => (typeof id === 'string' ? runs.clearFilters(id) : undefined))
  handle('run:relevant', (_e, id: unknown, seq: unknown, on: unknown, key: unknown) =>
    typeof id === 'string' && typeof seq === 'number' && typeof on === 'boolean' && (key === undefined || typeof key === 'string') ? runs.setRelevant(id, seq, on, key === undefined ? undefined : key.slice(0, 80)) : undefined
  )
  handle('run:triage:retry', (_e, id: unknown) => (typeof id === 'string' ? runs.retryTriage(id) : undefined))
  handle('run:filter:removeMany', (_e, id: unknown, ids: unknown) => (typeof id === 'string' && Array.isArray(ids) ? runs.removeFilters(id, textList(ids, MAX_FILTERS, 80)) : undefined))
  // Filter sets: the text filters of a scan written to a file, and read into another scan (see shared/filterSet.ts).
  handle('run:filters:export', async (_e, id: unknown, meta: unknown): Promise<FilterExportResult> => {
    try {
      const src = typeof id === 'string' ? runs.filtersOf(id) : undefined
      if (!src) return { error: 'This scan is not available.' }
      if (src.filters.length === 0 && src.rules.length === 0) return { error: 'This scan has no filters and no hidden rule matches to export.' }
      const m = (meta && typeof meta === 'object' ? meta : {}) as Record<string, unknown>
      const name = checkSetName(typeof m.name === 'string' ? m.name.slice(0, 1000) : undefined)
      const description = checkSetDescription(typeof m.description === 'string' ? m.description.slice(0, 5000) : undefined)
      const r = await dialog.showSaveDialog(win!, {
        title: 'Export the filters',
        defaultPath: filterSetFileName(name, src.config.sourceHostname),
        filters: [{ name: 'THOR UI filter set', extensions: ['json'] }]
      })
      if (r.canceled || !r.filePath) return { cancelled: true }
      const dest = path.resolve(r.filePath)
      // Not into the evidence of any scan, and in a results folder only as a filter set: never over a file of a scan.
      const problem = exportDestinationProblem(
        dest,
        runs.list().map((s) => s.config),
        { ownName: /\.thor-filters\.json$/i, inResults: `Inside a scan's results folder, use a file name that ends in ${FILTER_SET_SUFFIX}.`, inEvidence: 'Choose a place outside the evidence directories of your scans.' }
      )
      if (problem) return { error: problem }
      await writeWhole(dest, filterSetJson(src.filters, { appVersion: app.getVersion(), exportedAt: new Date().toISOString(), name, description }, src.rules))
      exported.add(dest) // so that Show in folder can open it
      return { ok: true, path: dest, count: src.filters.length, rules: src.rules.length }
    } catch (e: any) {
      return { error: e?.code ? `The file could not be written (${e.code}).` : (e?.message ?? String(e)) }
    }
  })
  handle('run:filters:import', async (_e, id: unknown): Promise<FilterImportOpen> => {
    if (typeof id !== 'string' || !runs.get(id)) return { error: 'This scan is not available.' }
    const r = await dialog.showOpenDialog(win!, { title: 'Import filters', properties: ['openFile'], filters: [{ name: 'THOR UI filter set', extensions: ['json'] }] })
    if (r.canceled || !r.filePaths[0]) return { cancelled: true }
    const file = r.filePaths[0]
    const name = path.basename(file)
    try {
      const st = fs.statSync(file)
      if (!st.isFile()) return { error: 'This is not a file.', file: name }
      if (st.size > MAX_FILTER_SET_BYTES) return { error: `This file is too large to be a filter set (more than ${MAX_FILTER_SET_BYTES / 1024 / 1024} MB).`, file: name }
      const read = parseFilterSet(fs.readFileSync(file, 'utf8'))
      if (!read.ok) return { error: read.error, file: name }
      const preview = runs.previewFilterImport(id, read.set, name)
      return preview ? { preview } : { error: 'This scan is not available.' }
    } catch (e: any) {
      return { error: `The file could not be read (${e?.code ?? e?.message ?? e}).`, file: name }
    }
  })
  handle('run:filters:apply', (_e, id: unknown, token: unknown) =>
    typeof id === 'string' && typeof token === 'string' ? runs.importFilters(id, token.slice(0, 64)) : { ok: false, error: 'That is not an import.' }
  )
  handle('run:filters:cancel', (_e, token: unknown) => void (typeof token === 'string' && runs.cancelFilterImport(token.slice(0, 64))))
  handle('run:filters:undo', (_e, id: unknown, ids: unknown, keys: unknown) =>
    typeof id === 'string' && Array.isArray(ids) && Array.isArray(keys) ? runs.undoImport(id, textList(ids, MAX_FILTERS, 80), textList(keys, MAX_RULES_OFF, RULE_KEY_MAX)) : undefined
  )
  // The rules that matched the findings of a scan (the Matching rules tab), and deactivating them (see shared/rules.ts).
  handle('run:rules', (_e, id: unknown) => (typeof id === 'string' ? runs.rules(id) : undefined))
  handle('run:rule', (_e, id: unknown, key: unknown) => (typeof id === 'string' && typeof key === 'string' ? runs.ruleDetail(id, key.slice(0, RULE_KEY_MAX)) : undefined))
  handle('run:rules:off', (_e, id: unknown, list: unknown): RuleChangeResult => {
    if (typeof id !== 'string' || !Array.isArray(list)) return { ok: false, error: 'That is not a list of rules.' }
    const rules = list
      .slice(0, MAX_RULES_OFF)
      .filter((x): x is { key: string; createdAt?: unknown } => !!x && typeof x === 'object' && typeof (x as any).key === 'string')
      .map((x) => ({ key: x.key.slice(0, RULE_KEY_MAX), ...(typeof x.createdAt === 'string' ? { createdAt: x.createdAt.slice(0, 64) } : {}) }))
    return runs.deactivateRules(id, rules)
  })
  handle('run:rules:on', (_e, id: unknown, keys: unknown): RuleChangeResult =>
    typeof id === 'string' && Array.isArray(keys) ? runs.activateRules(id, textList(keys, MAX_RULES_OFF, RULE_KEY_MAX)) : { ok: false, error: 'That is not a list of rules.' }
  )
  handle('run:note', (_e, id: string, seq: number) => runs.note(id, seq))
  handle('run:note:set', (_e, id: unknown, seq: unknown, key: unknown, text: unknown, expectedAt: unknown) => {
    if (typeof id !== 'string' || !Number.isInteger(seq) || typeof key !== 'string' || typeof text !== 'string' || (expectedAt !== undefined && typeof expectedAt !== 'string')) throw new Error('Invalid note')
    return runs.setNote(id, seq as number, key, text, expectedAt as string | undefined)
  })
  // Notes that were not saved yet when the window goes: saved before it is gone. Each one on its own; the answer says which failed.
  handleSync('run:notes:flush', (items: unknown) => {
    if (!Array.isArray(items)) return []
    return items.slice(0, 200).map((n: any) => {
      if (!n || typeof n.id !== 'string' || !Number.isInteger(n.seq) || typeof n.key !== 'string' || typeof n.text !== 'string' || (n.at !== undefined && typeof n.at !== 'string')) return { error: 'Invalid note' }
      try {
        runs.setNote(n.id, n.seq, n.key, n.text, n.at)
        return { ok: true }
      } catch (e: any) {
        // Nobody is left to tell on the page: the log keeps it.
        log('warn', `A note on finding ${n.seq} of scan ${n.id} could not be saved when the window closed`, e?.message ?? String(e))
        return { error: e?.message ?? String(e) }
      }
    })
  })
  // Handover files written in this session: only those can be shown in their folder (the page names the file).
  const exported = new Set<string>()
  handle('run:revealHandover', (_e, file: unknown) => {
    if (typeof file === 'string' && exported.has(file) && fs.existsSync(file)) shell.showItemInFolder(file)
  })
  handle('run:handover', async (_e, id: string, format: string, opts: unknown) => {
    if (format !== 'html' && format !== 'json') return { ok: false, error: 'Unknown export format.' }
    try {
      const data = await runs.handover(id, { includeNoted: !!opts && typeof opts === 'object' && (opts as any).includeNoted === true })
      const file = await dialog.showSaveDialog(win!, { title: 'Export analyst handover', defaultPath: `handover-${id}.${format}`, filters: [{ name: format === 'html' ? 'HTML handover' : 'JSON handover', extensions: [format] }] })
      if (file.canceled || !file.filePath) return { ok: false, cancelled: true }
      const dest = path.resolve(file.filePath)
      // Never into the evidence, never over a scan log, manifest, notes or another operational file.
      const problem = exportDestinationProblem(dest, [data.scan.config], { ownName: /^handover[-.].*\.(html|json)$/i, inResults: 'Use a filename beginning with handover- inside the scan results folder.' })
      if (problem) throw new Error(problem)
      await writeWhole(dest, format === 'html' ? handoverHtml(data) : JSON.stringify(data, null, 2) + '\n')
      exported.add(dest)
      return { ok: true, path: dest }
    } catch (e: any) { return { ok: false, error: e.message } }
  })
  handle('run:reasons', (_e, id: unknown, seq: unknown, q: unknown) => runs.reasons(checkedText(id, 64, 'a scan'), int(seq, 0, Number.MAX_SAFE_INTEGER, -1), reasonsQuery(q)))
  handle('run:raw', (_e, id: string, seq: number) => runs.raw(id, seq))
  handle('run:diagnostics', (_e, id: string) => runs.diagnostics(id))
  handle('run:progress', (_e, id: string) => runs.progressDetail(id))
  handle('run:usage', (_e, id: string) => runs.usage(id))
  handle('run:workers', (_e, id: string) => runs.workers(id))
  handle('run:skip', (_e, id: string, taskId: string) => runs.skipElement(String(id), String(taskId).slice(0, 200)))
  handle('app:copy', (_e, text: string) => clipboard.writeText(String(text)))
  handle('app:capabilities', () => capabilities())
  // What support needs to know, for the page to copy: versions, where things are, what THOR UI found, and the end of its log.
  handle('app:diagnostics', async () => {
    const thor = await getThorInfo(settings.thorDir, false).catch((e) => ({ ok: false, error: String(e?.message ?? e) }) as { ok: boolean; version?: string; error?: string })
    const list = runs.list()
    return [
      `THOR UI ${app.getVersion()} · Electron ${process.versions.electron} · ${process.platform} ${process.arch} · ${os.release()}${portable ? ' · portable' : ''}`,
      `Settings: ${settingsFile()}`,
      `THOR folder: ${settings.thorDir || '(none)'} · ${thor.ok ? `THOR ${thor.version ?? ''}` : `not usable: ${thor.error ?? 'unknown'}`}`,
      `Results folder: ${settings.resultsDir}`,
      `Scans: ${list.length} listed, ${runs.activeCount()} running, ${list.filter((r) => r.state === 'Queued').length} queued, ${runs.unreadable().length} could not be listed`,
      `Log: ${logFile() ?? '(none)'}`,
      '',
      '--- the end of the log ---',
      logTail(200)
    ].join('\n')
  })
  // Only the settings file can be shown, and it is named here, not by the page: the renderer cannot ask for another path.
  handle('app:reveal', (_e, what: string) => {
    if (what === 'log') {
      const f = logFile()
      if (f && fs.existsSync(f)) shell.showItemInFolder(f)
      else if (f) return shell.openPath(path.dirname(f))
      return
    }
    if (what !== 'settings') return
    const file = settingsFile()
    if (fs.existsSync(file)) shell.showItemInFolder(file)
    else return shell.openPath(path.dirname(file)) // nothing has been saved yet: the folder it will be in
  })
  handle('app:freeSpace', (_e, dir: string) => freeSpace(String(dir)))
  handle('run:archive', (_e, id: unknown, on: unknown): RunActionResult => (typeof id === 'string' && typeof on === 'boolean' ? runs.archive(id, on) : { ok: false, error: 'That is not a scan.' }))
  handle('run:folderBytes', (_e, id: unknown) => (typeof id === 'string' ? runs.folderBytes(id) : undefined))
  // For good: Archive is the way to keep a scan out of the list. The page asks first and says that it cannot be undone.
  handle('run:delete', (_e, id: unknown): Promise<RunActionResult> | RunActionResult => (typeof id === 'string' ? runs.remove(id) : { ok: false, error: 'That is not a scan.' }))
  // A message when it cannot be opened (the drive was removed, the report deleted): an empty answer is success (audit L-68).
  handle('run:open', async (_e, id: string, what: 'folder' | 'report') => {
    const s = runs.get(id)
    if (!s) return 'This scan is no longer listed.'
    const target = what === 'folder' ? s.config.outputDir : s.reportPath
    return openOrSay(target, what === 'folder' ? `The scan's folder is not there: ${s.config.outputDir}. Its drive may have been removed.` : `The report of this scan is not there${s.reportPath ? `: ${s.reportPath}` : ''}.`)
  })

  // ---- Workflows ----
  const text = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '')
  const target = (t: unknown): ExecTarget => {
    const o = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>
    return { stepId: text(o.stepId), ...(Number.isInteger(o.item) ? { item: o.item as number } : {}) }
  }
  const strings = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter(([, x]) => typeof x === 'string')) as Record<string, string>
  handle('workflows:list', () => {
    const { entries, problems } = definitions.list(engine.list())
    return { entries, problems: [...problems, ...runProblems] }
  })
  handle('workflows:get', (_e, id: unknown) => definitions.get(text(id)))
  handle('workflows:save', (_e, def: unknown) => {
    try {
      const saved = definitions.save(def)
      return { definition: saved, issues: validateDefinition(saved, { shells }) }
    } catch (e: any) {
      return { error: e?.message ?? String(e) }
    }
  })
  handle('workflows:delete', (_e, id: unknown) => definitions.delete(text(id)))
  handle('workflows:markReviewed', (_e, id: unknown) => definitions.markReviewed(text(id)))
  handle('workflows:duplicate', (_e, id: unknown) => definitions.duplicate(text(id)))
  handle('workflows:validate', (_e, def: unknown) => {
    try {
      return validateDefinition(definitions.check(def), { shells })
    } catch (e: any) {
      return [{ message: e?.message ?? String(e), severity: 'error' }]
    }
  })
  handle('workflows:shells', (_e, refresh: unknown) => {
    if (refresh === true) shellCheck = checkAllShells()
    return shellCheck
  })
  handle('workflows:examples', () => EXAMPLES)
  handle('workflows:fromExample', (_e, key: unknown) => (EXAMPLES.some((x) => x.key === key) ? exampleDefinition(key as (typeof EXAMPLES)[number]['key'], process.platform) : undefined))
  handle('workflows:import', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Import a workflow', properties: ['openFile'], filters: [{ name: 'THOR UI workflow', extensions: ['json'] }] })
    if (r.canceled || !r.filePaths[0]) return { cancelled: true }
    try {
      const st = fs.statSync(r.filePaths[0])
      if (st.size > 5 * 1024 * 1024) throw new Error('This file is too large to be a workflow.')
      return { definition: definitions.import(fs.readFileSync(r.filePaths[0], 'utf8'), path.basename(r.filePaths[0])) }
    } catch (e: any) {
      return { error: e?.message ?? String(e) }
    }
  })
  handle('workflows:export', async (_e, id: unknown) => {
    const def = definitions.exported(text(id))
    if (!def) return { error: 'This workflow is not available.' }
    const safe = def.name.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'workflow'
    const r = await dialog.showSaveDialog(win!, { title: 'Export the workflow', defaultPath: `${safe}.thor-workflow.json`, filters: [{ name: 'THOR UI workflow', extensions: ['json'] }] })
    if (r.canceled || !r.filePath) return { cancelled: true }
    try {
      fs.writeFileSync(r.filePath, JSON.stringify(def, null, 2) + '\n')
      return { ok: true, path: r.filePath }
    } catch (e: any) {
      return { error: `The file could not be written (${e?.code ?? e?.message}).` }
    }
  })
  handle('wfrun:start', (_e, id: unknown, params: unknown, secrets: unknown) => {
    const def = definitions.get(text(id))
    if (!def) return { issues: [{ message: 'This workflow is not available. Save it first.', severity: 'error' }] }
    const r = engine.start(def, (params && typeof params === 'object' ? params : {}) as Record<string, ParamValue>, strings(secrets))
    return 'run' in r ? { runId: r.run.id } : r
  })
  handle('wfrun:list', () => engine.list())
  handle('wfrun:get', (_e, id: unknown) => engine.get(text(id)))
  handle('wfrun:pause', (_e, id: unknown) => engine.pause(text(id)))
  handle('wfrun:resume', (_e, id: unknown, secrets: unknown) => engine.resume(text(id), strings(secrets)))
  handle('wfrun:stop', (_e, id: unknown) => engine.stop(text(id)))
  handle('wfrun:retryPlan', (_e, id: unknown, t: unknown) => engine.retryPlan(text(id), target(t)))
  handle('wfrun:retry', (_e, id: unknown, t: unknown, secrets: unknown) => engine.retry(text(id), target(t), strings(secrets)))
  handle('wfrun:skipItem', (_e, id: unknown, index: unknown, secrets: unknown) => engine.skipItem(text(id), Number(index), strings(secrets)))
  handle('wfrun:skipAndContinue', (_e, id: unknown, index: unknown, secrets: unknown) => engine.skipAndContinue(text(id), Number(index), strings(secrets)))
  handle('wfrun:retryFailedItems', (_e, id: unknown, secrets: unknown) => engine.retryFailedItems(text(id), strings(secrets)))
  handle('wfrun:chooseItems', (_e, id: unknown, indexes: unknown, secrets: unknown) =>
    engine.chooseItems(text(id), Array.isArray(indexes) ? indexes.filter((i): i is number => Number.isInteger(i)) : [], strings(secrets))
  )
  handle('wfrun:resolve', (_e, id: unknown, t: unknown, decision: unknown, secrets: unknown) =>
    decision === 'run-again' || decision === 'treated-as-failed' || decision === 'treated-as-done' ? engine.resolve(text(id), target(t), decision, strings(secrets)) : { ok: false, error: 'Unknown decision.' }
  )
  handle('wfrun:runAnyway', (_e, id: unknown, t: unknown, secrets: unknown) => engine.runCleanupAnyway(text(id), target(t), strings(secrets)))
  handle('wfrun:markHandled', (_e, id: unknown, t: unknown, secrets: unknown) => engine.markHandled(text(id), target(t), strings(secrets)))
  handle('wfrun:endCommand', (_e, id: unknown, t: unknown) => engine.endCommand(text(id), target(t)))
  // Only what the run recorded can be opened: an attempt's output file, the run folder, a work folder left in place.
  handle('wfrun:openLog', (_e, id: unknown, rel: unknown) => {
    const file = engine.runLog(text(id), text(rel, 1000))
    return file ? shell.openPath(file) : 'This file is not available.'
  })
  handle('wfrun:openFolder', (_e, id: unknown, item: unknown) => {
    const dir = engine.runFolderOf(text(id), Number.isInteger(item) ? (item as number) : undefined)
    if (dir) return openOrSay(dir, `The folder is not there: ${dir}. Its drive may have been removed.`)
  })
  handle('wfrun:revealPublished', (_e, id: unknown, file: unknown) => {
    if (engine.published(text(id), text(file, 4000))) shell.showItemInFolder(text(file, 4000))
  })

  await createWindow()
  void restoreAll()
  if (smoke) app.exit((await runSmokeTest(win!, smoke, { dataDir: portable?.dataDir })) ? 0 : 1)
})

app.on('before-quit', (e) => {
  if (!quitGuard.allow()) e.preventDefault()
})

app.on('will-quit', () => { workflows?.killAll(); killHelpers(); sourceProbe.close() })
app.on('window-all-closed', () => app.quit())
