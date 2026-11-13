// settings.json that is damaged, hand-edited or saved with a byte order mark, in the real app (no THOR needed): the window always
// opens, a damaged file is kept beside a new one and the two folders are recovered from it, values that cannot be used are named, the
// page cannot save values that are not valid, and a first load that fails shows a reason and Try again instead of an empty window.
// Needs the built app (npm run build).
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, launch, makeSandbox, sleep, waitFor } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}
const BOM = String.fromCharCode(0xfeff)
const banner = (page) => page.evaluate(() => document.querySelector('.appnotice')?.textContent ?? '')

async function withApp(setup, body) {
  const sb = makeSandbox({ seedRealRun: false })
  const custom = path.join(sb.base, 'case-results')
  fs.mkdirSync(custom)
  const file = path.join(sb.user, 'settings.json')
  setup(file, custom, sb)
  const { app, page } = await launch(sb)
  try {
    await body({ app, page, file, custom, sb })
  } finally {
    await closeApp(app, page).catch(() => undefined)
    fs.rmSync(sb.base, { recursive: true, force: true })
  }
}

let ok = false
try {
  console.log('a settings file cut short by a crash')
  await withApp(
    (file, custom) => {
      const text = JSON.stringify({ thorDir: '/nowhere/thor', resultsDir: custom, maxConcurrent: 3, threadBudget: 2, auditTrail: false }, null, 2)
      fs.writeFileSync(file, text.slice(0, text.indexOf('"maxConcurrent"') + 6))
    },
    async ({ page, file, custom }) => {
      const s = await page.evaluate(() => window.lab.getSettings())
      check(s.resultsDir === custom, `the results folder was recovered (${s.resultsDir})`)
      check(s.thorDir === '/nowhere/thor', 'the THOR folder was recovered')
      const text = await banner(page)
      check(/could not be used: it is cut short or not valid JSON/.test(text) && /kept as settings\.json\.unreadable-\d{14}/.test(text), `the window says what happened: ${text.slice(0, 160)}`)
      const aside = fs.readdirSync(path.dirname(file)).find((n) => n.startsWith('settings.json.unreadable-'))
      check(!!aside && !fs.existsSync(file), `the damaged file was kept as ${aside}`)
      await page.evaluate((s) => window.lab.setSettings({ ...s, maxConcurrent: 4 }), s)
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
      check(saved.maxConcurrent === 4 && saved.resultsDir === custom && saved.version === 1, 'saving writes a whole new file with the recovered folders')
      check(fs.existsSync(path.join(path.dirname(file), aside)), 'the damaged copy is still there')
    }
  )

  console.log('a THOR folder that is a number (hand edit)')
  await withApp(
    (file, custom) => fs.writeFileSync(file, JSON.stringify({ thorDir: 5, resultsDir: custom, maxConcurrent: 'abc' })),
    async ({ page }) => {
      check((await page.$('.appbar')) !== null, 'the window shows the application, not an empty page')
      const text = await banner(page)
      check(/back at their defaults: THOR folder, maximum concurrent scans/.test(text), `the replaced values are named: ${text.slice(0, 160)}`)
      const s = await page.evaluate(() => window.lab.getSettings())
      check(s.thorDir === '' && s.maxConcurrent === 2, 'they have their defaults, so the concurrency limit still holds')
      const err = await page.evaluate(async (s) => {
        try {
          await window.lab.setSettings({ ...s, thorDir: 5 })
          return ''
        } catch (e) {
          return e.message
        }
      }, s)
      check(/not saved: THOR folder is not valid/.test(err), `the page cannot save a value that is not valid (${err.slice(-60)})`)
    }
  )

  console.log('a settings file with a byte order mark (Notepad, Windows PowerShell)')
  await withApp(
    (file, custom) => fs.writeFileSync(file, BOM + JSON.stringify({ thorDir: '', resultsDir: custom, maxConcurrent: 3 }, null, 2)),
    async ({ page, custom }) => {
      const s = await page.evaluate(() => window.lab.getSettings())
      check(s.resultsDir === custom && s.maxConcurrent === 3, 'it is read as written')
      check((await banner(page)) === '', 'and nothing is reported')
    }
  )

  console.log('the first questions to the main process fail')
  await withApp(
    () => undefined,
    async ({ app, page }) => {
      await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('runs:list')
        ipcMain.handle('runs:list', () => {
          throw new Error('simulated failure')
        })
      })
      await page.reload()
      await page.waitForSelector('.banner--error', { timeout: 15000 })
      const text = await page.evaluate(() => document.querySelector('.banner--error')?.textContent ?? '')
      check(/could not load its data/.test(text) && /simulated failure/.test(text), `a reason is shown instead of an empty window: ${text.slice(0, 120)}`)
      await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('runs:list')
        ipcMain.handle('runs:list', () => [])
      })
      await page.click('text=Try again')
      await waitFor(async () => (await page.$('.appbar')) !== null, { timeout: 15000, interval: 300, label: 'the application after Try again' })
      check(true, 'Try again loads the application')
      await sleep(200)
    }
  )
  ok = true
} catch (e) {
  console.error(e.message)
}
console.log(ok ? 'PASSED' : 'FAILED')
process.exit(ok ? 0 : 1)
