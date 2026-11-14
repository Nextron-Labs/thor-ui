import { hasHidden, hiddenObjectNote, visibleJson, visibleText } from '../shared/evidenceText'
import { formatBytes, plural } from '../shared/format'
import { issueSentence } from '../shared/findingIssues'
import { WITHOUT_SUBFOLDERS } from '../shared/scanForm'
import { describeSizeLimit } from '../shared/sizelimit'
import type { AnalystNote, FindingRow, IssueRow, RunSummary, Severity } from '../shared/types'
import { buildDetail, buildReason } from './detail'
import { localPathFor } from './localpath'
import { handoverStyles } from './handoverStyles'

export interface Handover {
  version: 1
  exportedAt: string
  selection: string
  scan: RunSummary
  issues: IssueRow[]
  /** Scan issues beyond the ones listed (a handover lists the first 1,000). */
  issuesOmitted?: number
  /** What the reader should know about the decisions in this handover: marks or notes that were not saved, or not read. */
  caveats?: string[]
  findings: { key: string; row: FindingRow; note?: AnalystNote; record: unknown }[]
}

const html = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
/**
 * Every text in the report is escaped for HTML, and hidden characters from the evidence (zero-width, control and reading-direction
 * characters) are written as the marks the app shows (⟨RLO⟩), so the report reads as the evidence is stored. `escBlock` keeps line breaks
 * and tabs, for text shown on several lines.
 */
const esc = (s: unknown) => html(visibleText(String(s ?? '')))
const escBlock = (s: unknown) => html(visibleText(String(s ?? ''), { keepLayout: true }))
/** JSON with hidden characters as JSON escapes, so it stays valid JSON and reads in the stored order. */
const json = (v: unknown) => html(visibleJson(JSON.stringify(v, null, 2) ?? ''))
const obj = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : []
const str = (v: unknown): string => typeof v === 'string' ? v : ''
const label = (s: string) => s.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())
const present = (v: unknown) => v !== undefined && v !== null && v !== ''
const kv = (name: string, value: unknown, mono = false) => present(value) ? `<div><dt>${esc(name)}</dt><dd${mono ? ' class="mono"' : ''}>${esc(value)}</dd></div>` : ''
const section = (name: string, body: string) => body ? `<section class="finding-section"><h4>${esc(name)}</h4>${body}</section>` : ''
const date = (v: unknown): string => {
  if (!str(v)) return ''
  const d = new Date(str(v))
  return Number.isNaN(d.getTime()) ? str(v) : d.toISOString().replace('T', ' ').replace(/\.000Z$/, ' UTC').replace(/Z$/, ' UTC')
}
const levelClass = (level: string) => ({ Alert: 'alert', Warning: 'warning', Notice: 'notice' })[level] ?? 'neutral'
const badge = (level: string) => `<span class="badge ${levelClass(level)}">${esc(level)}</span>`
const raw = (title: string, value: unknown) => `<details class="raw-record"><summary>${esc(title)} <span>Optional reference · omitted from print</span></summary><pre>${json(value)}</pre></details>`
const textList = (values: string[]) => `<ul class="plain-list">${values.map(v => `<li class="mono">${esc(v)}</li>`).join('')}</ul>`

function excerpt(title: string, value: unknown, meta: string[] = []): string {
  if (!present(value)) return ''
  // Control and other hidden characters are shown as marks instead of being dropped by HTML.
  const hiddenNote = typeof value === 'string' && hasHidden(value, { keepLayout: true }) ? ['Hidden and control characters shown as marks such as ⟨NUL⟩'] : []
  const text = typeof value === 'string' ? escBlock(value) : json(value)
  const caption = [...meta, ...hiddenNote]
  return `<figure class="excerpt"><figcaption>${esc(title)}${caption.length ? `<span>${caption.map(esc).join(' · ')}</span>` : ''}</figcaption><pre>${text}</pre></figure>`
}

