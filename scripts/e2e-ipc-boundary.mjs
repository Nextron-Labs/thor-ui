// What the page may ask of the main process, in the real app (no THOR needed): a THOR folder or a license file only when the person chose it
// in the application's dialog, a scan only with arguments of the right kind, paging within bounds. Needs the built app (npm run build).
import fs from 'node:fs'
import path from 'node:path'
import { chooseThorFolder, closeApp, launch, makeSandbox, standInThorFolder } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}
const refusal = (page, fn, arg) =>
  page.evaluate(async ([src, a]) => {
    try {
      await new Function('a', `return (${src})(a)`)(a)
      return ''
    } catch (e) {
      return String(e.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    }
  }, [fn.toString(), arg])

const sb = makeSandbox({ seedRealRun: false })
const thorA = standInThorFolder(path.join(sb.base, 'thor-a'))
const thorB = standInThorFolder(path.join(sb.base, 'thor-b'))
const settingsFile = path.join(sb.user, 'settings.json')
fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), thorDir: thorA }))
const lic = path.join(sb.base, 'other.lic')
fs.writeFileSync(lic, 'another license')

let ok = false
let app, page
try {
  ;({ app, page } = await launch(sb))
  console.log('the THOR folder')
  const named = await refusal(page, async (d) => window.lab.setSettings({ ...(await window.lab.getSettings()), thorDir: d }), thorB)
  check(/only taken when it is chosen in the folder dialog/.test(named), `a folder the page names is refused (${named})`)
  check((await page.evaluate(() => window.lab.getSettings())).thorDir === thorA, 'the THOR folder stays as it was')
  check(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).thorDir === thorA, 'and so does settings.json')
  await chooseThorFolder(app, page, thorB)
  check((await page.evaluate(() => window.lab.getSettings())).thorDir === thorB, 'a folder chosen in the dialog is taken')
  const same = await refusal(page, async () => window.lab.setSettings({ ...(await window.lab.getSettings()), maxConcurrent: 3 }))
  check(same === '', 'other settings are saved as before')

  console.log('license files')
  const imported = await refusal(page, (f) => window.lab.importLicense(f), lic)
  check(/Choose the license file/.test(imported) && !fs.existsSync(path.join(thorB, 'other.lic')), `a license file the page names is not copied (${imported})`)
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] })
  }, lic)
  const picked = await page.evaluate(() => window.lab.pickLicense())
  check((await refusal(page, (f) => window.lab.importLicense(f), picked)) === '' && fs.existsSync(path.join(thorB, 'other.lic')), 'one chosen in the dialog is imported')

  console.log('arguments of the wrong kind')
  const scan = await refusal(page, () => window.lab.start({ sourceHostname: 5, roots: 'x', mappings: [], targetOs: 'auto', excludePaths: [] }))
  check(/That is not a host name or label/.test(scan), `a scan with a number for its host name is refused (${scan})`)
  const runs = await page.evaluate(() => window.lab.runs())
  check(runs.length === 0, 'and nothing was created')
  const q = await refusal(page, () => window.lab.findings('nope', { offset: -5, limit: 1e9 }))
  check(q === '', 'paging out of bounds is clamped, not an error')
  ok = true
} catch (e) {
  console.error(e.message)
} finally {
  if (app) await closeApp(app, page).catch(() => undefined)
  fs.rmSync(sb.base, { recursive: true, force: true })
}
console.log(ok ? 'PASSED' : 'FAILED')
process.exit(ok ? 0 : 1)
