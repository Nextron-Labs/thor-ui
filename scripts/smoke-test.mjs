// Release smoke test: starts a packaged app with --smoke-test, which renders the UI, checks the preload bridge and an
// IPC round trip, writes a JSON report and exits. Needs no debugger, so it works with Electron fuses on.
//   node scripts/smoke-test.mjs [path-to-executable]      (defaults to the unpacked build in dist/ for this OS)
// On Linux run under a display, e.g. `xvfb-run -a node scripts/smoke-test.mjs`.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function defaultExecutable() {
  const dist = path.join(root, 'dist')
  const candidates = {
    win32: [path.join(dist, 'win-unpacked', 'THOR Forensic Lab.exe')],
    linux: [path.join(dist, 'linux-unpacked', 'thor-forensic-lab')],
    darwin: ['mac-arm64', 'mac'].map((d) => path.join(dist, d, 'THOR Forensic Lab.app', 'Contents', 'MacOS', 'THOR Forensic Lab'))
  }[process.platform]
  return candidates?.find((c) => fs.existsSync(c))
}

const exe = process.argv[2] ?? defaultExecutable()
if (!exe || !fs.existsSync(exe)) {
  console.error(`Executable not found: ${exe ?? '(no packaged build in dist/ for this platform; run npm run pack first)'}`)
  process.exit(2)
}
const report = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-smoke-')), 'report.json')
// GitHub's Ubuntu runners restrict unprivileged user namespaces, which Chromium's sandbox needs.
const args = [`--smoke-test=${report}`, ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [])]
const env = { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '1' } // lets an AppImage run on a runner without FUSE

console.log(`Launching ${exe}`)
const child = spawn(exe, args, { env, stdio: 'inherit' })
const timer = setTimeout(() => {
  console.error('Timed out after 90 s')
  child.kill('SIGKILL')
}, 90_000)

child.on('exit', (code, signal) => {
  clearTimeout(timer)
  let r
  try {
    r = JSON.parse(fs.readFileSync(report, 'utf8'))
  } catch {
    console.error(`The app exited (code ${code}, signal ${signal}) without writing a report.`)
    process.exit(1)
  }
  console.log(JSON.stringify(r, null, 2))
  if (!r.ok || code !== 0) {
    console.error('Smoke test FAILED')
    process.exit(1)
  }
  console.log('Smoke test passed')
})
