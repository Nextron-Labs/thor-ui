// Shared helpers for driving the real Electron app with Playwright (isolated user data, real THOR).
import { _electron as electron } from 'playwright-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const HOME = os.homedir()
export const THOR_DIR = process.env.THOR_DIR ?? path.join(HOME, 'Downloads', 'thor-osx-11.0.0')
const earlierResults = path.join(HOME, 'Documents', 'THOR Lab Results')
/** The developer's earlier real scans, when there are any and they can be read (a sandbox or CI cannot): fixture-only scripts run without. */
function earlierRealRun() {
  try {
    return path.join(earlierResults, fs.readdirSync(earlierResults).find((d) => d.startsWith('test_')) ?? '')
  } catch {
    return ''
  }
}
// An earlier real scan to copy (REAL_RUN names one); it is only copied, never touched. Without one, scripts run on fixtures.
export const REAL_RUN = process.env.REAL_RUN ?? earlierRealRun()

export function makeSandbox({ seedRealRun = true, settings = {} } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-e2e-'))
  const user = path.join(base, 'user')
  const results = path.join(base, 'results')
  fs.mkdirSync(user, { recursive: true })
  fs.mkdirSync(results, { recursive: true })
  fs.writeFileSync(path.join(user, 'settings.json'), JSON.stringify({ thorDir: THOR_DIR, resultsDir: results, maxConcurrent: 2, threadBudget: 8, ...settings }))
  if (seedRealRun && fs.existsSync(path.join(REAL_RUN, 'run.json'))) {
    // Copy of a real earlier scan; paths inside the manifest are rewritten so the original is never touched.
    const dest = path.join(results, path.basename(REAL_RUN))
    fs.mkdirSync(dest)
    for (const f of ['thor.jsonl', 'thor.log', 'process-output.txt']) if (fs.existsSync(path.join(REAL_RUN, f))) fs.copyFileSync(path.join(REAL_RUN, f), path.join(dest, f))
    const m = JSON.parse(fs.readFileSync(path.join(REAL_RUN, 'run.json'), 'utf8'))
    m.config.outputDir = dest
    m.jsonPath = path.join(dest, 'thor.jsonl')
    delete m.reportPath
    fs.writeFileSync(path.join(dest, 'run.json'), JSON.stringify(m, null, 2))
  }
  return { base, user, results }
}

/** The simulated scanner of the unit tests: a Node script that behaves like THOR, with the live command channel. */
export const FAKE_THOR = path.join(root, 'tests', 'helpers', 'fake-thor.cjs')

/**
 * A THOR folder whose THOR is `script` (the simulated scanner by default), on every platform: shell wrappers under THOR's program names
 * on macOS and Linux, and on Windows, where a script cannot be started as a program, a stand-in file that the app (started by launch()
 * below with THORLAB_STANDIN=1) starts with its own runtime; the format is that of src/main/standin.ts. A license file keeps the
 * first-run setup dialog away.
 */
export function standInThorFolder(dir, script = FAKE_THOR, { env = {} } = {}) {
  fs.mkdirSync(dir, { recursive: true })
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(dir, 'thor64.exe'), `thor-ui-test-stand-in\n${JSON.stringify({ script, env })}\n\n`)
  } else {
    const exports = Object.entries(env).map(([k, v]) => `export ${k}=${JSON.stringify(v)}\n`).join('')
    for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(dir, n), `#!/bin/sh\n${exports}exec node ${JSON.stringify(script)} "$@"\n`, { mode: 0o755 })
  }
  fs.writeFileSync(path.join(dir, 'thor-lab-example.lic'), 'stand-in license file')
  return dir
}

/**
 * Makes `dir` the THOR folder the way a person does: through the application's folder dialog (answered here from the main process), then
 * saved. The main process takes another THOR folder only from its own dialog, not from a path the page names.
 */
export async function chooseThorFolder(app, page, dir) {
  await app.evaluate(({ dialog }, d) => {
    globalThis.__realShowOpenDialog ??= dialog.showOpenDialog
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = globalThis.__realShowOpenDialog
      return { canceled: false, filePaths: [d] }
    }
  }, dir)
  return page.evaluate(async (d) => {
    const chosen = await window.lab.pickFolder('Choose the THOR folder')
    if (chosen !== d) throw new Error(`the dialog answered ${chosen}`)
    return window.lab.setSettings({ ...(await window.lab.getSettings()), thorDir: chosen })
  }, dir)
}

