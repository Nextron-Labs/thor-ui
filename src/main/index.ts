import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { PathMapping, RunConfig, Settings, TargetOs } from '../shared/types'
import { inferTargetOs, validateScope } from './pathmap'
import { RunManager, type FindingQuery } from './runner'
import { getThorInfo, importLicenseFile, portalRetrieve } from './thor'

export interface ScanDraft {
  sourceHostname: string
  roots: string[]
  mappings: PathMapping[]
  targetOs: TargetOs
  threads: number
  fileSizeLimit?: string
  excludePaths: string[]
  auditTrail: boolean
}

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json')
const defaults = (): Settings => ({
  thorDir: '',
  resultsDir: path.join(app.getPath('documents'), 'THOR Lab Results'),
  maxConcurrent: 2,
  threadBudget: Math.max(2, os.cpus().length)
})
let settings: Settings
function loadSettings() {
  try {
    settings = { ...defaults(), ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }
  } catch {
    settings = defaults()
  }
}
// Settings never hold secrets; API keys live in memory only (OS credential store is a later step).
function saveSettings(s: Settings) {
  settings = s
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2))
}

const real = (p: string) => {
  try {
    return fs.realpathSync(p)
  } catch {
    return p
  }
}

function prepare(draft: ScanDraft) {
  const roots = draft.roots.map((p) => ({ path: p }))
  const id = crypto.randomBytes(4).toString('hex')
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const safeHost = draft.sourceHostname.replace(/[^\w.-]+/g, '_').slice(0, 40) || 'evidence'
  const outputDir = path.join(settings.resultsDir, `${safeHost}_${stamp}_${id}`)
  const issues = validateScope({
    roots,
    mappings: draft.mappings,
    outputDir,
    sourceHostname: draft.sourceHostname,
    realRoots: roots.map((r) => real(r.path)),
    realOutputDir: path.join(real(settings.resultsDir), path.basename(outputDir))
  })
  for (const r of roots) {
    try {
      fs.accessSync(r.path, fs.constants.R_OK)
      if (!fs.statSync(r.path).isDirectory()) issues.push({ field: 'roots', message: `Not a directory: ${r.path}` })
    } catch {
      issues.push({ field: 'roots', message: `Not readable: ${r.path}` })
    }
  }
  const config: RunConfig = {
    id,
    evidenceLabel: draft.sourceHostname,
    sourceHostname: draft.sourceHostname.trim(),
    roots,
    mappings: draft.mappings,
    targetOs: draft.targetOs === 'auto' ? inferTargetOs(draft.mappings) : draft.targetOs,
    threads: draft.threads,
    fileSizeLimit: draft.fileSizeLimit || undefined,
    excludePaths: draft.excludePaths.filter(Boolean),
    auditTrail: draft.auditTrail,
    outputDir,
    createdAt: new Date().toISOString()
  }
  return { config, issues }
}

let win: BrowserWindow | null = null
let runs: RunManager
let quitting = false

async function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    title: 'THOR Forensic Lab',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  if (process.env.ELECTRON_RENDERER_URL) await win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else await win.loadFile(path.join(__dirname, '../renderer/index.html'))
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
  loadSettings()
  runs = new RunManager(() => settings)
  runs.on('update', (s) => win?.webContents.send('runs:update', s))
  await restoreRuns()

  ipcMain.handle('settings:get', () => settings)
  ipcMain.handle('settings:set', (_e, s: Settings) => {
    saveSettings(s)
    return settings
  })
  ipcMain.handle('thor:info', (_e, withLicenses: boolean) => getThorInfo(settings.thorDir, withLicenses))
  ipcMain.handle('dialog:folder', async (_e, title: string) => {
    const r = await dialog.showOpenDialog(win!, { title, properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('dialog:lic', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Select license', properties: ['openFile'], filters: [{ name: 'THOR license', extensions: ['lic'] }] })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('license:import', (_e, file: string) => importLicenseFile(settings.thorDir, file))
  // The key is used for this call only and is not stored or logged.
  ipcMain.handle('license:portal', (_e, key: string, existingOnly: boolean, contracts?: string) =>
    portalRetrieve(settings.thorDir, key, { existingOnly, contracts })
  )
  ipcMain.handle('scan:validate', (_e, d: ScanDraft) => prepare(d).issues)
  ipcMain.handle('scan:start', (_e, d: ScanDraft) => {
    const { config, issues } = prepare(d)
    if (issues.length) return { issues }
    return { summary: runs.enqueue(config), issues: [] }
  })
  ipcMain.handle('runs:list', () => runs.list())
  ipcMain.handle('run:cancel', (_e, id: string) => runs.cancel(id))
  ipcMain.handle('run:findings', (_e, id: string, q: FindingQuery) => runs.findings(id, q))
  ipcMain.handle('run:issues', (_e, id: string) => runs.issues(id))
  ipcMain.handle('run:command', (_e, id: string) => runs.command(id))
  ipcMain.handle('run:open', async (_e, id: string, what: 'folder' | 'report') => {
    const s = runs.get(id)
    if (!s) return
    if (what === 'folder') return shell.openPath(s.config.outputDir)
    if (s.reportPath && fs.existsSync(s.reportPath)) return shell.openPath(s.reportPath)
  })
  await createWindow()
})

app.on('before-quit', (e) => {
  if (quitting || !runs || runs.activeCount() === 0) return
  e.preventDefault()
  const choice = dialog.showMessageBoxSync({
    type: 'warning',
    message: `${runs.activeCount()} scan(s) are still running.`,
    detail: 'Cancel them and exit, or keep the application open.',
    buttons: ['Keep open', 'Cancel scans and exit'],
    defaultId: 0,
    cancelId: 0
  })
  if (choice === 1) {
    runs.cancelAll()
    const wait = setInterval(() => {
      if (runs.activeCount() === 0) {
        clearInterval(wait)
        quitting = true
        app.quit()
      }
    }, 300)
  }
})

app.on('window-all-closed', () => app.quit())
