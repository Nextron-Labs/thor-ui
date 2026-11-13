// The New scan form keeps what was entered: when the page is left and opened again, after the application was closed and started
// again, and until "Clear form". Needs the built app (npm run build); no real THOR and no scan is started.
import fs from 'node:fs'
import path from 'node:path'
import { HOME, assertClean, go, launch, makeSandbox, sleep, standInThorFolder } from './e2e-lib.mjs'

const sb = makeSandbox({ seedRealRun: false })
// A THOR folder with the simulated scanner and a license file, so that no setup dialog covers the form on a machine without THOR.
const settingsFile = path.join(sb.user, 'settings.json')
fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), thorDir: standInThorFolder(path.join(sb.base, 'thor')) }))
const KEY = 'thorlab.newScan'
const dir1 = path.join(HOME, 'Downloads', 'mounted-image')
const dir2 = path.join(HOME, 'Downloads', 'second-image')

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const field = (page, label, opts) => page.getByLabel(label, opts)
const note = (page) => page.getByText('Filled in with your last entries')
const clearButton = (page) => page.getByRole('button', { name: 'Clear form' })
const advanced = (page) => page.getByRole('button', { name: 'Advanced' })
const audit = (page) => page.getByLabel('Write an audit trail')

/** Everything the form shows, so two visits can be compared. */
async function read(page) {
  const open = (await advanced(page).getAttribute('aria-expanded')) === 'true'
  return {
    host: await field(page, 'Source host name or evidence label').inputValue(),
    roots: await page.locator('input[placeholder="/Volumes/image1"]').evaluateAll((els) => els.map((e) => e.value)),
    mappings: await page.getByRole('combobox', { name: 'Local evidence directory' }).evaluateAll((els) => els.map((e) => e.value)),
    originals: await field(page, 'Original location', { exact: true }).evaluateAll((els) => els.map((e) => e.value)),
    advancedOpen: open,
    ...(open
      ? {
          targetOs: await field(page, 'Source operating system').inputValue(),
          threads: await field(page, 'Threads for this scan').inputValue(),
          sizeLimit: await field(page, 'File size limit').inputValue(),
          excludes: await field(page, 'Exclude paths').inputValue(),
          audit: await audit(page).isChecked()
        }
      : {})
  }
}

const open = async (page) => {
  await go(page, '#/new')
  await field(page, 'Source host name or evidence label').waitFor()
}

