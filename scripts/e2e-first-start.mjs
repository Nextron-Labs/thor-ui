// First start and setup (audit wave 4.1: M-20, M-21, M-22, M-23, L-04, L-49, L-67), in the built app. The Customer Portal and the
// update server are local stand-ins (THORLAB_PORTAL_URL / THORLAB_UPDATE_URL, honoured by unpackaged builds only) and the downloaded
// THOR is a shell script, so nothing leaves this machine and no contract is used. macOS and Linux (the stand-in THOR is a shell script).
//  - M-22: a key pressed to skip the logo does not dismiss the setup dialog, nor press its button.
//  - M-23: the setup dialog can be opened again from the Scans page, New scan and Settings.
//  - L-04: a malformed API key is never shown back; a lookup that hangs can be cancelled.
//  - M-20: no license is issued while the update server cannot be reached; no Cancel while one is issued; a license issued for a
//    download that then fails is kept and said; the retry uses it and says where it came from.
//  - M-21: a THOR folder whose THOR does not start gets a fresh download, not only a license.
//  - L-49: a license file chosen first is copied into the THOR folder chosen after it.
//  - L-67: Cancel says "Cancelled."; a download that breaks off says so, in words.
// Usage: node scripts/e2e-first-start.mjs (ONLY=<part of a flow's name> runs that flow alone)
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import yazl from 'yazl'
import { assertClean, go, launch, makeSandbox, setSize, sleep, waitFor } from './e2e-lib.mjs'

if (process.platform === 'win32') {
  console.log('skipped: the stand-in THOR is a shell script')
  process.exit(0)
}

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const KEY = 'e2e-api-key'
const SLOW_KEY = 'e2e-slow-key'
const LIC = Buffer.from('-----BEGIN stand-in license-----\n')
const MD5 = crypto.createHash('md5').update(LIC).digest('hex')
const future = Math.floor(Date.now() / 1000) + 86400 * 90
const OS_NAME = process.platform === 'darwin' ? 'macos' : process.arch === 'arm64' ? 'linux-arm' : 'linux'
const BIN = process.platform === 'darwin' ? 'thor-macosx' : process.arch === 'arm64' ? 'thor-linux-arm64' : 'thor-linux-64'

// A THOR that starts and accepts any license file next to it (as e2e-setup's), and one that crashes at start.
const working = `#!/bin/sh
for a in "$@"; do if [ "$a" = "--version" ]; then echo "THOR 11.0.0-rc.1"; echo "Build standin (2026-01-01 00:00:00) (darwin, arm64)"; exit 0; fi; done
J=""; while [ $# -gt 0 ]; do case "$1" in --json) J="$2";; esac; shift; done
D=$(cd "$(dirname "$0")" && pwd)
if ! ls "$D"/*.lic >/dev/null 2>&1; then
  [ -n "$J" ] && printf '%s\\n' '{"type":"THOR message","meta":{"time":"2026-10-12T15:00:00+02:00","level":"Error","module":"Init","scan_id":"","hostname":"license-check"},"message":"No valid license file found","fields":{},"log_version":"v3.0.0"}' >> "$J"
  exit 1
fi
[ -n "$J" ] && printf '%s\\n' '{"type":"THOR message","meta":{"time":"2026-10-12T15:00:00+02:00","level":"Info","module":"Init","scan_id":"x","hostname":"h"},"message":"Scan Information","fields":{},"log_version":"v3.0.0"}' >> "$J"
[ -n "$J" ] && printf '%s\\n' '{"type":"THOR message","meta":{"time":"2026-10-12T15:00:01+02:00","level":"Info","module":"Report","scan_id":"x","hostname":"h"},"message":"Thor Scan finished","fields":{},"log_version":"v3.0.0"}' >> "$J"
exit 0`
const crashing = `#!/bin/sh
echo "SIGSEGV: segmentation violation"
exit 2`
const thorFolder = (dir, script) => {
  fs.mkdirSync(dir, { recursive: true })
  for (const n of ['thor-macosx', 'thor-linux-64', 'thor-linux-arm64']) fs.writeFileSync(path.join(dir, n), script, { mode: 0o755 })
  return dir
}
const zip = await new Promise((resolve) => {
  const z = new yazl.ZipFile()
  for (const n of ['thor-macosx', 'thor-linux-64', 'thor-linux-arm64']) z.addBuffer(Buffer.from(working), `thor/${n}`, { mode: 0o100755 })
  z.addBuffer(Buffer.from('sig'), 'thor/signatures/a.sig')
  const parts = []
  z.outputStream.on('data', (c) => parts.push(c)).on('end', () => resolve(Buffer.concat(parts)))
  z.end()
})

