// A finished scan to look at in the application: a results folder (run.json and THOR's JSON log) made of records in THOR 11's format,
// written here. It is a SIMULATED scan, not a THOR result: it exists so that the triage features (hiding findings by text, marking
// findings relevant) can be tried against known contents. Used by scripts/e2e-triage.mjs.
import fs from 'node:fs'
import path from 'node:path'

const HASH = 'feedface00112233445566778899aabbccddeeff00112233445566778899aabb'

function assessment({ n, level, score, file, rule, summary, matched = [], hashes, message = 'Suspicious file found', issues }) {
  const s = String(n % 60).padStart(2, '0')
  return {
    type: 'THOR assessment',
    meta: { time: `2026-10-12T13:49:${s}.${String(100000 + n * 137).slice(0, 6)}+02:00`, level, module: 'Filescan', scan_id: 'S-triage', hostname: 'WKS-TRIAGE' },
    message,
    score,
    subject: { type: 'file', path: file, exists: 'yes', extension: file.split('.').pop(), magic_header: 'EXE', ...(hashes ? { hashes } : {}) },
    reasons: [{ type: 'reason', summary, signature: { score, rule_name: rule, kind: 'YARA Rule', tags: ['susp'] }, matched }],
    reason_count: 1,
    ...(issues ? { issues } : {}),
    log_version: 'v3.0.0'
  }
}

/** The findings, in the order THOR would have logged them. The counts are what the tests expect. */
export function fixtureFindings() {
  const out = []
  let n = 0
  // 14 findings that are false positives of one vendor's updater; five of them are copies of the same file (the same hash)
  for (let i = 0; i < 14; i++) {
    out.push(
      assessment({
        n: n++,
        level: i % 2 ? 'Warning' : 'Notice',
        score: i % 2 ? 62 : 45,
        file: `C:\\Program Files\\Vendor Suite\\bin\\updater${i}.exe`,
        rule: 'SUSP_Vendor_Updater',
        summary: 'YARA rule SUSP_Vendor_Updater / Detects update checks of a vendor tool',
        matched: [{ field: '/content', offset: 128, data: { data: 'CheckForUpdates', encoding: 'plain' } }],
        hashes: { md5: 'd41d8cd98f00b204e9800998ecf8427e', sha1: 'da39a3ee5e6b4b0d3255bfef95601890afd80709', sha256: i < 5 ? HASH : `${String(i).padStart(2, '0')}${HASH.slice(2)}` }
      })
    )
  }
  // 10 PowerShell scripts in the Temp folder
  for (let i = 0; i < 10; i++) {
    out.push(
      assessment({
        n: n++,
        level: 'Warning',
        score: 65 + i,
        file: `C:\\Windows\\Temp\\setup${i}.ps1`,
        rule: 'SUSP_PowerShell_Download',
        summary: 'YARA rule SUSP_PowerShell_Download / Detects a script that downloads and runs code',
        matched: [{ field: '/content', offset: 40 + i, data: { data: 'IEX (New-Object Net.WebClient).DownloadString', encoding: 'plain' } }],
        message: 'Suspicious script found'
      })
    )
  }
  // 6 Alerts
  for (let i = 0; i < 6; i++) {
    out.push(
      assessment({
        n: n++,
        level: 'Alert',
        score: 90 + i,
        file: `C:\\Users\\bob\\AppData\\Roaming\\Evil\\payload${i}.exe`,
        rule: 'MAL_Evil_Loader',
        summary: 'YARA rule MAL_Evil_Loader / Detects the loader of a known family',
        matched: [{ field: '/content', offset: 512, data: { data: 'evil-c2.example.net', encoding: 'plain' } }],
        message: 'Malicious file found'
      })
    )
  }
  // 20 Office documents with macros
  for (let i = 0; i < 20; i++) {
    out.push(
      assessment({
        n: n++,
        level: 'Notice',
        score: 35 + (i % 16),
        file: `C:\\Users\\bob\\Documents\\report${i}.docm`,
        rule: 'SUSP_Office_Macro',
        summary: 'YARA rule SUSP_Office_Macro / Detects a document with an auto-open macro',
        message: 'Noteworthy file found',
        // THOR cut the content it logged for this one (report11.docm): the list says so with an icon, and what it is
        issues: i === 11 ? [{ affected: '/subject/content', category: 'truncated', description: 'Truncated due to length' }] : undefined
      })
    )
  }
  return out
}

export const FIXTURE = { total: 50, vendor: 14, vendorSameHash: 5, scripts: 10, alerts: 6, documents: 20 }

/** Writes a finished scan into `results`. Returns its id and folder. */
export function writeFixtureRun(results, { name = 'WKS-TRIAGE', id = 'ab12cd34', findings = fixtureFindings() } = {}) {
  const dir = path.join(results, `${name}_20261012134800_${id}`)
  fs.mkdirSync(dir, { recursive: true })
  const config = {
    id,
    mode: 'lab',
    evidenceLabel: name,
    sourceHostname: name,
    roots: [{ path: '/mnt/image' }],
    mappings: [{ current: '/mnt/image', original: 'C:\\' }],
    targetOs: 'Windows',
    threads: 4,
    excludePaths: [],
    auditTrail: false,
    outputDir: dir,
    createdAt: '2026-10-12T11:48:00.000Z'
  }
  const jsonPath = path.join(dir, 'thor.jsonl')
  const info = (module, message, time) => ({ type: 'THOR message', meta: { time, level: 'Info', module, scan_id: 'S-triage', hostname: name }, message, fields: {}, log_version: 'v3.0.0' })
  const lines = [info('Startup', 'Thor Version: 11.0.0-fake', '2026-10-12T13:48:01.000000+02:00'), ...findings, info('Filescan', 'Finished module', '2026-10-12T13:50:00.000000+02:00'), info('Report', 'Thor Scan finished', '2026-10-12T13:50:01.000000+02:00')]
  fs.writeFileSync(jsonPath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  const summary = {
    config,
    state: 'Completed',
    startedAt: '2026-10-12T11:48:05.000Z',
    endedAt: '2026-10-12T11:50:01.000Z',
    exitCode: 0,
    counts: { Alert: 0, Warning: 0, Notice: 0 },
    issueCount: 0,
    issueErrors: 0,
    infoAssessments: 0,
    partial: false,
    progress: { stale: true },
    jsonPath
  }
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(summary, null, 2))
  return { id, dir, jsonPath }
}

/** Findings for a scan that is still running: eight of the vendor's updater, eight that are not. */
export function liveFindings() {
  const out = []
  for (let i = 0; i < 16; i++) {
    const vendor = i % 2 === 0
    out.push(
      assessment({
        n: 100 + i,
        level: i % 4 === 0 ? 'Alert' : 'Warning',
        score: 60 + i,
        file: vendor ? `C:\\Program Files\\Vendor Suite\\bin\\live${i}.exe` : `C:\\Users\\bob\\Downloads\\live${i}.exe`,
        rule: vendor ? 'SUSP_Vendor_Updater' : 'SUSP_Dropper',
        summary: vendor ? 'YARA rule SUSP_Vendor_Updater / Detects update checks of a vendor tool' : 'YARA rule SUSP_Dropper / Detects a dropper'
      })
    )
  }
  return out
}
