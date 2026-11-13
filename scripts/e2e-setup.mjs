// "Get THOR and a license from the Customer Portal", end to end in the built app. The portal and the update server are local
// stand-ins (the app is pointed at them with THORLAB_PORTAL_URL / THORLAB_UPDATE_URL, honoured by unpackaged builds only) and the
// downloaded THOR is a shell script, so nothing leaves this machine and no contract is used.
// Two flows: an API key (license from the portal, then THOR), and a license file the user already has (THOR for that license).
// The stand-in update server only has THOR Lite (for the system it runs on), and only in the development release (as with the real one, THOR 11 is not in
// the tech preview yet): the flows tick "Development release", and one flow leaves it off and must fail without asking development.
// Usage: node scripts/e2e-setup.mjs [screenshot-dir]
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import yazl from 'yazl'
import { launch, makeSandbox, setSize, sleep, waitFor } from './e2e-lib.mjs'

const shots = process.argv[2]
const KEY = 'e2e-api-key'
const LIC = Buffer.from('-----BEGIN stand-in license-----\n')
const MD5 = crypto.createHash('md5').update(LIC).digest('hex')
const future = Math.floor(Date.now() / 1000) + 86400 * 90
// The update server's product name and title for this computer's system (src/main/update.ts), as the app asks for it.
const OS_NAME = process.platform === 'darwin' ? 'macos' : process.arch === 'arm64' ? 'linux-arm' : 'linux'
const PRETTY = process.platform === 'darwin' ? 'THOR Lite for MacOS' : 'THOR Lite for Linux'