function reasons(record: Record<string, unknown>): string {
  const recorded = list(record.reasons)
  const items = recorded.map((r, i) => buildReason(r, i, { matches: Infinity, matchChars: Infinity }))
  return section('Detection reasons', items.length ? items.map(r => `<article class="reason">
    <div class="reason-head"><span class="eyebrow">Reason ${r.index + 1}</span>${r.kind ? `<span class="tag">${esc(r.kind)}</span>` : ''}${r.score !== undefined ? `<span class="reason-score">Score ${esc(r.score)}</span>` : ''}</div>
    ${r.ruleName ? `<h5 class="mono">${esc(r.ruleName)}</h5>` : ''}
    ${r.summary ? `<p>${esc(r.summary)}</p>` : ''}
    ${r.description && r.description !== r.summary && !r.summary.includes(r.description) ? `<p>${esc(r.description)}</p>` : ''}
    ${r.author || r.date ? `<p class="meta">${[r.author, r.date].filter(Boolean).map(esc).join(' · ')}</p>` : ''}
    ${r.tags.length ? `<div class="tags">${r.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}
    ${r.matched.map((m, i) => {
      const match = obj(list(obj(recorded[r.index]).matched)[i])
      const context = obj(match.context)
      return excerpt(`Matched string ${i + 1}`, m.data, [m.field, m.offset !== undefined ? `Offset ${m.offset}` : '', m.encoding].filter((s): s is string => !!s)) +
        excerpt(`Surrounding context · match ${i + 1}`, context.data, [str(context.encoding)].filter(Boolean))
    }).join('')}
    ${r.references.length ? `<div class="references"><span class="eyebrow">References</span>${textList(r.references)}</div>` : ''}
  </article>`).join('') : '<p class="meta">No detection reasons recorded.</p>')
}

function finding(f: Handover['findings'][number], index: number, scan: RunSummary): string {
  const d = buildDetail(f.record, f.row, 0)
  const s = d.subject
  const row = f.row
  const record = obj(f.record)
  const hashes = Object.entries(obj(s.hashes)).filter(([, v]) => typeof v === 'string')
  const times = Object.entries(obj(s.file_times)).filter(([, v]) => typeof v === 'string')
  const perms = obj(s.permissions)
  const mask = obj(perms.mask)
  const mode = Object.keys(mask).length ? ['user', 'group', 'world'].map(k => {
    const p = obj(mask[k])
    return `${p.readable ? 'r' : '-'}${p.writable ? 'w' : '-'}${p.executable ? 'x' : '-'}`
  }).join('') : str(s.mode)
  const handled = new Set(['type', 'path', 'exists', 'extension', 'magic_header', 'hashes', 'first_bytes', 'file_times', 'size', 'unpack_source', 'content', 'permissions', 'line', 'line_index', 'mode', 'entry'])
  const others = Object.entries(s).filter(([k, v]) => !handled.has(k) && ['string', 'number', 'boolean'].includes(typeof v))
  const content = obj(s.content)
  const elements = list(content.elements)
  const local = row.path ? localPathFor(row.path, scan.config.mappings) : undefined
  const objectFields = [
    kv('Type', [s.type, s.magic_header === 'UNKNOWN' ? '' : s.magic_header].filter(Boolean).join(' · ')),
    kv('Size', typeof s.size === 'number' ? `${formatBytes(s.size)} (${s.size.toLocaleString('en-US')} bytes)` : undefined),
    kv('Extension', s.extension), kv('Exists', s.exists), kv('Line number', s.line_index),
    kv('Archive', row.archive?.join(' › ')), kv('On workstation', local, true),
    ...others.map(([k, v]) => kv(label(k), v))
  ].join('')
  const timeFields = [...times.map(([k, v]) => kv(label(k), date(v))), kv('Owner', perms.owner), kv('Group', perms.group), kv('Mode', mode, true)].join('')
  const contextFields = [kv('Reported', date(d.meta.time ?? row.time)), kv('Source host', d.meta.hostname), kv('THOR scan ID', d.meta.scan_id, true), ...Object.entries(d.extra).filter(([, v]) => typeof v === 'string').map(([k, v]) => kv(label(k), v))].join('')
  const firstBytes = obj(s.first_bytes)
  return `<article class="finding" id="finding-${index + 1}" aria-labelledby="finding-title-${index + 1}">
    <header class="finding-head">
      <div class="finding-top"><span class="eyebrow">Finding ${String(index + 1).padStart(2, '0')}</span><div class="tags">${badge(row.severity)}${row.score !== undefined ? `<span class="tag">Score ${esc(row.score)}</span>` : ''}<span class="tag">${esc(row.module)}</span></div></div>
      <h3 id="finding-title-${index + 1}">${esc(row.name)}</h3>
      ${row.path || row.dir ? `<p class="path mono">${esc(row.path ?? row.dir)}</p>` : ''}
      <p class="finding-message">${esc(row.message)}</p>
      ${row.relevant ? `<p class="meta">Marked relevant ${esc(date(row.relevant.at))}. THOR’s rating is unchanged.</p>` : ''}
      ${hiddenObjectNote([row.name, row.path, row.dir]) ? `<p class="meta hidden-note">${esc(hiddenObjectNote([row.name, row.path, row.dir]))}</p>` : ''}
    </header>
    <div class="finding-body">
      ${f.note ? `<aside class="analyst-note"><div class="note-head"><h4>Analyst note</h4><span class="meta">Updated ${esc(date(f.note.updatedAt))}</span></div><div class="note-text">${escBlock(f.note.text)}</div></aside>` : ''}
      ${d.issues.length ? `<aside class="coverage"><h4>Evidence limitations</h4><ul>${d.issues.map(i => `<li>${esc(issueSentence(i))}${i.affected ? ` <span class="mono">${esc(i.affected)}</span>` : ''}</li>`).join('')}</ul></aside>` : ''}
      ${section('Object details', objectFields ? `<dl class="facts">${objectFields}</dl>` : '')}
      ${section('Hashes', hashes.length ? `<dl class="facts hashes">${hashes.map(([k, v]) => kv(k.toUpperCase(), v, true)).join('')}</dl>` : '')}
      ${section('File times and permissions', timeFields ? `<dl class="facts">${timeFields}</dl>` : '')}
      ${reasons(record)}
      ${section('Content and excerpts',
        excerpt('Log line', s.line, typeof s.line_index === 'number' ? [`Line ${s.line_index}`] : []) +
        excerpt('Event log entry', s.entry) +
        elements.map((element, i) => {
          const e = obj(element)
          const data = obj(e.data)
          return excerpt(elements.length === 1 ? 'Content excerpt' : `Content excerpt ${i + 1}`, data.data, [str(content.type), str(data.encoding), typeof e.offset === 'number' ? `Offset ${e.offset}` : '', typeof content.length === 'number' ? `${formatBytes(content.length)} total content` : ''].filter(Boolean))
        }).join('') +
        excerpt('First bytes', typeof s.first_bytes === 'string' ? s.first_bytes : firstBytes.data, [str(firstBytes.encoding)].filter(Boolean)) +
        excerpt('First bytes · ASCII', firstBytes.ascii) + excerpt('First bytes · hex', firstBytes.hex)
      )}
      ${section('Related objects', d.related.length ? `<ul class="related">${d.related.map(r => `<li><div class="mono">${esc(r.path ?? r.type ?? 'Object')}</div><p class="meta">${[r.type, r.relations.join(', '), r.exists ? `Exists: ${r.exists}` : ''].filter(Boolean).map(esc).join(' · ')}</p></li>`).join('')}</ul>` : '')}
      ${section('Scan context', `<dl class="facts">${contextFields}${kv('Record key', f.key, true)}</dl>`)}
      ${raw('Complete THOR record · raw JSON', f.record)}
    </div>
  </article>`
}

function scanContext(h: Handover): string {
  const s = h.scan
  const c = s.config
  const limit = describeSizeLimit(c.fileSizeLimit)
  return `<section class="scan-context" id="scan-context" aria-labelledby="context-title">
    <div class="section-heading"><span class="eyebrow">Scan record</span><h2 id="context-title">Scope and provenance</h2></div>
    <div class="context-grid">
      <section><h3>Scan details</h3><dl class="facts">
        ${kv('Evidence', c.evidenceLabel)}${kv('Source host', c.sourceHostname)}${kv('Scan ID', c.id, true)}${kv('Status', s.state)}
        ${kv('Started', date(s.startedAt))}${kv('Finished', date(s.endedAt))}${kv('Exported', date(h.exportedAt))}
        ${kv('Mode', c.mode === 'filescan' ? 'File scan' : 'Forensic lab')}${kv('Target OS', c.targetOs === 'auto' ? 'Automatic' : c.targetOs)}${kv('Threads', c.threads)}${kv('Exit code', s.exitCode)}
      </dl></section>
      <section><h3>Engine and coverage</h3><dl class="facts">
        ${kv('THOR', s.thorVersion ?? 'Not recorded')}${kv('Build', s.thorBuild)}${kv('Signatures', s.signatureVersion ?? 'Not recorded')}${kv('Sigma', s.sigmaVersion)}
        ${kv('File size limit', `${limit.label}${limit.source === 'default' ? ' (default)' : ''}`)}${kv('Audit trail', c.auditTrail ? 'Enabled' : 'Disabled')}
        ${kv('Scan totals', `${plural(s.counts.Alert, 'Alert')} · ${plural(s.counts.Warning, 'Warning')} · ${plural(s.counts.Notice, 'Notice')}`)}
        ${kv('Files processed', s.progress.completed)}${kv('Files total', s.progress.total)}
      </dl></section>
    </div>
    <section class="context-block"><h3>Evidence sources</h3><ul class="source-list">${c.roots.map(root => {
      const health = s.sourceHealth?.find(source => source.path === root.path)
      return `<li><div class="mono">${esc(root.path)}</div>${root.withoutSubfolders ? `<p class="meta">${esc(WITHOUT_SUBFOLDERS)}.</p>` : ''}${health ? `<p class="meta">Last check: ${esc(label(health.status))} · ${esc(date(health.checkedAt))}${health.detail ? `<br>${esc(health.detail)}` : ''}</p>` : ''}</li>`
    }).join('')}</ul></section>
    ${c.mappings.length ? `<section class="context-block"><h3>Original-location mappings</h3><dl class="facts mappings">${c.mappings.map(m => kv(m.current, m.original, true)).join('')}</dl></section>` : ''}
    <section class="context-block"><h3>Excluded paths</h3>${c.excludePaths.length ? textList(c.excludePaths) : '<p class="meta">No path exclusions configured.</p>'}</section>
    ${c.customFlags?.length ? `<section class="context-block"><h3>Additional scan arguments</h3>${textList(c.customFlags)}</section>` : ''}
    <section class="context-block"><h3>Scan issues (${h.issues.length + (h.issuesOmitted ?? 0)})</h3>${h.issuesOmitted ? `<p class="meta">The first ${h.issues.length} are listed; the other ${h.issuesOmitted} are in the scan's Scan issues tab and in THOR's log.</p>` : ''}${h.issues.length ? `<ol class="issues">${h.issues.map(i => `<li><div class="issue-head"><span class="tag">${esc(i.level)}</span><span class="meta">${[i.module, i.origin, date(i.time)].filter(Boolean).map(esc).join(' · ')}</span></div><p>${esc(i.message)}</p>${i.detail ? `<pre>${escBlock(i.detail)}</pre>` : ''}</li>`).join('')}</ol>` : '<p class="meta">No scan issues recorded.</p>'}</section>
    <p class="scope-note">Exclusions, size limits, manually skipped elements and source failures can limit coverage. Recorded issues are not an exhaustive inventory of unread files. An absence of findings does not establish that the evidence is clean.</p>
    ${raw('Complete scan configuration and progress · raw JSON', s)}
  </section>`
}

/** Standalone, script-free report. Evidence is readable by default; JSON is an optional, screen-only reference. */
export function handoverHtml(h: Handover): string {
  const levels: Severity[] = ['Alert', 'Warning', 'Notice']
  const counts = levels.map(level => [level, h.findings.filter(f => f.row.severity === level).length] as const)
  const notes = h.findings.filter(f => f.note).length
  const incomplete = h.scan.partial || h.scan.sourceCoverageUncertain || !['Completed', 'Completed with issues'].includes(h.scan.state)
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>THOR analyst handover · ${esc(h.scan.config.sourceHostname)}</title>
<style>${handoverStyles}</style></head><body>
<main class="report" id="top">
  <header class="report-head">
    <div class="masthead"><span class="brand">THOR<span> / ANALYST WORKSPACE</span></span><span class="document-type">Investigation handover</span></div>
    <div class="hero"><div><p class="eyebrow">Selected evidence &amp; analyst assessment</p><h1>Analyst handover</h1><p class="host">${esc(h.scan.config.sourceHostname)}</p></div><dl class="document-meta">${kv('Scan', h.scan.config.id, true)}${kv('Status', h.scan.state)}${kv('Exported', date(h.exportedAt))}</dl></div>
    <p class="selection">${esc(h.selection)} This is a snapshot, not the complete scan report.</p>
    <div class="metrics"><div class="metric"><span class="metric-value">${h.findings.length}</span><span>Selected findings</span></div>${counts.map(([level, count]) => `<div class="metric ${levelClass(level)}"><span class="metric-value">${count}</span><span>${level}s</span></div>`).join('')}<div class="metric"><span class="metric-value">${notes}</span><span>Analyst notes</span></div></div>
  </header>
  ${incomplete || h.issues.length ? `<aside class="coverage"><h2>${incomplete ? 'Results may be incomplete' : 'Scan issues recorded'}</h2><p>${incomplete ? 'Interpret these findings with the scan’s coverage limitations.' : 'Review the recorded issues when assessing scan coverage.'}${h.scan.sourceCoverageUncertain ? ' Source availability changed or could not be confirmed during this scan.' : ''} ${plural(h.issues.length + (h.issuesOmitted ?? 0), 'scan issue')}. <a href="#scan-context">See scope and provenance</a>.</p></aside>` : ''}
  ${h.caveats?.length ? `<aside class="coverage"><h2>About the decisions in this handover</h2><ul>${h.caveats.map(c => `<li>${esc(c)}</li>`).join('')}</ul></aside>` : ''}
  <nav class="finding-index" aria-label="Finding index"><div class="section-heading"><span class="eyebrow">At a glance</span><h2>${plural(h.findings.length, 'selected finding')}</h2></div>
    <table><thead><tr><th scope="col">#</th><th scope="col">Finding / location</th><th scope="col">THOR rating</th><th scope="col">Primary detection</th></tr></thead><tbody>${h.findings.map((f, i) => `<tr><td class="index-number">${String(i + 1).padStart(2, '0')}</td><th scope="row"><a href="#finding-${i + 1}">${esc(f.row.name)}</a><div class="index-path mono">${esc(f.row.path ?? f.row.dir)}</div>${f.note ? '<span class="note-label">Analyst note included</span>' : ''}</th><td>${badge(f.row.severity)}${f.row.score !== undefined ? `<div class="meta">Score ${esc(f.row.score)}</div>` : ''}</td><td><div class="mono">${esc(f.row.topRule ?? f.row.topSummary ?? f.row.module)}</div><div class="meta">${plural(f.row.reasonCount, 'reason')}</div></td></tr>`).join('')}</tbody></table>
  </nav>
  <section class="findings" aria-label="Selected finding details">${h.findings.map((f, i) => finding(f, i, h.scan)).join('')}</section>
  ${scanContext(h)}
  <footer><span>THOR · Analyst handover</span><span>${esc(h.scan.config.sourceHostname)} · ${esc(h.scan.config.id)}</span><a href="#top">Back to top ↑</a></footer>
</main></body></html>`
}