let { app, page } = await launch(sb)
try {
  console.log('first visit')
  await open(page)
  let v = await read(page)
  check(v.host === '' && v.roots.length === 1 && v.roots[0] === '' && v.mappings.length === 0 && !v.advancedOpen, 'the form starts empty')
  check((await clearButton(page).count()) === 0, 'there is nothing to clear yet, so no Clear form button')
  check((await note(page).count()) === 0, 'and no note about earlier entries')
  check((await page.evaluate((k) => window.localStorage.getItem(k), KEY)) === null, 'nothing is stored for an untouched form')

  console.log('fill it in')
  await field(page, 'Source host name or evidence label').fill('WKS001')
  await field(page, 'Evidence directory', { exact: true }).fill(dir1)
  await page.getByRole('button', { name: 'Add another directory' }).click()
  await field(page, 'Evidence directory 2', { exact: true }).fill(dir2)
  await page.getByRole('button', { name: 'Add original location' }).click()
  await page.getByRole('combobox', { name: 'Local evidence directory' }).fill(dir1)
  await field(page, 'Original location', { exact: true }).fill('C:\\')
  await advanced(page).click()
  await field(page, 'Source operating system').selectOption('Windows')
  await field(page, 'Threads for this scan').fill('3')
  await field(page, 'File size limit').fill('500MB')
  await field(page, 'Exclude paths').fill('\\\\Temp\\\\\n\\.log$')
  await audit(page).setChecked(!(await audit(page).isChecked()))
  const before = await read(page)
  check((await clearButton(page).count()) === 1, 'Clear form appears once something is entered')
  check((await note(page).count()) === 0, 'the note about earlier entries is not shown for what was typed just now')

  console.log('leave the page and come back')
  await go(page, '#/scans')
  await open(page)
  const again = await read(page)
  check(JSON.stringify(again) === JSON.stringify(before), `every field is as it was left (${again.host}, ${again.roots.length} directories, ${again.mappings.length} mapping, advanced ${again.advancedOpen})`)
  check(again.advancedOpen, 'Advanced is open, because it holds values')
  check((await note(page).count()) === 1, 'a note says the form was filled in from the last entries')
  assertClean(page, 'back on the page')

  console.log('close the application at once and start it again')
  await field(page, 'Source host name or evidence label').fill('WKS002')
  await app.close()
  ;({ app, page } = await launch(sb))
  await open(page)
  const restarted = await read(page)
  check(restarted.host === 'WKS002', 'the last edit made just before closing survived')
  check(JSON.stringify({ ...restarted, host: 'WKS001' }) === JSON.stringify(before), 'and so did everything else')

  console.log('the audit trail')
  const stored = JSON.parse(await page.evaluate((k) => window.localStorage.getItem(k), KEY))
  check(typeof stored.audit === 'boolean', 'a choice that differs from the Settings default is kept as a choice')

  console.log('Clear form')
  await clearButton(page).click()
  v = await read(page)
  check(v.host === '' && v.roots.length === 1 && v.roots[0] === '' && v.mappings.length === 0 && !v.advancedOpen, 'the form is empty and Advanced is closed again')
  check((await clearButton(page).count()) === 0 && (await note(page).count()) === 0, 'the button and the note are gone')
  check(await field(page, 'Source host name or evidence label').evaluate((e) => e === document.activeElement), 'the keyboard is on the first field')
  check((await page.evaluate((k) => window.localStorage.getItem(k), KEY)) === null, 'nothing is stored any more')
  await go(page, '#/scans')
  await open(page)
  check((await read(page)).host === '', 'it stays empty on the next visit')
  await app.close()
  ;({ app, page } = await launch(sb))
  await open(page)
  check((await read(page)).host === '' && (await clearButton(page).count()) === 0, 'and after the next start')

  console.log('something unreadable in storage')
  for (const junk of ['not json', '[]', '{"version":9,"host":"x"}', '{"version":1,"roots":"oops","targetOs":"Plan9","mappings":[1,null]}', '{"version":1,"host":7}']) {
    await page.evaluate(([k, j]) => window.localStorage.setItem(k, j), [KEY, junk])
    await go(page, '#/scans')
    await open(page)
    v = await read(page)
    check(v.host === '' && v.roots.length === 1 && v.mappings.length === 0 && !v.advancedOpen, `starts empty from ${junk.slice(0, 40)}`)
    assertClean(page, `stored ${junk.slice(0, 20)}`)
  }

  console.log('a half-usable value keeps what can be read')
  await page.evaluate(([k, j]) => window.localStorage.setItem(k, j), [KEY, '{"version":1,"host":"WKS009","roots":["/a",5],"targetOs":"Plan9","threads":"2x"}'])
  await go(page, '#/scans')
  await open(page)
  v = await read(page)
  check(v.host === 'WKS009' && v.roots.length === 1 && v.roots[0] === '/a' && v.advancedOpen && v.targetOs === 'auto' && v.threads === '2x', 'host and directory, the unknown system as automatic, the half-typed thread count as typed')

  console.log('kept entries and the license of the THOR folder')
  // What the main process answers about THOR is replaced, so the form can be seen in each mode without a real THOR. The start is replaced
  // too: it records what the page sends and starts nothing.
  const labInfo = {
    ok: true,
    version: '11.0.0',
    platform: 'darwin, arm64',
    binary: '/stub/thor',
    licenses: [],
    licenseFiles: ['stub.lic'],
    licenseUsable: true,
    scanMode: 'lab',
    capabilities: { lab: true, hostname: true, pathRemap: true, auditTrail: true, fileScan: true, reasons: {} },
    workstationHostname: 'stub'
  }
  const liteInfo = { ...labInfo, lite: true, scanMode: 'filescan', capabilities: { lab: false, hostname: false, pathRemap: false, auditTrail: false, fileScan: true, reasons: {} } }
  const visit = async (info) => {
    await app.evaluate(({ ipcMain }, info) => {
      for (const ch of ['thor:info', 'scan:start', 'scan:validate']) ipcMain.removeHandler(ch)
      ipcMain.handle('thor:info', () => info)
      ipcMain.handle('scan:validate', () => [])
      ipcMain.handle('scan:start', (_e, draft) => {
        globalThis.__started = draft
        return { issues: [] }
      })
      globalThis.__started = undefined
    }, info)
    await page.reload()
    await page.waitForSelector('.shell')
    await go(page, '#/new')
  }
  const startScan = async () => {
    await page.getByRole('button', { name: 'Start scan' }).click()
    for (let i = 0; i < 50 && !(await app.evaluate(() => globalThis.__started)); i++) await sleep(100)
    return app.evaluate(() => globalThis.__started)
  }
  const keptByLab = { version: 1, host: 'WKS-ALPHA', roots: [dir1], mappings: [{ current: dir1, original: 'C:\\' }], targetOs: 'auto', threads: '2', sizeLimit: '', excludes: '', audit: null }
  await page.evaluate(([k, v]) => window.localStorage.setItem(k, v), [KEY, JSON.stringify(keptByLab)])

  await visit(liteInfo)
  await field(page, 'Name for this scan').waitFor()
  check((await field(page, 'Name for this scan').inputValue()) === 'WKS-ALPHA', 'without lab mode the name and directory of last time are filled in')
  check((await page.getByRole('combobox', { name: 'Local evidence directory' }).count()) === 0, 'the kept mapping is not on the form')
  check((await page.getByRole('button', { name: 'Add original location' }).isDisabled()) && /needs the full THOR/.test(await page.locator('section[aria-labelledby="sec-map"]').innerText()), 'adding one is switched off, and the form says what it needs')
  let sent = await startScan()
  check(sent && sent.mappings.length === 0 && sent.roots[0] === dir1 && sent.sourceHostname === 'WKS-ALPHA' && sent.threads === 2, 'and the scan is started without them, which this license would refuse')
  check(JSON.parse(await page.evaluate((k) => window.localStorage.getItem(k), KEY)).mappings.length === 1, 'they are still kept')

  await visit(labInfo)
  await field(page, 'Source host name or evidence label').waitFor()
  check((await page.getByRole('combobox', { name: 'Local evidence directory' }).inputValue()) === dir1 && (await field(page, 'Original location', { exact: true }).inputValue()) === 'C:\\', 'with a license that allows them the mapping is on the form again')
  sent = await startScan()
  check(sent && sent.mappings.length === 1 && sent.mappings[0].original === 'C:\\', 'and is sent')

  await sleep(300)
  assertClean(page, 'the end')
  console.log('ok')
} finally {
  await app.close().catch(() => {})
}