// The stand-ins. Like the real portal, an issued license is listed for this computer from then on.
const state = { licenses: [], issued: 0, issueDelay: 0, download: 'ok', hits: [] }
const existing = (id) => ({ id, hostname: 'HASH-E2E', license_type_string: 'Forensic Lab', contract_type_string: 'THOR Forensic Lab (365)', created_time: '2026-11-14T08:00:00Z', starts_on: 1, expires_on: future, expires_on_time: '2027-06-30T00:00:00Z', contract_id: 'c1' })
const held = []
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const url = new URL(req.url, 'http://x')
    state.hits.push(`${req.method} ${url.pathname}${body.includes('check_only=true') ? ' (check only)' : ''}`)
    const json = (o) => (res.writeHead(200, { 'content-type': 'application/json' }), res.end(JSON.stringify(o)))
    if (url.pathname.startsWith('/portal/')) {
      if (req.headers.authorization === SLOW_KEY) return void held.push(res) // never answers
      if (req.headers.authorization !== KEY) return res.writeHead(401).end('bad key')
      const p = url.pathname.slice(7)
      if (p === '/license/search') return json({ data: state.licenses })
      if (p === '/contract/search') return json({ data: [{ id: 'c1', contract_number: 4711, contract_type_string: 'Forensic Lab', description: 'Lab team', license_count: 10, issued_count: 3, begins_on: 1, expires_on: future, expires_on_time: '2027-06-30' }] })
      if (p.startsWith('/contract/issue/')) {
        if (body.includes('check_only=true')) return json({ result: 'check only', issued: 0, licenses: null, hostnameHashes: ['HASH-E2E'] })
        return void setTimeout(() => {
          state.issued++
          state.licenses = [existing('lic-new')]
          json({ licenses: ['lic-new'], success: true })
        }, state.issueDelay)
      }
      if (p.startsWith('/license/download/')) return res.writeHead(200, { 'content-disposition': 'attachment; filename="thor-lab-e2e.lic"' }).end(LIC)
    }
    if (url.pathname === '/api/v2/products/download') {
      if (url.searchParams.get('lic') !== MD5) return res.writeHead(401).end('{"message":"Invalid license"}')
      // Only THOR Lite, only in the development release (THOR 11 is not in the tech preview yet).
      if (`${url.searchParams.get('product')}|${url.searchParams.get('channel')}` !== `thor-lite-${OS_NAME}|development`) return res.writeHead(401).end('{"message":"License not valid for this product"}')
      res.writeHead(200, { 'x-version': '11.0.0-rc.1', 'x-pretty-name': 'THOR Lite', 'content-length': String(zip.length) })
      res.write(zip.subarray(0, 100))
      if (state.download === 'drop') return void setTimeout(() => res.socket.destroy(), 300)
      return void setTimeout(() => res.end(zip.subarray(100)), state.download === 'slow' ? 4000 : 600)
    }
    res.writeHead(404).end()
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`
// A port nothing listens on: the update server cannot be reached.
const closed = await new Promise((r) => {
  const s = http.createServer().listen(0, '127.0.0.1', () => {
    const port = s.address().port
    s.close(() => r(`http://127.0.0.1:${port}`))
  })
})