export async function launch(sb, { hidden = true, env = {} } = {}) {
  const app = await electron.launch({
    // Match the packaged smoke test on CI runners that restrict unprivileged user namespaces.
    args: [root, ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [])],
    cwd: root,
    env: { ...process.env, THORLAB_USER_DATA: sb.user, THORLAB_STANDIN: '1', ...(hidden ? { THORLAB_E2E_HIDDEN: '1' } : {}), ...env }
  })
  const page = await app.firstWindow()
  page.errors = []
  page.on('console', (m) => {
    if (m.type() === 'error') {
      console.log('[renderer console error]', m.text().slice(0, 300))
      page.errors.push(m.text())
    }
  })
  page.on('pageerror', (e) => {
    console.log('[renderer page error]', e.message)
    page.errors.push(e.message)
  })
  await page.waitForSelector('.shell', { timeout: 20000 })
  // The window is there before the earlier scans are read (src/main/index.ts restoreAll): wait for them, so a script sees every scan.
  await page.waitForSelector('.shell:not([aria-busy])', { timeout: 120000 })
  return { app, page }
}

/** The size of the page and its visibility, as the page sees them. */
const pageState = (page) => page.evaluate(() => `${window.innerWidth}x${window.innerHeight}, ${document.visibilityState}`)

/**
 * On the Linux CI runner the window is shown on the virtual display (xvfb), where nobody sees it. In a test window that is never shown,
 * the message about a filter never opened there, and a smooth scroll to the New scan banner did not arrive, while both pass in a shown
 * window. Animation frames ran in both (checked on CI), so the cause is something else about a window that was never shown. Elsewhere
 * nothing changes.
 */
export async function showOnVirtualDisplay(app, page) {
  if (process.platform !== 'linux' || !process.env.CI) return
  const before = await pageState(page)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.showInactive()))
  await new Promise((r) => setTimeout(r, 300))
  console.log(`  (window shown on the virtual display; page before: ${before}; now: ${await pageState(page)})`)
}

export const setSize = (app, w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => {
  // A shown window starts maximized: it takes a size of its own only when it is restored first.
  const win = BrowserWindow.getAllWindows()[0]
  if (win.isMaximized()) win.unmaximize()
  win.setContentSize(w, h)
}, [w, h]).then(() => new Promise((r) => setTimeout(r, 400)))
export const go = async (page, hash) => {
  await page.evaluate((h) => (window.location.hash = h), hash)
  await new Promise((r) => setTimeout(r, 500))
}
export const shot = (page, name) => page.screenshot({ path: path.join(root, 'docs', 'screenshots', `${name}.png`) })

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export async function waitFor(pred, { timeout = 120000, interval = 700, label = 'condition' } = {}) {
  const t = Date.now()
  for (;;) {
    const v = await pred()
    if (v) return v
    if (Date.now() - t > timeout) throw new Error(`timeout waiting for ${label}`)
    await sleep(interval)
  }
}
export const listRuns = (page) => page.evaluate(() => window.lab.runs())
export const runById = async (page, id) => (await listRuns(page)).find((r) => r.config.id === id)

/** A stand-in "THOR" that reports a version but fails when asked to scan, to exercise the Failed state through the real runner. */
export function makeFailingThor(sb) {
  const dir = path.join(sb.base, 'failing-thor')
  fs.mkdirSync(dir, { recursive: true })
  const script = `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "THOR 11.0.0-dev.standin"
  echo "Build standin (2026-01-01 00:00:00) (darwin, arm64)"
  exit 0
fi
echo "FATAL: signature database could not be opened" >&2
exit 3
`
  for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(dir, n), script, { mode: 0o755 })
  return dir
}

