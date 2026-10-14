// Small helpers for the demo recorder. Self-contained on purpose: it must run on any machine that has THOR and the built app.
import { _electron as electron } from 'playwright-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const here = path.dirname(fileURLToPath(import.meta.url))
export const root = path.resolve(here, '..', '..')
export const HOME = os.homedir()
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function waitFor(pred, { timeout = 120000, interval = 500, label = 'condition' } = {}) {
  const t = Date.now()
  for (;;) {
    const v = await pred()
    if (v) return v
    if (Date.now() - t > timeout) throw new Error(`timeout waiting for ${label}`)
    await sleep(interval)
  }
}

/** Command line: --name value, --flag; every option can also come from the environment as DEMO_NAME. */
export function parseArgs(argv, spec) {
  const out = {}
  for (const [name, def] of Object.entries(spec)) {
    const env = process.env['DEMO_' + name.toUpperCase().replace(/-/g, '_')]
    out[name] = env !== undefined ? (typeof def === 'boolean' ? env !== '0' : env) : def
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) continue
    const name = a.slice(2)
    if (!(name in spec)) throw new Error(`unknown option ${a}`)
    out[name] = typeof spec[name] === 'boolean' ? true : argv[++i]
  }
  return out
}

/** Starts the built app with its own settings and results folders. The window stays hidden unless asked otherwise. The logo at the start is off: the recording's clicks would hit it. */
export async function launchApp({ userData, hidden = true, env = {} }) {
  const app = await electron.launch({
    args: [root],
    cwd: root,
    env: { ...process.env, THORLAB_USER_DATA: userData, THORLAB_SPLASH: '0', ...(hidden ? { THORLAB_E2E_HIDDEN: '1' } : {}), ...env }
  })
  const page = await app.firstWindow()
  page.errors = []
  page.on('pageerror', (e) => {
    console.log('[renderer error]', e.message)
    page.errors.push(e.message)
  })
  await page.waitForSelector('.shell', { timeout: 30000 })
  return { app, page }
}

/** Cancels scans that are still active and waits for them to end, then quits. The app asks before quitting with scans running. */
export async function closeApp(app, page) {
  try {
    await page.evaluate(async () => {
      const active = (await window.lab.runs()).filter((r) => ['Queued', 'Starting', 'Running', 'Finalizing', 'Cancelling'].includes(r.state))
      await Promise.all(active.map((r) => window.lab.cancel(r.config.id)))
    })
    await waitFor(async () => (await page.evaluate(() => window.lab.runs())).every((r) => !['Starting', 'Running', 'Finalizing', 'Cancelling'].includes(r.state)), { timeout: 60000, interval: 500, label: 'scans to end' })
  } catch {
    /* quitting anyway */
  }
  await app.close().catch(() => {})
}

/**
 * Fresh folders for one recording: app settings, scan results and the frames. They are the folders `user`, `results` and `frames` in the
 * workspace, which is <repo>/demo/workspace unless a tidier place is given (the Settings page shows where the settings are saved).
 */
export function freshWorkspace({ thorDir, budget, keepFrames = false, resultsDir, workspace }) {
  const base = workspace ? path.resolve(workspace) : path.join(root, 'demo', 'workspace')
  fs.mkdirSync(base, { recursive: true })
  const ws = { base, user: path.join(base, 'user'), results: path.join(base, 'results'), frames: path.join(base, 'frames') }
  for (const d of [ws.user, ws.results, ...(keepFrames ? [] : [ws.frames])]) fs.rmSync(d, { recursive: true, force: true })
  fs.mkdirSync(ws.user, { recursive: true })
  fs.mkdirSync(ws.results, { recursive: true })
  fs.writeFileSync(path.join(ws.user, 'settings.json'), JSON.stringify({ thorDir, resultsDir: resultsDir ?? ws.results, maxConcurrent: 2, threadBudget: budget, auditTrail: false }))
  return ws
}
