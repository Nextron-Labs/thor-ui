// Workflows against REAL THOR: the subdirectory example as it ships (one real scan per folder; one folder is named $Recycle.Bin, which THOR
// would read as an environment variable without the variables THOR UI starts it with), the same example at depth 2 on a share with files
// at every level (each file in exactly one scan's audit trail), and on macOS the image example with its
// placeholders replaced by real commands: two small disk images made with hdiutil are attached read-only into the items' work folders,
// scanned, their HTML reports published, and detached again by the cleanup step. Needs the built app (npm run build) and a THOR folder
// with a license for this workstation: THOR_DIR=<folder> node scripts/e2e-workflows-real.mjs (default ~/Downloads/thor11-macos-tp).
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { launch, makeSandbox, waitFor } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const THOR = process.env.THOR_DIR ?? path.join(os.homedir(), 'Downloads', 'thor11-macos-tp')
const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: THOR, threadBudget: 4, maxConcurrent: 2 } })
const ev = path.join(sb.base, 'evidence')
const SYSTEMS = ['SYS-A', '$Recycle.Bin']
for (const n of SYSTEMS) {
  fs.mkdirSync(path.join(ev, n, 'Users', 'analyst'), { recursive: true })
  fs.writeFileSync(path.join(ev, n, 'Users', 'analyst', 'notes.txt'), `${n}\n`)
  fs.writeFileSync(path.join(ev, n, 'run.bat'), '@echo off\r\necho hello\r\n')
}
const images = path.join(sb.base, 'images')
const reports = path.join(sb.base, 'reports')
const mac = process.platform === 'darwin'
if (mac) {
  fs.mkdirSync(images)
  for (const n of SYSTEMS) execFileSync('hdiutil', ['create', '-quiet', '-srcfolder', path.join(ev, n), '-volname', n, '-format', 'UDRO', '-fs', 'HFS+', path.join(images, `${n}.dmg`)])
}
const mountedHere = () => (mac ? execFileSync('hdiutil', ['info'], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(sb.base)) : [])

