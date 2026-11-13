import { app, Menu, type BrowserWindow, type MenuItem } from 'electron'
import fs from 'node:fs'
import { sourceProbe, sourceAvailable } from './sourceHealth'

/** `--smoke-test=<file>`: the release pipeline starts the packaged app, which reports on itself and exits. */
export const smokeFile = (argv: string[]): string | undefined => argv.find((a) => a.startsWith('--smoke-test='))?.slice('--smoke-test='.length)

export interface SmokeContext {
  dataDir?: string
  portableError?: string
}

const base = () => ({ version: app.getVersion(), platform: process.platform, arch: process.arch, electron: process.versions.electron, packaged: app.isPackaged })

/** Reports a failure that happened before a window existed (for example a read-only portable location). */
export function writeSmokeFailure(file: string, ctx: SmokeContext) {
  fs.writeFileSync(file, JSON.stringify({ ok: false, ...base(), portableError: ctx.portableError }, null, 2))
}

/**
 * Starts no scan: waits for the real UI to render, checks the preload bridge and an IPC round trip, has the packaged utility process
 * probe the data folder (the evidence source check), writes a JSON report and returns whether it passed. Needs no debugger, so it
 * also works on builds with Electron fuses switched on.
 */
export async function runSmokeTest(win: BrowserWindow, file: string, ctx: SmokeContext): Promise<boolean> {
  const errors: string[] = []
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') errors.push(e.message)
  })
  win.webContents.on('render-process-gone', (_e, d) => errors.push(`renderer process gone: ${d.reason}`))

  const probe = `(async () => ({
    shell: !!document.querySelector('.shell'),
    heading: document.querySelector('h1')?.textContent ?? null,
    title: document.title,
    fontsLoaded: [...document.fonts].filter((f) => f.status === 'loaded').length,
    bridge: typeof window.lab?.getSettings === 'function',
    ipc: window.lab ? await window.lab.getSettings().then((s) => !!s.resultsDir, () => false) : false
  }))()`

  const deadline = Date.now() + 25_000
  let info: Record<string, unknown> = {}
  while (Date.now() < deadline) {
    try {
      info = await win.webContents.executeJavaScript(probe)
      if (info.shell) break
    } catch {
      /* page still loading */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  const source = await sourceProbe.check(app.getPath('userData'))
  info.sourceProbe = source.status
  info.sourceProbeDetail = source.detail
  // What a packaged build must not offer (see appMenu.ts and the devHooks in index.ts): where the page came from, where its profile is,
  // the menu's roles, and whether the developer tools can be opened.
  const roles: string[] = []
  const walk = (items: MenuItem[]) => {
    for (const i of items) {
      if (i.role) roles.push(String(i.role).toLowerCase())
      if (i.submenu) walk(i.submenu.items)
    }
  }
  walk(Menu.getApplicationMenu()?.items ?? [])
  win.webContents.openDevTools()
  await new Promise((r) => setTimeout(r, 500))
  const hardening = { pageUrl: win.webContents.getURL().split('?')[0], userData: app.getPath('userData'), menuRoles: roles, devToolsOpened: win.webContents.isDevToolsOpened() }
  const ok = sourceAvailable(source) && !!info.shell && !!info.bridge && !!info.ipc && !ctx.portableError && errors.length === 0
  fs.writeFileSync(file, JSON.stringify({ ok, ...base(), dataDir: ctx.dataDir, portableError: ctx.portableError, ...info, ...hardening, errors }, null, 2))
  return ok
}