const dialog = (page) => page.locator('.dialog--setup')
const errorText = async (page) => ((await page.locator('.portalsetup .status--err').last().textContent({ timeout: 30000 })) ?? '').replace(/\s+/g, ' ')
/** Answers the application's open dialogs from a list, one answer per call, and counts the calls. */
const answerDialogs = (app, answers) =>
  app.evaluate(({ dialog }, list) => {
    globalThis.__dialogCalls = 0
    const queue = [...list]
    dialog.showOpenDialog = async () => {
      globalThis.__dialogCalls++
      const next = queue.shift()
      return next ? { canceled: false, filePaths: [next] } : { canceled: true, filePaths: [] }
    }
  }, answers)
const dialogCalls = (app) => app.evaluate(() => globalThis.__dialogCalls)

let failed = false
async function flow(name, { settings = { thorDir: '' }, env = {}, before }, drive) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return
  console.log(name)
  const sb = makeSandbox({ seedRealRun: false, settings })
  before?.(sb)
  state.hits.length = 0
  const { app, page } = await launch(sb, { env: { THORLAB_PORTAL_URL: `${base}/portal`, THORLAB_UPDATE_URL: base, ...env } })
  try {
    await setSize(app, 1100, 900)
    await drive({ app, page, sb, thorDir: path.join(sb.user, 'THOR') })
    assertClean(page, name)
  } catch (e) {
    failed = true
    console.error(e.message)
    await page.screenshot({ path: path.join(sb.base, 'failure.png') }).catch(() => undefined)
    console.error(`screenshot: ${path.join(sb.base, 'failure.png')}`)
  } finally {
    await app.close().catch(() => undefined)
    if (!failed) fs.rmSync(sb.base, { recursive: true, force: true })
  }
}

await flow('a key pressed to skip the logo (M-22), and setup opened again (M-23)', { env: { THORLAB_SPLASH: '1' } }, async ({ app, page }) => {
  await answerDialogs(app, [])
  await page.waitForSelector('.splash')
  // The application has loaded behind the logo: the setup dialog would be there now.
  await page.waitForSelector('.appbar', { state: 'attached' })
  check((await page.locator('.splash').count()) === 1, 'the logo is still shown while the application has loaded behind it')
  const inert = await page.evaluate(() => !!document.querySelector('.shell')?.inert)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.splash', { state: 'detached', timeout: 10000 })
  await sleep(300)
  check((await dialog(page).count()) === 1, 'after the logo the setup dialog is there: the key that skipped the logo did not dismiss it')
  check((await dialogCalls(app)) === 0, 'and Enter did not press its button (no folder dialog was opened)')
  check(inert, 'while the logo was shown, what is behind it took no keys and no clicks')
  check(await page.evaluate(() => !!document.activeElement?.closest('.dialog--setup')), 'the keyboard is in the dialog')

  await page.getByRole('button', { name: 'Set up later' }).click()
  await dialog(page).waitFor({ state: 'detached' })
  const scans = page.locator('.empty').getByRole('button', { name: 'Set up THOR…' })
  check((await scans.count()) === 1, 'the Scans page offers "Set up THOR…" where it says THOR is not set up')
  await scans.click()
  await dialog(page).waitFor()
  check(true, 'it opens the setup dialog again')
  await page.getByRole('button', { name: 'Set up later' }).click()
  await go(page, '#/new')
  const fromNew = page.locator('.banner').getByRole('button', { name: 'Set up THOR…' })
  await fromNew.waitFor({ timeout: 5000 }).catch(() => undefined)
  check((await fromNew.count()) === 1, 'so does the banner on New scan')
  await fromNew.click()
  await dialog(page).waitFor()
  await page.getByRole('button', { name: 'Set up later' }).click()
  await go(page, '#/settings')
  const fromSettings = page.getByRole('button', { name: 'Set up THOR…' })
  await fromSettings.first().waitFor({ timeout: 5000 }).catch(() => undefined)
  check((await fromSettings.count()) >= 1, 'and Settings')
  await fromSettings.first().click()
  await dialog(page).waitFor({ timeout: 5000 })
  check(true, 'where it opens over the page')
  await page.getByRole('button', { name: 'Set up later' }).click()
})