const { app, page } = await launch(sb)
const runView = (id) => page.evaluate((id) => window.lab.workflowRun(id), id)
const ended = (s) => ['completed', 'completed-with-failures', 'failed', 'stopped'].includes(s)
let ok = false
try {
  await page.evaluate(() => window.lab.thorInfo(true, true))
  // ---- Subdirectories, the example as it is ----
  const sub = await page.evaluate(() => window.lab.workflowFromExample('subdirectories'))
  check(sub.steps[1].confirmItems === false, 'the subdirectory example starts on every folder without a list to tick')
  // Two folders at a time: each scan starts with half the CPU budget of 4 threads.
  sub.steps[1].maxActive = 2
  const saved = await page.evaluate((d) => window.lab.saveWorkflow(d), sub)
  check(saved.issues.filter((i) => i.severity === 'error').length === 0, 'the subdirectory example is valid as it ships')
  const r1 = await page.evaluate(([id, folder]) => window.lab.startWorkflow(id, { folder }, {}), [saved.definition.id, ev])
  check(!!r1.runId, `the subdirectory workflow starts (${JSON.stringify(r1.issues ?? [])})`)
  await waitFor(async () => ended((await runView(r1.runId))?.run.status), { timeout: 600000, interval: 2000, label: 'subdirectory run' })
  let view = await runView(r1.runId)
  const failures = (v) => JSON.stringify(v.outstanding.map((o) => o.message))
  check(view.run.status === 'completed', `the run completed (${view.run.status} ${failures(view)})`)
  let scans = (await page.evaluate(() => window.lab.runs())).filter((s) => s.config.origin?.workflowRunId === r1.runId)
  check(scans.length === 2 && scans.every((s) => s.state === 'Completed' || s.state === 'Completed with issues'), `two real THOR scans ended (${scans.map((s) => s.state).join(', ')})`)
  check(scans.map((s) => s.config.sourceHostname).sort().join() === '$Recycle.Bin,SYS-A', 'each named after its folder')
  for (const s of scans) {
    const said = (await page.evaluate((id) => window.lab.issues(id), s.config.id)).map((i) => i.message)
    check(!said.some((m) => /Could not scan path|Nothing in the evidence was scanned/.test(m)), `THOR scanned ${path.basename(s.config.roots[0].path)} under its own name`)
  }
  const recycle = scans.find((s) => s.config.sourceHostname === '$Recycle.Bin')
  check(recycle.launch?.env?.Recycle === '$Recycle', 'THOR was started with Recycle=$Recycle, so its expansion leaves the folder and the host name as they are')
  const finished = fs.readFileSync(path.join(recycle.config.outputDir, 'thor.log'), 'utf8').split('\n').find((l) => l.includes('Thor Scan finished')) ?? ''
  check(finished.includes(' $Recycle.Bin/'), 'and THOR wrote the host name $Recycle.Bin into its log')
  check(scans.every((s) => s.thorVersion && s.config.roots[0].path.startsWith(ev)), `scanned by THOR ${scans[0].thorVersion}`)
  check(scans.every((s) => s.launch?.args?.[s.launch.args.indexOf('--threads') + 1] === '2' && s.config.threadsShared === 2), `both scans started with their share of the budget: ${scans.map((s) => s.launch?.args?.[s.launch.args.indexOf('--threads') + 1]).join(' and ')} threads of 4`)
  // What THOR reported about the scan itself (not findings), for the record: tiny folders often give "Completed with issues".
  for (const i of await page.evaluate((id) => window.lab.issues(id), scans[0].config.id)) console.log(`      scan issue: ${i.level} ${i.module ?? ''} ${i.message.slice(0, 160)}`)

  // ---- Subdirectories at depth 2: a share with files at every level, split so that every file is scanned once ----
  // THOR's audit trail lists every file a scan looked at, so it shows whether a file was scanned twice or not at all.
  const share = path.join(sb.base, 'share')
  const SHARE_FILES = ['readme.txt', 'Sales/budget.csv', 'Sales/WKS1/Users/a.txt', 'Sales/WKS1/b.txt', 'Sales/WKS2/c.txt', 'IT/SRV1/d/e/f.txt', 'Scans/scan1.txt']
  for (const f of SHARE_FILES) {
    fs.mkdirSync(path.dirname(path.join(share, f)), { recursive: true })
    fs.writeFileSync(path.join(share, f), `${f}\n`)
  }
  const deep = await page.evaluate(() => window.lab.workflowFromExample('subdirectories'))
  deep.steps[0].config.depth = 2
  deep.steps[1].maxActive = 2
  deep.steps[1].steps[0].config.scan.audit = true
  const savedDeep = await page.evaluate((d) => window.lab.saveWorkflow(d), deep)
  check(savedDeep.issues.filter((i) => i.severity === 'error').length === 0, 'the subdirectory example is valid at depth 2')
  const r3 = await page.evaluate(([id, folder]) => window.lab.startWorkflow(id, { folder }, {}), [savedDeep.definition.id, share])
  check(!!r3.runId, `the depth 2 workflow starts (${JSON.stringify(r3.issues ?? [])})`)
  await waitFor(async () => ended((await runView(r3.runId))?.run.status), { timeout: 600000, interval: 2000, label: 'depth 2 run' })
  view = await runView(r3.runId)
  check(view.run.status === 'completed', `the depth 2 run completed (${view.run.status} ${failures(view)})`)
  const labels = view.run.nodes.find((n) => n.items).items.map((i) => i.label)
  check(labels.join() === 'share (files directly in it),IT/SRV1,Sales (files directly in it),Sales/WKS1,Sales/WKS2,Scans', `one item per system, plus the files above them (${labels.join(', ')})`)
  scans = (await page.evaluate(() => window.lab.runs())).filter((s) => s.config.origin?.workflowRunId === r3.runId)
  const pathArgs = scans.map((s) => s.launch.args[s.launch.args.indexOf('--path') + 1]).map((a) => a.replace(share, '<share>')).sort()
  check(pathArgs.join() === '<share>/IT/SRV1,<share>/Sales/WKS1,<share>/Sales/WKS2,<share>/Sales:NOWALK,<share>/Scans,<share>:NOWALK', `THOR got the folders, and the two folders above the depth with :NOWALK (${pathArgs.join(' ')})`)
  const realShare = fs.realpathSync(share)
  const seen = new Map()
  for (const s of scans) {
    const said = (await page.evaluate((id) => window.lab.issues(id), s.config.id)).map((i) => i.message)
    check(!said.some((m) => /Could not scan path|Nothing in the evidence was scanned/.test(m)), `THOR scanned ${s.config.roots[0].path.replace(share, '<share>')}${s.config.roots[0].withoutSubfolders ? ' without its subdirectories' : ''}`)
    const raw = fs.readFileSync(path.join(s.config.outputDir, 'audit.jsonl.gz'))
    const text = (raw[0] === 0x1f ? zlib.gunzipSync(raw) : zlib.zstdDecompressSync(raw)).toString('utf8')
    for (const line of text.split('\n')) {
      if (!line.includes('"THOR audit record"')) continue
      const o = JSON.parse(line).object
      if (o?.mode !== 'file') continue
      const base = [share, realShare].find((b) => o.path.startsWith(b + '/'))
      if (base) seen.set(o.path.slice(base.length + 1), (seen.get(o.path.slice(base.length + 1)) ?? 0) + 1)
    }
  }
  const counts = SHARE_FILES.map((f) => `${f}:${seen.get(f) ?? 0}`)
  check(counts.every((c) => c.endsWith(':1')) && seen.size === SHARE_FILES.length, `every file of the share was scanned exactly once (${counts.join(' ')})`)

  // ---- Disk images on macOS, attached with hdiutil ----
  if (mac) {
    const img = await page.evaluate(() => window.lab.workflowFromExample('images'))
    const each = img.steps[1]
    each.confirmItems = false
    each.steps[0].config.script = 'mkdir -p "$THOR_UI_WORK_DIR/mnt"\nhdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$THOR_UI_WORK_DIR/mnt" "$IMAGE" >/dev/null\necho "dir=$THOR_UI_WORK_DIR/mnt" >> "$THOR_UI_OUTPUT"'
    each.steps[0].config.checks.pathExists = '{{ item.path }}'
    each.cleanup[0].config.script = 'M="$THOR_UI_WORK_DIR/mnt"\nif [ -d "$M" ]; then hdiutil detach "$M" && rmdir "$M"; fi'
    const savedImg = await page.evaluate((d) => window.lab.saveWorkflow(d), img)
    check(savedImg.issues.filter((i) => i.severity === 'error').length === 0, `the image example is valid once its commands are replaced (${JSON.stringify(savedImg.issues.map((i) => i.message))})`)
    const r2 = await page.evaluate(([id, imageFolder, reportFolder]) => window.lab.startWorkflow(id, { imageFolder, reportFolder }, {}), [savedImg.definition.id, images, reports])
    check(!!r2.runId, 'the image workflow starts')
    let sawMount = false
    await waitFor(
      async () => {
        if (mountedHere().length) sawMount = true
        return ended((await runView(r2.runId))?.run.status)
      },
      { timeout: 600000, interval: 1000, label: 'image run' }
    )
    view = await runView(r2.runId)
    check(view.run.status === 'completed', `the image run completed (${view.run.status} ${failures(view)})`)
    check(sawMount, 'the images were attached while they were scanned')
    check(mountedHere().length === 0, 'the cleanup step detached every image')
    const items = view.run.nodes.find((n) => n.items).items
    check(items.every((i) => !i.workDirLeft && !fs.existsSync(path.join(view.folder, 'items', String(i.index + 1).padStart(4, '0'), 'work'))), 'the empty work folders were removed after the cleanup')
    scans = (await page.evaluate(() => window.lab.runs())).filter((s) => s.config.origin?.workflowRunId === r2.runId)
    check(scans.length === 2 && scans.every((s) => s.state.startsWith('Completed')), `two real scans of the attached images (${scans.map((s) => s.state).join(', ')})`)
    const published = fs.readdirSync(reports)
    check(published.length === 2 && published.every((f) => f.endsWith('_thor.html') && fs.statSync(path.join(reports, f)).size > 1000), `the real HTML reports were published (${published.join(', ')})`)
    const attempt = items[0].steps[2].attempts[0]
    check(attempt.published[0].sha256.length === 64, 'with their SHA-256')
  }
  check(page.errors.length === 0, 'no renderer errors')
  ok = true
} finally {
  for (const l of mountedHere()) {
    const dev = l.split(/\s+/)[0]
    if (dev.startsWith('/dev/')) execFileSync('hdiutil', ['detach', '-force', dev])
  }
  const active = await page.evaluate(() => window.lab.runs()).catch(() => [])
  for (const r of active) await page.evaluate((id) => window.lab.cancel(id), r.config.id).catch(() => {})
  await app.close().catch(() => {})
  fs.rmSync(sb.base, { recursive: true, force: true })
  console.log(ok ? 'PASSED' : 'FAILED')
  process.exit(ok ? 0 : 1)
}
