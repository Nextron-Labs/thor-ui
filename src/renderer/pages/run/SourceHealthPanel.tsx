import type { RunSummary } from '../../../shared/types'
import { formatShortDateTime } from '../../../shared/format'

export function SourceHealthPanel({ run }: { run: RunSummary }) {
  if (!run.sourceHealth?.length) return null
  return <section className="source-health" aria-label="Evidence source health">
    <h2 className="h2">Evidence sources</h2>
    <p className="meta">Last directory checks. These do not verify every file or the integrity of the evidence.</p>
    {run.sourceHealth.map((s) => <div key={s.path} className="notice-line">
      <span className={s.status === 'available' || s.status === 'empty' ? 'status--ok' : 'status--warn'}>{s.status === 'empty' ? 'Empty directory' : s.status}</span>
      <span className="break-anywhere">{s.path}</span>
      <span className="meta">{formatShortDateTime(s.checkedAt)}{s.detail ? ` · ${s.detail}` : ''}</span>
    </div>)}
  </section>
}