await flow('the API key (L-04)', {}, async ({ page }) => {
  await dialog(page).waitFor()
  const said = await page.evaluate(() => window.lab.setupLookup('abc\ndef-SECRETPART').then(() => 'accepted', (e) => String(e?.message ?? e)))
  check(!said.includes('SECRETPART') && said !== 'accepted', `a key with a line break is refused without being shown back ("${said.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}")`)
  await page.fill('.portalsetup input[type=password]', 'abc’def-SECRETPART')
  await page.getByRole('button', { name: /^Get license and THOR/ }).click()
  const typed = await errorText(page)
  check(!typed.includes('SECRETPART') && /character/i.test(typed), `so is a key with a character that keys do not have ("${typed}")`)
  await page.fill('.portalsetup input[type=password]', SLOW_KEY)
  await page.getByRole('button', { name: /^Get license and THOR/ }).click()
  const cancel = page.locator('.portalsetup').getByRole('button', { name: 'Cancel' })
  await cancel.waitFor({ timeout: 5000 }).catch(() => undefined)
  check((await cancel.count()) === 1, 'a lookup the portal does not answer can be cancelled')
  await cancel.click()
  const after = await errorText(page)
  check(after === 'Cancelled.', `and says so ("${after}")`)
  check(await page.locator('.portalsetup input[type=password]').isEnabled(), 'the key can be entered again')
})

await flow('no license is issued while the update server cannot be reached (M-20)', { env: { THORLAB_UPDATE_URL: closed } }, async ({ page }) => {
  state.licenses = []
  state.issued = 0
  await dialog(page).waitFor()
  await page.getByLabel('Development release').first().check()
  await page.fill('.portalsetup input[type=password]', KEY)
  await page.getByRole('button', { name: /^Get license and THOR/ }).click()
  await page.waitForSelector('.portalsetup__contracts')
  await page.getByRole('button', { name: 'Issue and get license and THOR' }).click()
  const msg = await errorText(page)
  check(state.issued === 0, 'no license was issued')
  check(/update server/i.test(msg) && /no license was issued/i.test(msg), `the message says why, and that no license was used ("${msg.slice(0, 160)}…")`)
})

await flow('a license issued for a download that then fails (M-20)', {}, async ({ page, thorDir }) => {
  state.licenses = []
  state.issued = 0
  state.issueDelay = 2500
  await dialog(page).waitFor()
  // "Development release" is not ticked: the update server has no THOR 11 for this license in the tech preview.
  await page.fill('.portalsetup input[type=password]', KEY)
  await page.getByRole('button', { name: /^Get license and THOR/ }).click()
  await page.waitForSelector('.portalsetup__contracts')
  await page.getByRole('button', { name: 'Issue and get license and THOR' }).click()
  await page.waitForSelector('text=Issuing a license')
  const portal = page.locator('.setupquick .portalsetup')
  const during = (await portal.innerText()).replace(/\s+/g, ' ')
  check((await portal.getByRole('button', { name: 'Cancel' }).count()) === 0, `no Cancel while the license is issued ("${during.slice(0, 120)}")`)
  const msg = await errorText(page)
  state.issueDelay = 0
  check(state.issued === 1, 'one license was issued')
  check(/new license was issued/i.test(msg), `the message says a license was issued ("${msg.slice(0, 200)}…")`)
  const kept = path.join(thorDir, 'thor-lab-e2e.lic')
  check(fs.existsSync(kept) && fs.readFileSync(kept).equals(LIC), 'the license is kept in the THOR folder')
  check(msg.includes(kept), 'and the message says where')
  // Again, with the development release: the portal lists the license now, so it is downloaded, not issued again.
  await page.getByLabel('Development release').first().check()
  await page.fill('.portalsetup input[type=password]', KEY)
  await page.getByRole('button', { name: /^Get license and THOR/ }).click()
  await waitFor(async () => (await page.locator('.setupstep--done').count()) === 2, { timeout: 30000, interval: 300, label: 'both steps done' })
  check(state.issued === 1, 'trying again issued no second license')
  const step2 = (await page.locator('.setupstep').nth(1).innerText()).replace(/\s+/g, ' ')
  check(/earlier in this session/i.test(step2), `the license step says it is the license issued a moment ago ("${step2.slice(0, 220)}")`)
})

