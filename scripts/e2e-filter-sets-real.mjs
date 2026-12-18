// Filter sets over REAL scans (THOR 11, lab mode, mounted Windows images): filters set in the scan of one image, exported, and imported
// into the scan of another. The preview's numbers are checked against a plain count of THOR's log lines that contain the texts and against
// what the list shows after the import. Both scans are copied into a sandbox first and never touched. With OUT set, the import preview is
// saved there as 50-triage-import-preview.png (OUT=docs/screenshots for the documentation).
//   REAL_RUN=<results folder of scan A> REAL_RUN_2=<results folder of scan B, another image> [OUT=<folder>] node scripts/e2e-filter-sets-real.mjs
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, go, launch, makeSandbox, setSize, sleep, standInThorFolder, THOR_DIR } from './e2e-lib.mjs'

const [A, B] = [process.env.REAL_RUN, process.env.REAL_RUN_2]
if (!A || !B || !fs.existsSync(path.join(A, 'thor.jsonl')) || !fs.existsSync(path.join(B, 'thor.jsonl'))) {
  console.error('Set REAL_RUN and REAL_RUN_2 to the results folders of two finished scans of different images.')
  process.exit(2)
}
const FILTERS = ['WinSxS Executable File Creation By Non-System Process', 'WinSCP - Potential Exfiltration Tool IOC', 'Suspicious Double Extension Files', 'Desktop.INI Created by Uncommon Process']
const LEVELS = ['Alert', 'Warning', 'Notice']

let checks = 0
const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  checks++
  console.log(`  ok  ${what}`)
}
const sb = makeSandbox({ seedRealRun: false })
// No scan runs here. The real THOR folder, when there is one, only gives the status bar its version; otherwise a stand-in.
const thorDir = fs.existsSync(path.join(THOR_DIR, 'thor-macosx')) ? THOR_DIR : standInThorFolder(path.join(sb.base, 'thor'))
fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ thorDir, resultsDir: sb.results, maxConcurrent: 1, threadBudget: 4 }))
/** A copy of a scan's folder (its log and manifest), with the paths in the manifest pointing at the copy. */
function copyRun(src) {
  const dest = path.join(sb.results, path.basename(src))
  fs.mkdirSync(dest)
  fs.copyFileSync(path.join(src, 'thor.jsonl'), path.join(dest, 'thor.jsonl'))
  const m = JSON.parse(fs.readFileSync(path.join(src, 'run.json'), 'utf8'))
  m.config.outputDir = dest
  m.jsonPath = path.join(dest, 'thor.jsonl')
  delete m.reportPath
  fs.writeFileSync(path.join(dest, 'run.json'), JSON.stringify(m, null, 2))
  return { id: m.config.id, host: m.config.sourceHostname, dir: dest }
}
const a = copyRun(A)
const b = copyRun(B)
const setFile = path.join(sb.base, 'windows-client-noise.thor-filters.json')

/** A count that does not use the application: the findings of a log whose line contains one of the texts (case ignored), by level. */
function grepCount(log, texts) {
  const lower = texts.map((t) => t.toLowerCase())
  const per = Object.fromEntries(texts.map((t) => [t, { Alert: 0, Warning: 0, Notice: 0 }]))
  const any = { Alert: 0, Warning: 0, Notice: 0 }
  for (const line of fs.readFileSync(log, 'utf8').split('\n')) {
    if (!line.includes('"THOR assessment"')) continue
    const o = JSON.parse(line)
    const level = o.meta?.level
    if (!LEVELS.includes(level)) continue
    const l = line.toLowerCase()
    let hit = false
    lower.forEach((t, i) => {
      if (l.includes(t)) {
        per[texts[i]][level]++
        hit = true
      }
    })
    if (hit) any[level]++
  }
  return { per, any }
}
const shown = (page, id) => page.evaluate(async ([id, levels]) => Object.fromEntries(await Promise.all(levels.map(async (l) => [l, (await window.lab.findings(id, { offset: 0, limit: 1, severity: l })).filtered]))), [id, LEVELS])
const answer = (app, f) =>
  app.evaluate(({ dialog }, f) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: f })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] })
  }, f)
const dialog = (page) => page.locator('.dialog')

