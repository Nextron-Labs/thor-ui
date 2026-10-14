// Records the demo video of THOR UI: the real app, a real THOR scan, narrated with on-screen annotations.
//
//   npm run build                       (the recorder drives the built app in out/)
//   node scripts/demo/record.mjs --evidence /Volumes/WIN10-IMAGE --original 'C:\' --host WKS-ALPHA
//
// Nothing appears on screen while it runs: the window is hidden and the frames come straight from Chromium. Settings and results go to
// <repo>/demo/workspace (not your real ones); the video ends up in <repo>/demo/out. See scripts/demo/README.md.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assemble } from './assemble.mjs'
import { Director } from './director.mjs'
import { HOME, closeApp, freshWorkspace, launchApp, parseArgs, root, sleep, waitFor } from './lib.mjs'

const cfg = parseArgs(process.argv.slice(2), {
  evidence: path.join(HOME, 'Downloads', 'demo-set'), // what the first scan examines: a mounted image or an extracted directory; several folders, comma-separated, are added one by one
  'map-root': '', // the mount point of the image, when --evidence names folders inside it (an original location can only be a drive letter or /)
  threads: '', // threads for the first scan, typed into Advanced (empty: the CPU budget decides)
  original: 'C:\\', // where that directory was on the source system ('' for no mapping)
  exclude: '', // regular expressions of paths to leave out, comma-separated; typed into Advanced > Exclude paths
  host: 'WKS-ALPHA', // source host name / evidence label
  evidence2: '/System/Library', // a second scan, started while the first runs (shows the CPU budget); folders comma-separated
  original2: '',
  'map-root2': '', // mount root for the second scan's mapping when it scans a folder inside the image (an original location can only be a drive letter or /)
  host2: 'WKS-BRAVO',
  threads2: '', // threads for the second scan
  'image-note': '', // one line about the evidence for the overview card, for example "A Windows 11 workstation, 100 GiB raw"
  lite: '', // a THOR Lite folder: adds a last chapter that switches to it, to show what changes without a Forensic Lab license
  workspace: '', // where settings, results and frames go (default <repo>/demo/workspace); the Settings page shows this path, so a tidy one reads better

  thor: process.env.THOR_DIR ?? path.join(HOME, 'Downloads', 'thor-osx-11.0.0'),
  budget: '8', // CPU budget in threads
  results: '', // where the app writes results, as the video shows it (default: <repo>/demo/workspace/results)
  'mount-log': '', // text file with the commands that mounted the evidence, shown as a terminal card: "$ cmd" lines are typed, "# note" lines are green, the rest is output
  'mount-title': 'Terminal',
  'min-findings': '8', // how many findings to wait for before the findings are shown (the scene goes on without them after 4 minutes)
  'max-wait': '8', // minutes to wait for the first scan to finish before the video cancels it as partial
  out: path.join(root, 'demo', 'out', 'thor-ui-demo.mp4'),
  from: '1', // start at this scene (earlier ones are set up silently); for working on one scene
  only: '', // comma-separated scene numbers
  pace: '1', // scales how long captions and callouts stay up: 0.7 for a brisk cut, 1.3 for a slow one
  fps: '30',
  size: '1920x1080',
  preview: false, // quick, lower-quality encode
  'no-assemble': false, // only record
  'keep-frames': false,
  visible: false // show the window while recording (the capture does not need it)
})

const listOf = (v) => String(v).split(',').map((x) => x.trim()).filter(Boolean)
const cores = os.availableParallelism()
/** A second scan is only started when there is something to scan; without it the CPU budget scene uses one scan. */
const two = listOf(cfg.evidence2).length > 0 && listOf(cfg.evidence2).every((p) => fs.existsSync(p))
const host2 = two ? cfg.host2 : cfg.host
const budget = Math.max(1, Math.min(Number(cfg.budget), cores))
const log = (...a) => console.log(`[demo ${new Date().toTimeString().slice(0, 8)}]`, ...a)

// ---- small helpers -------------------------------------------------------------------------------------------------------------------

const pace = Math.max(0.3, Number(cfg.pace) || 1)
const H = (ms) => Math.round(ms * pace)
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const plain = (s) => s.replace(/<[^>]+>/g, '')
/** How long a piece of text should stay up so it can be read: about 25 characters a second, plus time to find it. */
const readTime = (text, min = 2600) => H(Math.min(9000, Math.max(min, 1400 + 40 * plain(text).length)))
const getRuns = (page) => page.evaluate(() => window.lab.runs())
const findRun = async (page, host) => (await getRuns(page)).find((r) => r.config.sourceHostname === host)
const totalFindings = (r) => r.counts.Alert + r.counts.Warning + r.counts.Notice
const isScanning = (r) => (r?.progress?.total ?? 0) > 0
const isEnded = (r) => ['Completed', 'Completed with issues', 'Failed', 'Cancelled', 'Interrupted'].includes(r.state)
const isActive = (r) => ['Starting', 'Running', 'Finalizing'].includes(r?.state)
const excludes = () => cfg.exclude.split(',').map((x) => x.trim()).filter(Boolean)
const startViaApi = (page, { host, dirs, original, mapRoot, exclude = [], threads }) =>
  page.evaluate((d) => window.lab.start(d), {
    sourceHostname: host,
    roots: dirs,
    mappings: original ? [{ current: mapRoot || dirs[0], original }] : [],
    targetOs: 'auto',
    threads: threads ? Number(threads) : undefined,
    excludePaths: exclude,
    auditTrail: false
  })
