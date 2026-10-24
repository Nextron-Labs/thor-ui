import { plural } from '../shared/format'
import type { AnalystNote, FindingRow, IssueRow, RunSummary } from '../shared/types'

export interface Handover {
  version: 1
  exportedAt: string
  selection: string
  scan: RunSummary
  issues: IssueRow[]
  findings: { key: string; row: FindingRow; note?: AnalystNote; record: unknown }[]
}
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const json = (v: unknown) => esc(JSON.stringify(v, null, 2))

/** All evidence and analyst text is escaped. No scripts, external resources, or executable links. */
export function handoverHtml(h: Handover): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>THOR handover - ${esc(h.scan.config.sourceHostname)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;color:#18252d;max-width:1000px;margin:40px auto;padding:0 24px}h1{font-size:28px}h2{font-size:21px}h3{font-size:17px}section{border-top:1px solid #bbc7ce;padding:20px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f0f3f5;padding:16px;font-size:13px}.note{white-space:pre-wrap;background:#eef0ff;padding:16px}.muted{color:#52626c}summary{cursor:pointer}li{overflow-wrap:anywhere}@media print{details{display:block}pre{font-size:10px}}</style></head><body>
<h1>THOR analyst handover</h1><p>${esc(h.scan.config.sourceHostname)} · ${esc(h.scan.config.id)} · ${esc(h.scan.state)}</p>
<p class="muted">Exported ${esc(h.exportedAt)}. ${esc(h.selection)} This is a snapshot, not the complete scan report.</p>
<h2>Coverage and scan context</h2><p>${h.scan.partial || h.scan.sourceCoverageUncertain ? 'Results may be incomplete.' : 'Consult the scan issues and scope below; no findings is not proof that evidence is clean.'}</p>
<p>Exclusions, size limits, manually skipped elements and source failures can limit coverage. Scan issues are those reported to this application; they are not an exhaustive inventory of unread files.</p>
<ul>${h.issues.map(i => `<li>${esc(i.level)}: ${esc(i.message)}${i.detail ? `<pre>${esc(i.detail)}</pre>` : ''}</li>`).join('') || '<li>No scan issues recorded.</li>'}</ul>
<details><summary>Configuration, versions and progress</summary><pre>${json(h.scan)}</pre></details>
<h2>${plural(h.findings.length, 'selected finding')}</h2>
${h.findings.map(f => `<section><h3>${esc(f.row.name)}</h3><p>${esc(f.row.severity)} · Score ${esc(f.row.score)} · ${esc(f.row.module)}</p><p>${esc(f.row.path ?? f.row.dir)}</p><p>${esc(f.row.message)}</p>
${f.note ? `<h3>Analyst note</h3><p class="muted">Updated ${esc(f.note.updatedAt)}</p><div class="note">${esc(f.note.text)}</div>` : ''}
<details><summary>Complete THOR record, including reasons and hashes</summary><pre>${json(f.record)}</pre></details></section>`).join('')}
</body></html>`
}