const { app, page } = await launch(sb)
try {
  await setSize(app, 1440, 900)
  console.log(`scan A (${a.host}): the filters`)
  await go(page, `#/scans/${a.id}`)
  await page.waitForSelector('.frow', { timeout: 60000 })
  await page.locator('.xbtn').click()
  for (const f of FILTERS) {
    await page.locator('.xadd input').fill(f)
    await page.locator('.xadd').getByRole('button', { name: 'Hide' }).click()
    await sleep(600)
  }
  const stateA = await page.evaluate((id) => window.lab.triage(id), a.id)
  console.log(`  ${stateA.filters.map((f) => `${f.text}: ${f.hides}`).join('\n  ')}`)
  check(stateA.filters.length >= 3, `${stateA.filters.length} filters are set in scan A (a text no finding of a finished scan contains is not kept)`)
  await answer(app, setFile)
  await page.locator('#exclusion-filters').getByRole('button', { name: 'Export…', exact: true }).click()
  await dialog(page).getByLabel('Name').fill('Windows client noise')
  await dialog(page).getByLabel('Description').fill(`Administration tools and component store files, from the scan of ${a.host}`)
  await dialog(page).getByRole('button', { name: 'Choose file and export' }).click()
  await dialog(page).locator('.handover-path').waitFor()
  const exported = JSON.parse(fs.readFileSync(setFile, 'utf8'))
  check(exported.filters.length === stateA.filters.length, `the file holds the ${exported.filters.length} filters (${fs.statSync(setFile).size} bytes)`)
  await dialog(page).getByRole('button', { name: 'Close' }).click()

  console.log(`scan B (${b.host}, another image): the preview`)
  const texts = exported.filters.map((f) => (Array.isArray(f.text) ? f.text.join(' ') : f.text))
  const grep = grepCount(path.join(b.dir, 'thor.jsonl'), texts)
  console.log(`  lines of B's log that contain the texts: ${JSON.stringify(grep.per)}; any of them by level: ${JSON.stringify(grep.any)}`)
  await go(page, `#/scans/${b.id}`)
  await page.waitForSelector('.frow', { timeout: 60000 })
  if ((await page.locator('#exclusion-filters').count()) === 0) await page.locator('.xbtn').click()
  const before = await shown(page, b.id)
  await answer(app, setFile)
  await page.locator('#exclusion-filters').getByRole('button', { name: 'Import…', exact: true }).click()
  await dialog(page).getByRole('heading', { name: 'Import filters' }).waitFor()
  await sleep(300)
  if (process.env.OUT) await page.screenshot({ path: path.join(process.env.OUT, '50-triage-import-preview.png') })
  const preview = await dialog(page).innerText()
  console.log(preview.split('\n').map((l) => `  | ${l}`).join('\n'))
  const sum = (s) => Object.values(s).reduce((x, y) => x + y, 0)
  const words = (s) => LEVELS.filter((l) => s[l] > 0).map((l) => `${s[l].toLocaleString('en-US')} ${l}${s[l] === 1 ? '' : 's'}`).join(', ')
  const total = sum(grep.any)
  const levels = words(grep.any)
  check(preview.includes(`would hide ${total.toLocaleString('en-US')} findings: ${levels}.`), `the preview's count (${total}: ${levels}) is the count of log lines that contain a text`)
  for (const t of texts) {
    const want = sum(grep.per[t]) === 0 ? 'no findings' : words(grep.per[t])
    const row = (await dialog(page).locator('.fset-list li', { hasText: t }).innerText()).replace(/\s+/g, ' ')
    check(row.endsWith(want), `  "${t}": ${want}, as in the log`)
  }
  await dialog(page).getByRole('button', { name: /^Import \d+ filters?$/ }).click()
  await page.locator('.fnotice__bar').waitFor()
  console.log(`  message: ${(await page.locator('.fnotice__bar').innerText()).replace(/\s+/g, ' ')}`)
  const after = await shown(page, b.id)
  const gone = Object.fromEntries(LEVELS.map((l) => [l, before[l] - after[l]]))
  check(LEVELS.every((l) => gone[l] === grep.any[l]), `after the import the list holds exactly that many fewer findings by level (${JSON.stringify(gone)})`)
  const saved = JSON.parse(fs.readFileSync(path.join(b.dir, 'triage.json'), 'utf8'))
  check(saved.filters.length === exported.filters.length, "the filters are saved in the copy of B's triage.json")

  await answer(app, setFile)
  await page.locator('#exclusion-filters').getByRole('button', { name: 'Import…', exact: true }).click()
  await dialog(page).getByRole('heading', { name: 'Nothing to import' }).waitFor()
  check(true, 'the same file again: Nothing to import')
  await dialog(page).getByRole('button', { name: 'Close' }).click()
  check(page.errors.length === 0, 'no errors on the page')
} finally {
  await closeApp(app, page).catch(() => undefined)
}
console.log(`\n${checks} checks passed`)
fs.rmSync(sb.base, { recursive: true, force: true })
