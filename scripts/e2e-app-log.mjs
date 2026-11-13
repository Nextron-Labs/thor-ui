// The application's own log and what happens when something breaks, in the real app (no THOR needed): the start and the scans it lists
// are in logs/app.log, an error that nothing in the main process handles is written there and shown once, and a window whose page has
// crashed offers to load it again instead of staying empty. Needs the built app (npm run build).
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, launch, makeSandbox, sleep, standInThorFolder, waitFor } from './e2e-lib.mjs'
import { writeFixtureRun } from './triage-fixture.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const sb = makeSandbox({ seedRealRun: false })
const settingsFile = path.join(sb.user, 'settings.json')
fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), thorDir: standInThorFolder(path.join(sb.base, 'thor')) }))
writeFixtureRun(sb.results, { name: 'WKS-LOG', id: 'ab12ef34' })
const logFile = path.join(sb.user, 'logs', 'app.log')
const logText = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '')

let ok = false
let app, page
try {
  ;({ app, page } = await launch(sb))
  check(/INFO  THOR UI \S+ starts/.test(logText()) && /Listed 1 scan from /.test(logText()), 'the start and the scans it found are in logs/app.log')
  const caps = await page.evaluate(() => window.lab.capabilities())
  check(caps.logFile === logFile, 'Settings knows where the log is')

  console.log('an error that nothing handles')
  await app.evaluate(({ dialog }) => {
    globalThis.__errors = []
    dialog.showErrorBox = (title, text) => globalThis.__errors.push(`${title}: ${text}`)
    setTimeout(() => {
      throw new Error('a test error nobody catches')
    }, 0)
    setTimeout(() => {
      throw new Error('a second one')
    }, 50)
  })
  await waitFor(() => /a second one/.test(logText()), { timeout: 10000, interval: 200, label: 'the errors in the log' })
  check(/ERROR Uncaught exception in the main process\n    Error: a test error nobody catches/.test(logText()), 'it is written to the log with its stack')
  const shown = await app.evaluate(() => globalThis.__errors)
  check(shown.length === 1 && /THOR UI ran into an error/.test(shown[0]) && shown[0].includes(logFile), `it is shown once, with where the log is (${shown.length} shown)`)
  check((await page.evaluate(() => window.lab.runs())).length === 1, 'the application keeps running')

  console.log('the page of the window crashes')
  await app.evaluate(({ dialog }) => {
    globalThis.__asked = []
    dialog.showMessageBox = async (_win, options) => {
      globalThis.__asked.push(options.message)
      return { response: 0, checkboxChecked: false } // Reload
    }
  })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer())
  await waitFor(async () => (await app.evaluate(() => globalThis.__asked.length)) > 0, { timeout: 10000, interval: 200, label: 'the question' })
  check((await app.evaluate(() => globalThis.__asked))[0] === 'The THOR UI window stopped working.', 'the person is asked, and Reload is offered')
  // Playwright's page object stays crashed; the window itself is asked whether its page is back.
  const inWindow = (js) => app.evaluate(({ BrowserWindow }, js) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(js), js)
  await sleep(1500)
  await waitFor(async () => await inWindow("!!document.querySelector('.appbar')").catch(() => false), { timeout: 15000, interval: 300, label: 'the reloaded page' })
  check(true, 'the page is there again after Reload')
  check(/ERROR The window's page stopped: (crashed|killed)/.test(logText()), 'the crash is in the log')

  const diag = await inWindow('window.lab.appDiagnostics()')
  check(/^THOR UI \S+ · Electron/.test(diag) && /Scans: 1 listed/.test(diag) && /--- the end of the log ---/.test(diag) && /Uncaught exception/.test(diag), 'Copy diagnostics has the versions, what was found and the end of the log')
  ok = true
} catch (e) {
  console.error(e.message)
} finally {
  if (app) await app.close().catch(() => undefined)
  fs.rmSync(sb.base, { recursive: true, force: true })
}
console.log(ok ? 'PASSED' : 'FAILED')
process.exit(ok ? 0 : 1)