const useThorFolder = (sb, dir) => fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8')), thorDir: dir }))
await flow('a THOR folder whose THOR does not start (M-21)', { before: (sb) => useThorFolder(sb, thorFolder(path.join(sb.base, 'broken-thor'), crashing)) }, async ({ page, sb, thorDir }) => {
  const broken = path.join(sb.base, 'broken-thor')
  state.licenses = [existing('lic-existing')]
  state.issued = 0
  await dialog(page).waitFor()
  check((await page.locator('.setupstep').first().innerText()).includes('did not start'), 'the folder step says THOR does not start')
  await page.getByLabel('Development release').first().check()
  await page.fill('.portalsetup input[type=password]', KEY)
  await page.getByRole('button', { name: /^Get license and THOR/ }).click()
  await waitFor(async () => (await page.locator('.setupstep--done').count()) === 2, { timeout: 30000, interval: 300, label: 'both steps done' })
  const saved = JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8')).thorDir
  check(saved === thorDir, `THOR was downloaded and the new folder is used (${saved})`)
  check(fs.existsSync(path.join(thorDir, BIN)), 'it holds the THOR program')
  check(!fs.readdirSync(broken).some((n) => n.endsWith('.lic')), 'the folder whose THOR does not start was left as it was')
})

await flow('a license file first, then a THOR folder (L-49)', {}, async ({ app, page, sb }) => {
  const lic = path.join(sb.base, 'my-own.lic')
  fs.writeFileSync(lic, LIC)
  const folder = thorFolder(path.join(sb.base, 'my-thor'), working)
  await answerDialogs(app, [lic, folder])
  await dialog(page).waitFor()
  await page.getByRole('button', { name: 'Choose license file…' }).click()
  await page.waitForSelector('text=Download THOR for this license')
  await page.getByRole('button', { name: 'Choose folder…' }).click()
  await waitFor(() => fs.existsSync(path.join(folder, 'my-own.lic')), { timeout: 15000, interval: 200, label: 'the license in the THOR folder' }).catch(() => undefined)
  check(fs.existsSync(path.join(folder, 'my-own.lic')), 'the license is copied into the THOR folder chosen after it')
  await waitFor(async () => (await page.locator('.setupstep--done').count()) === 2, { timeout: 30000, interval: 300, label: 'both steps done' })
  const step2 = (await page.locator('.setupstep').nth(1).innerText()).replace(/\s+/g, ' ')
  check(step2.includes('my-own.lic'), `and the license step says so ("${step2.slice(0, 160)}")`)
})

await flow('Cancel, and a download that breaks off (L-67)', {}, async ({ app, page, sb }) => {
  const lic = path.join(sb.base, 'my-own.lic')
  fs.writeFileSync(lic, LIC)
  await answerDialogs(app, [lic])
  await dialog(page).waitFor()
  await page.getByLabel('Development release').first().check()
  await page.getByRole('button', { name: 'Choose license file…' }).click()
  state.download = 'slow'
  await page.getByRole('button', { name: 'Download THOR for this license' }).click()
  await page.waitForSelector('text=Downloading THOR')
  await page.locator('.portalsetup').getByRole('button', { name: 'Cancel' }).click()
  const cancelled = await errorText(page)
  check(cancelled.startsWith('Cancelled.'), `Cancel says "${cancelled}"`)
  state.download = 'drop'
  await page.getByRole('button', { name: 'Download THOR for this license' }).click()
  await page.locator('.portalsetup .status--err', { hasNotText: 'Cancelled.' }).waitFor({ timeout: 30000 })
  const dropped = await errorText(page)
  state.download = 'ok'
  check(!/^Cancelled/.test(dropped) && !/^TypeError/.test(dropped) && /stopped before it was complete/i.test(dropped), `a download that breaks off says so ("${dropped}")`)
})

for (const r of held) r.destroy()
server.close()
console.log(failed ? 'FAILED' : 'PASSED')
process.exit(failed ? 1 : 0)