/** Measured WCAG contrast of every visible text node and of control boundaries, from the actual rendered styles. */
export async function audit(page) {
  return page.evaluate(() => {
    const parse = (c) => {
      const m = /rgba?\(([^)]+)\)/.exec(c)
      if (!m) return null
      const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number)
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]
    }
    const over = (fg, bg) => [fg[0] * fg[3] + bg[0] * (1 - fg[3]), fg[1] * fg[3] + bg[1] * (1 - fg[3]), fg[2] * fg[3] + bg[2] * (1 - fg[3])]
    const lum = ([r, g, b]) => {
      const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const ratio = (a, b) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
      return (hi + 0.05) / (lo + 0.05)
    }
    const bgOf = (el) => {
      const chain = []
      for (let e = el; e; e = e.parentElement) chain.unshift(e)
      let bg = [27, 28, 31] // --bg, the content's grey
      for (const e of chain) {
        const c = parse(getComputedStyle(e).backgroundColor)
        if (c && c[3] > 0) bg = over(c, bg)
      }
      return bg
    }
    const opacityOf = (el) => {
      let o = 1
      for (let e = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity)
      return o
    }
    const visible = (el) => {
      const r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) return false
      for (let e = el; e; e = e.parentElement) {
        const s = getComputedStyle(e)
        if (s.visibility === 'hidden' || s.display === 'none') return false
      }
      return true
    }
    const text = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    const seen = new Set()
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement
      if (!el || !n.textContent.trim() || seen.has(el) || !visible(el) || el.closest('[disabled],[aria-disabled=true]') || el.closest('.sr-only')) continue
      seen.add(el)
      const s = getComputedStyle(el)
      const col = parse(s.color)
      const bg = bgOf(el)
      const o = opacityOf(el)
      const fg = over([col[0], col[1], col[2], col[3] * o], bg)
      const size = parseFloat(s.fontSize)
      const bold = Number(s.fontWeight) >= 700
      const large = size >= 24 || (size >= 18.66 && bold)
      const r = ratio(fg, bg)
      text.push({ t: n.textContent.trim().slice(0, 40), cls: el.className?.toString().slice(0, 40), ratio: Math.round(r * 100) / 100, need: large ? 3 : 4.5, size })
    }
    const controls = []
    for (const el of document.querySelectorAll('.input,.select,.textarea,.btn:not(.btn--primary):not(.btn--ghost):not(.btn--danger),.chip,.check input')) {
      if (el.readOnly) continue // display field, not an interactive control
      if (!visible(el) || el.disabled) continue
      const s = getComputedStyle(el)
      const bc = parse(s.borderTopColor)
      if (!bc || bc[3] === 0 || parseFloat(s.borderTopWidth) === 0) continue
      const parentBg = bgOf(el.parentElement)
      // A button with a fill of its own and a visible text label is identified by its label, as a chip is: its edge need not reach 3:1
      // (WCAG 1.4.11). A field or a check box says where to type or tick only by its edge, and is held to 3:1.
      const fill = parse(s.backgroundColor)
      const labelled = el.classList.contains('btn') && fill !== null && fill[3] > 0 && el.textContent.trim() !== ''
      controls.push({ cls: el.className.toString().slice(0, 30), ratio: Math.round(ratio(over(bc, parentBg), parentBg) * 100) / 100, labelled })
    }
    return { text, controls }
  })
}
export function summarizeAudit(name, a) {
  const failText = a.text.filter((x) => x.ratio < x.need)
  const failCtl = a.controls.filter((x) => x.ratio < 3 && !/chip/.test(x.cls) && !x.labelled) // chips and filled buttons are labelled controls with a visible text label
  const min = Math.min(...a.text.map((x) => x.ratio))
  console.log(`[contrast] ${name}: ${a.text.length} text items, min ${min}; text failures ${failText.length}; control-border failures ${failCtl.length}`)
  for (const f of failText.slice(0, 8)) console.log('   text', JSON.stringify(f))
  for (const f of failCtl.slice(0, 5)) console.log('   control', JSON.stringify(f))
  return { failText, failCtl }
}

/** Fails the run as soon as the renderer has reported an error, so problems are not hidden behind later steps. */
export function assertClean(page, where) {
  if (page.errors.length) throw new Error(`renderer reported ${page.errors.length} error(s) at ${where}: ${page.errors[0]}`)
}

/** Cancels any scan that is still active, waits for it to end, then closes the app. The app asks before quitting with scans running, which would block. */
export async function closeApp(app, page) {
  try {
    // Queued scans are cancelled first and on every round: a running scan that ends lets a queued one start in its place.
    await waitFor(
      async () =>
        (await page.evaluate(async () => {
          const active = (await window.lab.runs()).filter((r) => ['Queued', 'Starting', 'Running', 'Finalizing', 'Cancelling'].includes(r.state))
          for (const r of active.filter((r) => r.state === 'Queued')) await window.lab.cancel(r.config.id)
          await Promise.all(active.filter((r) => r.state === 'Starting' || r.state === 'Running').map((r) => window.lab.cancel(r.config.id)))
          return active.length
        })) === 0,
      { timeout: 40000, interval: 500, label: 'scans to end' }
    )
  } catch {
    /* closing anyway */
  }
  // Unsaved changes on the page (Settings, the workflow editor) make closing ask first: a test that ends with some leaves without saving.
  await app
    .evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
      dialog.showMessageBoxSync = () => 1
    })
    .catch(() => undefined)
  // With a scan still running the app asks before it quits, and nobody answers in a test: the close is bounded, then the app is ended.
  // (The process is taken first: once close() has been called, Playwright no longer hands it out.)
  const proc = app.process()
  const closed = await Promise.race([app.close().then(() => true), sleep(15000).then(() => false)])
  if (!closed) {
    console.log('  (the app did not close within 15 s; it is ended)')
    proc.kill('SIGKILL')
  }
}