const thor = `#!/bin/sh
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
// A THOR that starts and turns the license down, as it does a license issued for another host name.
const rejecting = `#!/bin/sh
for a in "$@"; do if [ "$a" = "--version" ]; then echo "THOR 11.0.0-rc.1"; echo "Build standin (2026-01-01 00:00:00) (darwin, arm64)"; exit 0; fi; done
J=""; while [ $# -gt 0 ]; do case "$1" in --json) J="$2";; esac; shift; done
D=$(cd "$(dirname "$0")" && pwd)
L=$(ls "$D"/*.lic | head -1)
[ -n "$J" ] && printf '%s\\n' '{"type":"THOR message","meta":{"time":"2026-10-12T15:00:00+02:00","level":"Info","module":"Init","scan_id":"","hostname":"license-check"},"message":"License file found","fields":{"file":{"path":"'"$L"'","type":"Forensic Lab","valid":false,"reason":"The license was issued for OTHER-HOST. It cannot be used on this host."}},"log_version":"v3.0.0"}' >> "$J"
[ -n "$J" ] && printf '%s\\n' '{"type":"THOR message","meta":{"time":"2026-10-12T15:00:00+02:00","level":"Error","module":"Init","scan_id":"","hostname":"license-check"},"message":"No valid license file found","fields":{},"log_version":"v3.0.0"}' >> "$J"
exit 1`
const buildZip = (script) =>
  new Promise((resolve) => {
    const z = new yazl.ZipFile()
    for (const n of ['thor-macosx', 'thor-linux-64', 'thor-linux-arm64']) z.addBuffer(Buffer.from(script), `thor/${n}`, { mode: 0o100755 })
    z.addBuffer(Buffer.from('sig'), 'thor/signatures/a.sig')
    const parts = []
    z.outputStream.on('data', (c) => parts.push(c)).on('end', () => resolve(Buffer.concat(parts)))
    z.end()
  })
let zip = await buildZip(thor)

const hits = []
const askedList = []
// Licenses the stand-in portal already holds for this computer. Like the real portal it keeps a hash of the host name, not the name.
let portalLicenses = []
const existingLicense = { id: 'lic-existing', hostname: 'HASH-E2E', license_type_string: 'Forensic Lab', contract_type_string: 'THOR Forensic Lab (365)', created_time: '2026-10-13T11:45:11Z', starts_on: 1, expires_on: future, expires_on_time: '2027-06-30T00:00:00Z', contract_id: 'c1' }
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => handle(req, res, body))
})
function handle(req, res, body) {
  const url = new URL(req.url, 'http://x')
  hits.push(`${req.method} ${url.pathname}${body.includes('check_only=true') ? ' (check only)' : ''}`)
  const json = (o) => (res.writeHead(200, { 'content-type': 'application/json' }), res.end(JSON.stringify(o)))
  if (url.pathname.startsWith('/portal/')) {
    if (req.headers.authorization !== KEY) return res.writeHead(401).end('bad key')
    const p = url.pathname.slice(7)
    if (p === '/license/search') return json({ data: portalLicenses })
    if (p === '/contract/search') return json({ data: [{ id: 'c1', contract_number: 4711, contract_type_string: 'Forensic Lab', description: 'Lab team', license_count: 10, issued_count: 3, begins_on: 1, expires_on: future, expires_on_time: '2027-06-30' }] })
    if (p.startsWith('/contract/issue/')) return json(body.includes('check_only=true') ? { result: 'check only', issued: 0, licenses: null, hostnameHashes: ['HASH-E2E'] } : { licenses: ['lic-new'], success: true })
    if (p.startsWith('/license/download/')) return (res.writeHead(200, { 'content-disposition': 'attachment; filename="thor-lab-e2e.lic"' }), res.end(LIC))
  }
  if (url.pathname === '/api/v2/products/download') {
    if (url.searchParams.get('lic') !== MD5) return res.writeHead(401).end('{"message":"Invalid license"}')
    // This license is only valid for THOR Lite, and THOR 11 is only in the development release.
    const asked = `${url.searchParams.get('product')}|${url.searchParams.get('channel')}`
    askedList.push(asked)
    if (asked !== `thor-lite-${OS_NAME}|development`) return res.writeHead(401).end('{"message":"License not valid for this product"}')
    // Slow enough for the progress bar to be seen.
    res.writeHead(200, { 'x-version': '11.0.0-rc.1', 'x-pretty-name': PRETTY, 'content-length': String(zip.length) })
    res.write(zip.subarray(0, 100))
    return setTimeout(() => res.end(zip.subarray(100)), 1200)
  }
  res.writeHead(404).end()
}
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

const checkFolder = (sb) => {
  const dir = path.join(sb.user, 'THOR')
  console.log('folder     :', fs.readdirSync(dir).sort().join(', '))
  console.log('settings   :', JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8')).thorDir === dir)
  console.log('exec bit   :', (fs.statSync(path.join(dir, 'thor-macosx')).mode & 0o111) !== 0)
  console.log('key stored :', fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8').includes(KEY))
  console.log('asked      :', askedList.splice(0).join(' , '))
}

async function flow(name, drive, { ready = true, verify, licenseNote } = {}) {
  askedList.length = 0 // what an earlier flow asked (one that failed before reading it) is not this flow's
  const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '' } })
  const { app, page } = await launch(sb, { env: { THORLAB_PORTAL_URL: `${base}/portal`, THORLAB_UPDATE_URL: base } })
  console.log(`--- ${name}`)
  try {
    await setSize(app, 1100, 900)
    const snap = (n) => shots && page.screenshot({ path: path.join(shots, `setup-${name}-${n}.png`) })
    await page.waitForSelector('.dialog--setup')
    await drive({ app, page, sb, snap })
    if (verify) {
      await verify({ page, snap })
      return true
    }
    if (ready) await waitFor(async () => (await page.locator('.setupstep--done').count()) === 2, { timeout: 30000, label: 'both steps done' })
    else await page.waitForSelector('.setupstep--problem', { timeout: 30000 })
    await sleep(300)
    await snap(ready ? 'ready' : 'crashed')
    const step1 = (await page.locator('.setupstep').first().innerText()).replace(/\s+/g, ' ')
    console.log('step 1     :', step1)
    if (!step1.includes(`Downloaded ${PRETTY} 11.0.0-rc.1 (development release)`)) throw new Error('the download is not shown')
    if (!step1.includes(path.join(sb.user, 'THOR'))) throw new Error('the location is not shown')
    if (!ready && !step1.includes('did not start: SIGSEGV')) throw new Error('the failure is not shown')
    if (licenseNote) {
      const step2 = (await page.locator('.setupstep').nth(1).innerText()).replace(/\s+/g, ' ')
      console.log('step 2     :', step2)
      if (!step2.includes(licenseNote)) throw new Error(`step 2 does not say: ${licenseNote}`)
    }
    checkFolder(sb)
    if (page.errors.length) throw new Error(`renderer errors: ${page.errors.join('; ')}`)
    return true
  } catch (e) {
    console.error('FAILED', e)
    if (shots) await page.screenshot({ path: path.join(shots, `setup-${name}-failed.png`) }).catch(() => {})
    return false
  } finally {
    await app.close()
    fs.rmSync(sb.base, { recursive: true, force: true })
  }
}

const ok = [
  await flow('portal', async ({ page, snap }) => {
    await page.fill('.portalsetup input[type=password]', 'wrong-key')
    await page.click('text=Get license and THOR')
    await page.waitForSelector('.portalsetup .status--err')
    console.log('wrong key  :', await page.textContent('.portalsetup .status--err'))
    await page.fill('.portalsetup input[type=password]', KEY)
    await page.click('text=Get license and THOR')
    await page.waitForSelector('.portalsetup__contracts')
    console.log('location   :', (await page.locator('.downloadopts .meta').first().innerText()).replace(/\s+/g, ' '))
    console.log('contract   :', (await page.textContent('.portalsetup__contracts')).replace(/\s+/g, ' '))
    await page.getByLabel('Development release').first().check()
    console.log('location   :', (await page.locator('.downloadopts .meta').first().innerText()).replace(/\s+/g, ' '))
    await snap('contract')
    await page.click('text=Issue and get license and THOR')
    await page.waitForSelector('.portalsetup .progress')
    await snap('downloading')
  }, { licenseNote: 'A new license was issued for this workstation' }),
  // The portal already has a license for this computer: it is downloaded at once (no contract to choose, nothing to issue).
  await (async () => {
    portalLicenses = [existingLicense]
    const hitsBefore = hits.length
    const ok = await flow(
      'existing',
      async ({ page, snap }) => {
        await page.fill('.portalsetup input[type=password]', KEY)
        await page.getByLabel('Development release').first().check()
        await page.click('text=Get license and THOR')
        await page.waitForSelector('.portalsetup .progress')
        console.log('note       :', (await page.locator('.portalsetup p').first().innerText()).replace(/\s+/g, ' '))
        await snap('downloading')
      },
      { licenseNote: 'already had a license for this workstation' }
    )
    const calls = hits.slice(hitsBefore)
    console.log('portal     :', calls.filter((h) => h.includes('/portal/')).join(' | '))
    if (calls.some((h) => /POST \/portal\/contract\/issue\/c1$/.test(h))) throw new Error('a license was issued although one already existed')
    portalLicenses = []
    return ok
  })(),
  await flow('licensefile', async ({ app, page, sb, snap }) => {
    const lic = path.join(sb.base, 'my-own.lic')
    fs.writeFileSync(lic, LIC)
    // The native file dialog cannot be driven from outside; answer it.
    await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }) }, lic)
    await page.click('text=Choose license file…')
    await page.waitForSelector('text=Download THOR for this license')
    await page.getByLabel('Development release').first().check()
    await snap('chosen')
    await page.click('text=Download THOR for this license')
    await page.waitForSelector('.portalsetup .progress')
    await snap('downloading')
  }),
  // A THOR that crashes at start (as a broken build does): the folder step still says what was downloaded and where it is.
  await (async () => {
    zip = await buildZip(crashing)
    return flow(
      'crash',
      async ({ app, page, sb }) => {
        const lic = path.join(sb.base, 'my-own.lic')
        fs.writeFileSync(lic, LIC)
        await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }) }, lic)
        await page.click('text=Choose license file…')
        await page.getByLabel('Development release').first().check()
        await page.click('text=Download THOR for this license')
      },
      { ready: false }
    )
  })(),
  // The development release is not ticked: only the tech preview is asked, and the message says what to do.
  await flow(
    'unticked',
    async ({ app, page, sb }) => {
      const lic = path.join(sb.base, 'my-own.lic')
      fs.writeFileSync(lic, LIC)
      await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }) }, lic)
      await page.click('text=Choose license file…')
      await page.click('text=Download THOR for this license')
    },
    {
      verify: async ({ page, snap }) => {
        await page.waitForSelector('.portalsetup .status--err', { timeout: 30000 })
        const msg = (await page.locator('.portalsetup .status--err').last().innerText()).replace(/\s+/g, ' ')
        console.log('error      :', msg)
        await snap('error')
        if (!msg.includes('tick “Development release”')) throw new Error('the hint is missing')
        const asked = askedList.splice(0)
        console.log('asked      :', asked.join(' , '))
        if (asked.some((a) => a.endsWith('|development'))) throw new Error('the development release was asked without being chosen')
      }
    }
  ),
  // THOR is downloaded for the chosen license and then turns it down. The part of the dialog that ran the download is gone by then
  // (the THOR folder works); the dialog must still be possible to close, to import another license later.
  await (async () => {
    zip = await buildZip(rejecting)
    return flow(
      'rejected',
      async ({ app, page, sb }) => {
        const lic = path.join(sb.base, 'my-own.lic')
        fs.writeFileSync(lic, LIC)
        await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }) }, lic)
        await page.click('text=Choose license file…')
        await page.getByLabel('Development release').first().check()
        await page.click('text=Download THOR for this license')
      },
      {
        verify: async ({ page, snap }) => {
          await page.locator('.setupstep').nth(1).and(page.locator('.setupstep--problem')).waitFor({ timeout: 30000 })
          const step2 = (await page.locator('.setupstep').nth(1).innerText()).replace(/\s+/g, ' ')
          console.log('step 2     :', step2)
          await snap('rejected')
          if (!step2.includes('THOR did not accept the license')) throw new Error('the rejection is not shown')
          const later = page.getByRole('button', { name: 'Set up later' })
          await later.waitFor()
          if (!(await later.isEnabled())) throw new Error('"Set up later" stays switched off after the download')
          console.log('set up later: enabled')
          // The button that started the download is gone with its part of the dialog; the keyboard must still be in the dialog.
          const focus = await page.evaluate(() => (document.activeElement?.closest('.dialog--setup') ? 'in the dialog' : document.activeElement?.tagName))
          console.log('focus      :', focus)
          if (focus !== 'in the dialog') throw new Error(`the keyboard focus left the dialog (${focus})`)
          await page.keyboard.press('Escape')
          await page.waitForSelector('.dialog--setup', { state: 'detached', timeout: 5000 })
          console.log('escape     : closes the dialog')
        }
      }
    )
  })()
].every(Boolean)
server.close()
process.exit(ok ? 0 : 1)