/** The scan to look into live: the first one if it still runs, else the second, else the first. */
const liveHost = async (page) => {
  const runs = await getRuns(page)
  return [cfg.host, host2].find((h) => isActive(runs.find((r) => r.config.sourceHostname === h))) ?? cfg.host
}

/** The scans table / run pages are reached by clicking, like a person would. This is for the "start here" of scenes run on their own. */
async function atHash(page, re, hash) {
  if (!re.test(await page.evaluate(() => location.hash))) {
    await page.evaluate((h) => (location.hash = h), hash)
    await sleep(500)
  }
}
const nav = (page, name) => page.locator('nav[aria-label="Main"]').getByRole('link', { name })
const tab = (page, name) => page.locator('nav[aria-label="Scan sections"]').getByRole('link', { name })

async function openScan(ctx, host, tabName) {
  const { page, d } = ctx
  const onRun = /#\/scans\/[^/]+/.test(await page.evaluate(() => location.hash))
  const here = onRun ? await page.locator('.runhead h1').first().innerText().catch(() => '') : ''
  if (here !== host) {
    if (onRun || !/#\/scans$/.test(await page.evaluate(() => location.hash))) await d.click(nav(page, 'Scans'))
    await page.waitForSelector('table tbody tr')
    await d.click(page.getByRole('link', { name: `Open scan ${host}`, exact: true }))
    await page.waitForSelector('.runhead')
  }
  if (tabName) await d.click(tab(page, new RegExp(`^${tabName}`)))
}

// ---- scenes --------------------------------------------------------------------------------------------------------------------------

async function sceneSetup({ page, d }) {
  await d.chapter(1, 'Set up THOR', 'Bring your THOR folder and license, or let the Customer Portal supply both. Nothing is bundled.')
  // The portal part is shown, not used: an API key never belongs in a video.
  const t0 = 'No THOR or license yet? Give the app a Customer Portal API key and it finds the license issued for this computer and downloads THOR 11. The key is used for that request only and is not saved.'
  await d.point(page.locator('.setupquick'), t0, { n: 1, title: 'Get both from the Customer Portal', side: 'right', align: 'start', hold: readTime(t0) })
  const choose = page.getByRole('button', { name: 'Choose folder…' })
  const t1 = 'Or choose a folder you already have, with the THOR program, its signatures and your license.'
  await d.point(choose, t1, { n: 2, title: 'THOR program folder', side: 'right', align: 'start', hold: readTime(t1) })
  await d.click(choose)
  await page.getByText(/is ready/).first().waitFor({ timeout: 30000 })
  const t3 = 'A Forensic Lab license is bound to a host name, so THOR itself checks it on this workstation.'
  await d.point(page.locator('.setupstep').nth(1), t3, { n: 3, title: 'Forensic Lab license', side: 'right', keep: true, hold: 0 })
  const outcome = await d.timelapse(6, () => waitFor(async () => ((await page.getByText(/accepted the license/).count()) ? 'ok' : (await page.getByText(/did not accept|No license file/).count()) ? 'rejected' : null), { timeout: 120000, label: 'license check' }), { label: 'THOR checks the license' })
  if (outcome !== 'ok') throw new Error(`THOR does not accept a license in ${cfg.thor} on this computer (host name ${os.hostname()}); the demo needs a working Forensic Lab license`)
  await d.wait(readTime(t3, 2800))
  await d.unpoint()
  await d.click(page.getByRole('button', { name: 'Done' }))
}

async function sceneNewScan({ page, d }) {
  await d.chapter(2, 'Describe the evidence', 'Name it, point at the mounted image, map its original paths')
  await d.say('Scan a mounted disk image or an extracted directory. Results appear while the scan runs.', { chip: 'Scans', hold: H(3200) })
  await d.click(page.locator('main').getByRole('link', { name: 'New scan' }))
  await page.waitForSelector('text=Source system')
  await d.wait(500)

  const host = page.getByLabel('Source host name or evidence label')
  await d.point(host, 'The label goes into every result. Your own workstation’s name is never used.', { n: 1, title: 'Name the source system', side: 'right', width: 300, keep: true, hold: 0 })
  await d.type(host, cfg.host, { delay: 85 })
  await d.wait(1800)
  await d.unpoint()

  const roots = listOf(cfg.evidence)
  const section = page.locator('section[aria-labelledby="sec-evidence"]')
  const t2 = roots.length > 1 ? 'Mount the image read-only, then choose what to scan, with the places an analyst checks first at the top. Everything inside is scanned, in this order.' : 'Choose the mounted image, or a directory extracted from it. Everything inside is scanned.'
  await d.point(section, t2, { n: 2, title: roots.length > 1 ? 'Choose what to scan' : 'Point at the mounted image', side: 'right', width: 300, keep: true, hold: 0 })
  await d.type(page.getByLabel('Evidence directory', { exact: true }), roots[0], { delay: 26 })
  for (let i = 1; i < roots.length; i++) {
    await d.click(page.getByRole('button', { name: 'Add another directory' }), { before: 80, after: 160, ms: 420 })
    await d.type(page.getByLabel(`Evidence directory ${i + 1}`, { exact: true }), roots[i], { delay: i < 3 ? 14 : 6, after: 120 })
  }
  await d.wait(H(2200))
  await d.unpoint()

  if (cfg.original) {
    await d.click(page.getByRole('button', { name: 'Add original location' }))
    const mapRoot = cfg['map-root'] || (roots.length === 1 ? roots[0] : '')
    // With several folders the local field starts empty: the mapping names the drive's mount point, which is not itself scanned.
    const local = page.getByLabel('Local evidence directory', { exact: true })
    if (mapRoot && (await local.inputValue()) !== mapRoot) await d.type(local, mapRoot, { delay: 14, clear: true, after: 250 })
    const original = page.getByLabel('Original location', { exact: true })
    const t3 = roots.length > 1 || cfg['map-root'] ? 'The drive’s mount point stands for C:\\, so findings show C:\\Windows\\… instead of the mount path. A mapping never adds a directory to the scan.' : 'Findings then show C:\\Windows\\… instead of the mount path. A mapping never adds a directory to the scan.'
    await d.point(original, t3, { n: 3, title: 'Map it to its original location', side: 'right', width: 270, keep: true, hold: 0 })
    await d.type(original, cfg.original, { delay: 110 })
    await d.wait(H(2600))
    await d.unpoint()
  }

  await d.click(page.getByRole('button', { name: 'Advanced' }))
  await d.scroll('#main', 99999, { ms: 900 })
  const adv = page.locator('#adv-body')
  const t4 = 'Threads for this scan, a file size limit, excluded paths and an audit trail. All optional.'
  await d.point(adv, t4, { n: 4, title: 'Advanced', side: 'left', width: 300, hold: H(excludes().length || cfg.threads ? 2800 : 3600) })
  if (cfg.threads) {
    const th = page.getByLabel('Threads for this scan')
    await d.point(th, 'Leave it empty to use the CPU budget, or keep this scan to a number of threads. THOR cannot change it once the scan runs.', { n: 5, title: 'Threads for this scan', side: 'right', width: 330, keep: true, hold: 0 })
    await d.type(th, String(cfg.threads), { delay: 140 })
    await d.wait(H(2600))
    await d.unpoint()
  }
  if (excludes().length) {
    const ex = page.getByLabel('Exclude paths')
    await d.point(ex, 'Regular expressions for paths to skip. Exclusions reduce coverage, so the app records them with the scan.', { n: 6, title: 'Exclude paths', side: 'left', width: 330, keep: true, hold: 0 })
    await d.type(ex, excludes().join('\n'), { delay: 90 })
    await d.wait(H(2400))
    await d.unpoint()
  }
  await d.scroll('#main', 0, { ms: 700 })
  await d.click(page.getByRole('button', { name: 'Advanced' }), { after: 300 })
  await d.click(page.getByRole('button', { name: 'Start scan' }))
  await page.waitForFunction(() => /#\/scans\/[^/]+/.test(location.hash), null, { timeout: 20000 })
  await page.waitForSelector('.runhead')
}

async function sceneWatch(ctx) {
  const { page, d } = ctx
  await d.chapter(3, 'Watch it run', 'Progress, findings and resources, live')
  await d.say('THOR starts up and counts the files before it begins to scan. On a big image that takes a while.', { chip: 'Starting' })
  await d.timelapse(5, () => waitFor(async () => isScanning(await findRun(page, cfg.host)), { timeout: 20 * 60000, interval: 1000, label: 'THOR to start scanning' }), { label: 'THOR starts up', ramp: [{ after: 10000, speed: 30 }, { after: 60000, speed: 90 }] })
  await d.unsay()
  const t1 = 'Files done of the total, the module THOR is in, and the element it has been on longest.'
  await d.point(page.locator('.runstatus'), t1, { title: 'Live progress', side: 'bottom', width: 360, hold: readTime(t1) })

  const t2 = 'Findings, scan issues, what the threads are doing, the exact configuration and THOR’s diagnostics each have a tab.'
  await d.point(page.locator('nav[aria-label="Scan sections"] a'), t2, { title: 'One page per scan', side: 'right', width: 380, hold: readTime(t2) })

  await d.timelapse(5, () => waitFor(async () => totalFindings(await findRun(page, cfg.host)) >= Number(cfg['min-findings']), { timeout: 240000, label: 'first findings' }).catch((e) => log('warning:', e.message)), { label: 'THOR scans' })
  await d.point('.fbar__count', 'Findings arrive while THOR is still scanning, so triage can start at once.', { title: 'Live findings', side: 'bottom', width: 340, hold: H(3800) })
}

async function sceneScans(ctx) {
  const { page, d } = ctx
  await d.chapter(5, 'Run more than one scan', 'Scans share one CPU budget, which you can change while they run')
  await d.click(nav(page, 'Scans'))
  await page.waitForSelector('table tbody tr')
  await d.wait(600)
  const row = page.locator('tbody tr').first()
  const t0 = 'Evidence and original location, state and progress, findings by level, scan issues, and the threads and memory in use.'
  await d.point(row, t0, { title: 'Every scan at a glance', side: 'bottom', width: 420, hold: readTime(t0) })

  if (two) {
    await d.say('Start a second scan: it runs alongside the first.', { chip: 'More scans' })
    const B = await startViaApi(page, { host: cfg.host2, dirs: listOf(cfg.evidence2), original: cfg.original2, mapRoot: cfg['map-root2'], threads: cfg.threads2 })
    if (!B.summary) throw new Error(`could not start the second scan: ${JSON.stringify(B.issues)}`)
    ctx.B = B.summary.config.id
    await page.waitForSelector('tbody tr:nth-child(2)')
    await d.wait(2600)
    await d.unsay()
    await waitFor(async () => (await findRun(page, cfg.host2))?.state === 'Running', { timeout: 120000, label: 'second scan to run' })
  }
  const nActive = (await getRuns(page)).filter(isActive).length
  const t1 = nActive > 1 ? 'The number of threads all scans may use together. Two scans share it.' : 'The number of threads all scans may use together. Running scans share it.'
  await d.point('.budget', t1, { title: 'CPU budget', side: 'bottom', width: 360, hold: readTime(t1) })

  const t2 = 'THOR cannot change the thread count of a running scan. The budget sets one shared CPU limit, which every running scan obeys at once.'
  await d.say(t2, { chip: 'Why a budget?', pos: 'bottom' })
  await d.wait(readTime(t2, 3500) - 800)
  const fewer = page.getByRole('button', { name: 'One thread fewer' })
  for (let i = budget; i > 4; i--) await d.click(fewer, { before: 120, after: 260, ms: i === budget ? undefined : 200 })
  await page.locator('.budget__status').getByText(/Applied to/).waitFor({ timeout: 15000 }).catch(() => {})
  await d.wait(1600)
  await d.unsay()
  await d.point('.budget__status', 'Applied to the running scans immediately. Raise it again whenever the computer is free.', { side: 'bottom', width: 340, hold: H(3400) })
}

async function sceneTriage(ctx) {
  const { page, d } = ctx
  if (totalFindings(await findRun(page, cfg.host)) === 0) return log('warning: the first scan has no findings yet, the triage scene is left out')
  await d.chapter(6, 'Triage the findings', 'Filter, sort and search, then open one to see why THOR flagged it')
  await openScan(ctx, cfg.host, 'Findings')
  await page.waitForSelector('.frow')
  await d.wait(700)

  const chips = page.getByRole('group', { name: 'Filter by severity' })
  // The highest level this scan has anything at: alerts if there are any, else warnings, else notices.
  const counts = (await findRun(page, cfg.host)).counts
  const level = counts.Alert > 0 ? 'Alert' : counts.Warning > 0 ? 'Warning' : 'Notice'
  const levelName = { Alert: 'Alerts', Warning: 'Warnings', Notice: 'Notices' }[level]
  await d.point(chips, 'Alerts, warnings and notices, with live counts.', { title: 'Filter by level', side: 'bottom', width: 300, hold: H(2800) })
  await d.click(chips.getByRole('button', { name: new RegExp(`^${levelName}`) }), { after: 900 })
  await d.click(page.getByRole('button', { name: 'Sort by Score' }), { after: 1000 })
  await d.say(`${levelName} only, highest score first.`, { chip: 'Findings', hold: H(2400) })

  const top = await page.evaluate(([id, lvl]) => window.lab.findings(id, { severity: lvl, sort: 'score', dir: 'desc', offset: 0, limit: 1 }).then((p) => p.rows[0] ?? null), [(await findRun(page, cfg.host)).config.id, level])
  const term = top?.topRule ?? top?.name ?? ''
  if (term) {
    const search = page.getByLabel('Search findings')
    await d.point(search, 'Search paths, messages, modules and rule names.', { title: 'Search', side: 'bottom', width: 300, keep: true, hold: 0 })
    await d.type(search, term, { delay: 70 })
    await d.wait(1500)
    await d.unpoint()
    await d.click(page.getByRole('button', { name: 'Clear filters' }).first(), { after: 900 })
  }

  await d.click(page.locator('.frow').first(), { after: 900 })
  await page.waitForSelector('.dpanel__title')
  await page.waitForFunction(() => !/Loading/.test(document.querySelector('.dpanel__title')?.textContent ?? 'Loading'))
  await d.point('.dpanel__top', 'Level, score and how many reasons THOR had.', { title: 'Why was this flagged?', side: 'left', width: 300, hold: H(3200) })
  const kv = page.locator('.dpanel__body dl.kv').first()
  await d.point(kv, 'The path as it was on the source system. Where the mapping applies, the app also shows where the file is on this workstation.', { title: 'Object', side: 'left', width: 340, hold: H(4800) })

  await d.click(page.getByRole('tab', { name: /^Reasons/ }), { after: 900 })
  await page.waitForSelector('.reason')
  const t3 = 'Every reason: the rule, its score, tags, and the matched strings with their offsets.'
  await d.point('.dpanel__body', t3, { title: 'Reasons', side: 'left', width: 320, hold: readTime(t3) })
  await d.click(page.getByRole('tab', { name: /^Context/ }), { after: 1400 })
  await d.click(page.getByRole('tab', { name: /^Raw JSON/ }), { after: 1000 })
  await page.waitForSelector('.rawjson')
  await d.point('.dpanel__body', 'The complete original record from THOR’s JSON log, one click to copy.', { title: 'Raw JSON', side: 'left', width: 320, hold: H(3400) })

  await d.say('The list works from the keyboard too: arrows move, Enter opens, Esc closes.', { chip: 'Keyboard' })
  await d.press('Escape', { cap: 'Esc', after: 500 })
  await page.locator('.fgrid__scroll').focus()
  await d.press('ArrowDown', { cap: '↓', ms: 600, after: 150 })
  await d.press('ArrowDown', { cap: '↓', ms: 600, after: 150 })
  await d.press('Enter', { cap: 'Enter', ms: 900, after: 1400 })
  await d.press('Escape', { cap: 'Esc', after: 600 })
  await d.unsay()
}

async function sceneActivity(ctx) {
  const { page, d } = ctx
  await d.chapter(4, 'See what THOR is doing', 'Every thread, memory and CPU over time, and a way out of a stuck element')
  await openScan(ctx, await liveHost(page), 'Activity')
  // The thread table exists only while a scan runs.
  const live = await waitFor(async () => (await page.locator('table.workers tbody tr').count()) > 0, { timeout: 60000, label: 'worker threads' }).catch(() => false)
  await d.wait(1500)
  const t1 = 'What each busy thread is working on right now, longest first, with the element, its size and how long THOR has been on it.'
  // The list of threads is the last section of the tab, below the charts.
  if (live) await page.locator('#workers-h').scrollIntoViewIfNeeded().catch(() => undefined)
  if (live) await d.point(page.locator('table.workers'), t1, { title: 'What the threads are doing', side: 'bottom', width: 420, hold: readTime(t1) })

  // Only a thread on an element has a Skip button: right after the start the threads are on THOR's own work (reading the directory
  // tree, collecting information on files), which cannot be skipped.
  const skip = page.locator('table.workers').getByRole('button', { name: /^Skip / }).first()
  if (live) await skip.waitFor({ timeout: 30000 }).catch(() => undefined)
  if (live && (await skip.isEnabled().catch(() => false))) {
    // The table redraws while THOR works; if the row is gone before the click lands, this part is left out rather than failing the video.
    try {
      await d.click(skip, { after: 700 })
      await page.getByRole('alertdialog').waitFor({ timeout: 5000 })
      const t2 = 'THOR has no time limit for one element. If a thread is stuck, skipping it lets the rest of the scan finish. The app records the skip under Scan issues.'
      await d.point('[role=alertdialog]', t2, { title: 'Skip a stuck element', side: 'right', width: 340, hold: readTime(t2, 3500) })
      await d.click(page.getByRole('button', { name: 'Keep waiting' }), { after: 600 })
    } catch (e) {
      log('warning: the skip dialog could not be shown:', e.message.split('\n')[0])
      await page.keyboard.press('Escape').catch(() => {})
    }
  }

  await d.reveal(page.getByRole('heading', { name: 'Threads and CPU' }), { top: 6 })
  const t3 = 'Live numbers for this scan: CPU in use, the limit it must stay under, how long THOR had to wait for CPU, and its memory.'
  await d.point(page.locator('.tabcols dl.kv').first(), t3, { title: 'Threads and CPU', side: 'right', width: 330, hold: readTime(t3) })
  await d.reveal(page.getByRole('heading', { name: 'Memory and CPU over time' }), { top: 6 })
  const charts = page.locator('.chartcard')
  if (await charts.count()) {
    await d.point(charts.nth(1), 'CPU in use against the CPU limit that the budget sets, and the memory THOR and its helpers hold.', { title: 'Memory and CPU', side: 'left', width: 320, hold: H(4200) })
    const box = await charts.nth(0).boundingBox()
    if (box) {
      await d.glide(box.x + box.width * 0.6, box.y + box.height * 0.55)
      await d.wait(2200)
    }
  }
  await d.scroll('.tabscroll', 0, { ms: 700 })
}

async function sceneExamined(ctx) {
  const { page, d } = ctx
  await d.chapter(7, 'Know what was examined', 'Scan issues, the exact configuration and THOR’s own diagnostics')
  await openScan(ctx, cfg.host, 'Scan issues')
  await page.locator('.runbody:not([hidden])').first().waitFor()
  await d.wait(500)
  const t1 = 'Problems and limits that affected how thoroughly THOR could look. They are kept apart from findings, so a scan without findings is never mistaken for a clean one.'
  const issues = page.locator('.igroup')
  if (await issues.count()) await d.point(issues.first(), t1, { title: 'Scan issues', side: 'right', width: 380, hold: readTime(t1) })
  else await d.say(t1, { chip: 'Scan issues', hold: readTime(t1) })

  await d.click(tab(page, /^Configuration/))
  await page.waitForSelector('text=Effective command')
  const sections = page.locator('.tabcols > section')
  await d.point([sections.nth(0), sections.nth(1)], 'What was scanned, how its paths are mapped, and what was set for this scan: threads, CPU limit, size limit, exclusions.', { title: 'Configuration', side: 'right', width: 360, hold: H(5200) })
  await d.scroll('.tabscroll', 99999, { ms: 900 })
  await d.point('.codeblock', 'The exact THOR command line, ready to copy. Nothing secret is shown, so the scan can be reproduced.', { title: 'Effective command', side: 'top', width: 380, hold: H(4600) })
  await d.scroll('.tabscroll', 0, { ms: 600 })

  await d.click(tab(page, /^Diagnostics/))
  await d.wait(700)
  await d.point(page.locator('.tabcols > section').nth(2), 'The THOR build, signature and Sigma rule versions that produced these results, so they can be reproduced.', { title: 'Diagnostics', side: 'right', width: 360, hold: H(4600) })
}

async function sceneResults(ctx) {
  const { page, d } = ctx
  await d.chapter(8, 'Results you keep', 'Every scan writes its own folder. Cancelled scans keep what they found.')
  await d.click(nav(page, 'Scans'))
  await page.waitForSelector('table tbody tr')

  // A scan that is still running is cancelled the way a person would; what it found so far is kept as partial results.
  const cancelRunning = async (hosts, { explain }) => {
    let first = true
    for (const host of hosts) {
      if (!['Queued', 'Starting', 'Running'].includes((await findRun(page, host))?.state)) continue
      if (first && explain) await d.say('A scan can be cancelled at any time.', { chip: 'Cancel' })
      await d.click(page.getByRole('button', { name: `Cancel scan ${host}`, exact: true }))
      await page.waitForSelector('[role=alertdialog]')
      if (first && explain) await d.point('[role=alertdialog]', 'THOR stops, and the findings reported so far are kept as partial results.', { side: 'right', width: 320, hold: H(4200) })
      await d.click(page.getByRole('button', { name: 'Cancel scan', exact: true }).last())
      await waitFor(async () => (await findRun(page, host))?.state === 'Cancelled', { timeout: 60000, label: 'cancellation' })
      first = false
    }
    if (!first && explain) {
      await d.wait(1600)
      await d.unsay()
    }
  }
  if (two) await cancelRunning([cfg.host2], { explain: true })

  if (!isEnded(await findRun(page, cfg.host))) {
    // Nothing else is running: give the first scan the computer so that it can finish.
    const more = page.getByRole('button', { name: 'One thread more' })
    await d.say('With nothing else to do, give the scan more CPU so it can finish.', { chip: 'CPU budget' })
    for (let i = 4; i < Math.min(12, cores); i++) await d.click(more, { before: 100, after: 220, ms: 220 })
    await d.wait(1200)
    await d.unsay()
    await d.timelapse(10, () => waitFor(async () => isEnded(await findRun(page, cfg.host)), { timeout: Number(cfg['max-wait']) * 60000, interval: 1000, label: 'the first scan to finish' }).catch((e) => log('warning:', e.message, '- it is cancelled below')), {
      label: 'THOR finishes the scan',
      ramp: [{ after: 12000, speed: 40 }, { after: 60000, speed: 150 }]
    })
  }

  await d.wait(800)
  await openScan(ctx, cfg.host, 'Findings')
  await page.waitForSelector('.runhead')
  await d.wait(600)
  const run = await findRun(page, cfg.host)
  const t1 = run.reportPath ? 'Open THOR’s HTML report, or the results folder with the JSON log, text log, CSV and the app’s own records.' : 'Open the results folder: THOR’s JSON log, text log and CSV, and the app’s own records.'
  await d.point(page.locator('.runhead__actions'), t1, { title: 'The results', side: 'bottom', width: 380, hold: readTime(t1) })
  // what is really in the scan's folder
  const outDir = run.config.outputDir
  const size = (f) => {
    const n = fs.statSync(path.join(outDir, f)).size
    return n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`
  }
  const files = ['thor.html', 'thor.jsonl', 'thor.log', 'thor.csv', 'usage.jsonl', 'run.json'].filter((f) => fs.existsSync(path.join(outDir, f)))
  await d.say(files.map((f) => `<em>${f}</em> ${size(f)}`).join('  ·  '), { chip: 'In the scan’s folder', hold: H(4600) })

  // Anything still running (the first scan, if it did not finish in time) is stopped the same way.
  if (['Queued', 'Starting', 'Running'].includes((await findRun(page, cfg.host))?.state)) {
    await d.click(nav(page, 'Scans'))
    await page.waitForSelector('table tbody tr')
    await cancelRunning([cfg.host], { explain: false })
  }
}

async function sceneSettings(ctx) {
  const { page, d } = ctx
  await d.chapter(9, 'Settings', 'THOR, results, CPU budget, license and audit trail in one place')
  await d.click(nav(page, 'Settings'))
  await page.waitForSelector('text=THOR folder')
  await page.getByText(/License accepted/).first().waitFor({ timeout: 90000 }).catch(() => {})
  await d.wait(700)
  // Where the settings live; the "Show in folder" button next to it is never clicked (it would open a window on the real screen).
  const where = page.locator('.page--form > p.meta').first()
  if (await where.count()) await d.point(where, 'Where the settings are saved, with a button that shows the file in your file manager.', { title: 'Where it keeps its data', side: 'bottom', width: 340, hold: H(3600) })
  const sections = page.locator('.page--form > section')
  await d.point(sections.nth(0), 'The THOR folder, with the version the app found there.', { title: 'Scanner', side: 'left', width: 300, hold: H(3400) })
  await d.reveal(page.locator('.page--form section').filter({ hasText: 'Performance' }).first(), { top: 40 })
  await d.point(page.locator('.page--form section').filter({ hasText: 'Performance' }).first(), 'The same CPU budget as on the Scans page, and how many scans run at once. More wait in the queue.', { title: 'Performance', side: 'left', width: 320, hold: H(4600) })
  const license = licenseSection(page)
  await d.reveal(license, { top: 40 })
  const t4 = 'The license decides what the app offers: Forensic Lab mode, original locations, the audit trail. THOR itself is asked, so the list is never a guess.'
  await d.point(await coverage(license), t4, { title: 'What the license covers', side: 'left', width: 340, hold: readTime(t4) })
  await d.scroll('#main', 0, { ms: 700 })
}

const licenseSection = (page) => page.locator('.page--form section').filter({ has: page.getByRole('heading', { name: 'License', exact: true }) }).first()
/** The part of the License section that says what the license covers: the second key-value list, with the sentence above it. */
const coverage = async (license) => {
  const list = license.locator('dl.kv').nth(1).locator('xpath=..')
  return (await list.count()) ? list : license
}

/** Switches to a THOR Lite folder, to show what a license without Forensic Lab mode changes. Runs last: it leaves Lite selected. */
async function sceneLite(ctx) {
  const { app, page, d } = ctx
  await d.chapter(10, 'Works with THOR Lite too', 'A license without Forensic Lab mode runs file scans, one at a time')
  await d.click(nav(page, 'Settings'))
  await page.waitForSelector('text=THOR folder')
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, path.resolve(cfg.lite))
  const choose = page.getByRole('button', { name: 'Choose…' }).first()
  const t1 = 'Point the app at a THOR Lite folder instead, and save. Its free license is enough to scan folders.'
  await d.point(choose, t1, { title: 'Another THOR folder', side: 'right', align: 'start', width: 320, hold: readTime(t1) })
  await d.click(choose)
  await d.click(page.getByRole('button', { name: 'Save changes' }), { after: 400 })
  await page.getByText(/THOR Lite .* is ready/).first().waitFor({ timeout: 90000 })
  // THOR is asked what the license covers: a handful of short runs, about eight seconds in all.
  // (The page still says "License accepted" from the previous folder for a moment, so wait for something only the new answer says.)
  await d.timelapse(4, () => page.getByText(/Scans run in file scan mode/).first().waitFor({ timeout: 90000 }), { label: 'THOR is asked what the license covers' })
  await d.wait(700)
  const license = licenseSection(page)
  await d.reveal(license, { top: 40 })
  const t2 = 'THOR refuses what the license does not cover, so the app asks it once and shows the answer: no lab mode, no host name rewrite, no original locations, no audit trail.'
  await d.point(await coverage(license), t2, { title: 'What THOR Lite covers', side: 'left', width: 360, hold: readTime(t2) })
  await d.scroll('#main', 0, { ms: 600 })
  await d.click(page.getByRole('link', { name: 'New scan' }).first())
  await page.waitForSelector('text=File scan mode')
  await d.wait(500)
  const t3 = 'The New scan form follows the license: scans run one at a time as file scans, and what is not available is said up front.'
  await d.point(page.locator('.banner').filter({ hasText: 'File scan mode' }).first(), t3, { title: 'File scan mode', side: 'bottom', width: 380, hold: readTime(t3) })
}

const scenes = [
  { n: 1, run: sceneSetup },
  { n: 2, run: sceneNewScan },
  { n: 3, run: sceneWatch },
  { n: 4, run: sceneActivity },
  { n: 5, run: sceneScans },
  { n: 6, run: sceneTriage },
  { n: 7, run: sceneExamined },
  { n: 8, run: sceneResults },
  { n: 9, run: sceneSettings },
  ...(cfg.lite ? [{ n: 10, run: sceneLite }] : [])
]

/** What the scenes before `from` would have left behind, done without the show, so a later scene can be worked on alone. */
async function prelude(ctx, from, selected) {
  const { page } = ctx
  // Scenes 9 and 10 (Settings, THOR Lite) need no scan, so working on them does not wait for one to start.
  const needs = (ns) => selected.some((s) => ns.includes(s.n))
  if (from >= 3 && needs([3, 4, 5, 6, 7, 8])) {
    const A = await startViaApi(page, { host: cfg.host, dirs: listOf(cfg.evidence), original: cfg.original, mapRoot: cfg['map-root'], exclude: excludes(), threads: cfg.threads })
    if (!A.summary) throw new Error(`could not start the first scan: ${JSON.stringify(A.issues)}`)
    await page.evaluate((id) => (location.hash = `#/scans/${id}/findings`), A.summary.config.id)
    await waitFor(async () => isScanning(await findRun(page, cfg.host)), { timeout: 20 * 60000, interval: 1000, label: 'first scan to start scanning' })
    if (from > 4) await waitFor(async () => totalFindings(await findRun(page, cfg.host)) >= Number(cfg['min-findings']), { timeout: 240000, label: 'first findings' }).catch((e) => log('warning:', e.message))
  }
  if (from >= 6 && needs([6, 7, 8])) {
    if (two) {
      const B = await startViaApi(page, { host: cfg.host2, dirs: listOf(cfg.evidence2), original: cfg.original2, mapRoot: cfg['map-root2'], threads: cfg.threads2 })
      ctx.B = B.summary?.config.id
    }
    await page.evaluate(async (n) => window.lab.setSettings({ ...(await window.lab.getSettings()), threadBudget: n }), 4)
    await page.evaluate(() => (location.hash = '#/scans'))
  }
}

// ---- run -----------------------------------------------------------------------------------------------------------------------------

for (const p of listOf(cfg.evidence)) if (!fs.existsSync(p)) throw new Error(`--evidence ${p} does not exist (is the image mounted?)`)
if (!fs.existsSync(cfg.thor)) throw new Error(`--thor ${cfg.thor} does not exist`)
if (!fs.existsSync(path.join(root, 'out', 'main', 'index.js'))) throw new Error('the app is not built: run `npm run build` first')

const from = Number(cfg.from)
const only = cfg.only ? cfg.only.split(',').map(Number) : null
const selected = scenes.filter((s) => (only ? only.includes(s.n) : s.n >= from))
// --results lets the video show a tidier path than the workspace; it must be empty, because every run in it would show up in the list.
let resultsDir
if (cfg.results) {
  resultsDir = path.resolve(cfg.results)
  if (fs.existsSync(resultsDir) && fs.readdirSync(resultsDir).length) throw new Error(`--results ${resultsDir} is not empty; the Scans list would show what is in it`)
  fs.mkdirSync(resultsDir, { recursive: true })
}
if (cfg.lite && !fs.existsSync(cfg.lite)) throw new Error(`--lite ${cfg.lite} does not exist`)
const ws = freshWorkspace({ thorDir: from > 1 || (only && !only.includes(1)) ? cfg.thor : '', budget, keepFrames: false, resultsDir, workspace: cfg.workspace })
const frames = ws.frames
log(`evidence ${listOf(cfg.evidence).length > 1 ? listOf(cfg.evidence).length + ' folders of ' + (cfg['map-root'] || '?') : cfg.evidence} (original ${cfg.original || 'none'}), host ${cfg.host}; second scan ${two ? cfg.evidence2 : 'none'}; CPU budget ${budget} of ${cores}`)

const { app, page } = await launchApp({ userData: ws.user, hidden: !cfg.visible })
const d = new Director(app, page, { dir: frames, fps: Number(cfg.fps) })
const ctx = { app, page, d }
let failed = false
try {
  log('viewport', JSON.stringify(await d.setup()))
  // The native folder picker cannot be driven or recorded; answer it with the THOR folder.
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, cfg.thor)

  const first = selected[0]?.n ?? 1
  if (first > 1) await prelude(ctx, first, selected)
  if (first === 1) {
    await d.intro({ kicker: 'A guided tour', title: 'Scan mounted evidence with THOR', sub: 'THOR UI runs THOR scans on disk images you have mounted, and shows what they find while they run.', chain: true })
    await d.flow({
      kicker: 'How it works',
      title: 'From disk image to findings',
      hold: H(3800),
      chain: !!cfg['mount-log'],
      steps: [
        { icon: 'hard-drive', title: 'Disk image', sub: cfg['image-note'] || 'From the system you are investigating' },
        { icon: 'folder-lock', title: 'Mount read-only', sub: 'On this workstation, with your usual tools' },
        { icon: 'radar', title: 'THOR UI', sub: 'Runs THOR on the mount and maps paths back to the original system' },
        { icon: 'shield-alert', title: 'Findings', sub: 'Reviewed while the scan runs, kept in one folder per scan' }
      ]
    })
    if (cfg['mount-log']) {
      const lines = fs
        .readFileSync(path.resolve(cfg['mount-log']), 'utf8')
        .split('\n')
        .filter((l) => l.trim() !== '')
        .map((l) => (l.startsWith('$ ') ? { kind: 'cmd', text: l.slice(2) } : l.startsWith('# ') ? { kind: 'note', text: l.slice(2) } : { kind: 'out', text: l }))
      await d.terminal({ kicker: 'Before the app', title: 'Mount the image read-only', window: cfg['mount-title'], lines, hold: H(3600) })
    }
  }
  for (const s of selected) {
    log(`scene ${s.n}: ${s.run.name}`)
    d.mark('scene', { n: s.n, name: s.run.name })
    await s.run(ctx)
    await d.clear()
  }
  if (!only && selected.at(-1)?.n === scenes.at(-1).n) await d.outro({ title: 'THOR UI', sub: 'Scan mounted evidence with THOR: set up, scan, watch, triage, keep the results.', hold: H(4200) })
} catch (e) {
  failed = true
  console.error('[demo] FAILED:', e)
  await page.screenshot({ path: path.join(ws.base, 'failure.png') }).catch(() => {})
  console.error('[demo] screenshot of the failure: ' + path.join(ws.base, 'failure.png'))
} finally {
  const r = await d.finish().catch((e) => ({ error: String(e) }))
  log('recorded', JSON.stringify(r))
  await closeApp(app, page)
}
if (page.errors?.length) log(`the renderer reported ${page.errors.length} error(s): ${page.errors[0]}`)
if (!failed && !cfg['no-assemble']) {
  const info = assemble(frames, cfg.out, { fps: Number(cfg.fps), size: cfg.size, preview: cfg.preview })
  log(`wrote ${cfg.out}: ${info.seconds.toFixed(1)} s`)
  if (!cfg['keep-frames']) fs.rmSync(frames, { recursive: true, force: true })
}
process.exitCode = failed ? 1 : 0
