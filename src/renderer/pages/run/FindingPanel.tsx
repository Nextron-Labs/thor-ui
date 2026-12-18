import { ArrowLeft, CircleAlert, EyeOff, Pilcrow, Star, X } from 'lucide-react'
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { hasHidden, visibleJson, visibleText } from '../../../shared/evidenceText'
import { formatBytes, formatCount, formatDateTimeZone } from '../../../shared/format'
import { describeIssue } from '../../../shared/findingIssues'
import { hidingFilters } from '../../../shared/triage'
import type { FindingDetail } from '../../../shared/types'
import { useAsync } from '../../lib/useAsync'
import { SeverityBadge } from '../../ui/Badges'
import { Button } from '../../ui/Button'
import { CopyButton, CopyValue } from '../../ui/CopyButton'
import { EvidenceText } from '../../ui/EvidenceText'
import { Ic } from '../../ui/Ic'
import { Tabs } from '../../ui/Tabs'
import { NoteEditor } from './NoteEditor'
import { ReasonsList } from './ReasonsList'
import { hiddenObjectText, type PanelTab } from './FindingGrid'

const RAW_LIMIT = 150_000

const KV = ({ label, children }: { label: string; children: ReactNode }) => (
  <>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </>
)

const label = (k: string) => k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
const rwx = (m: any) => (m ? `${m.readable ? 'r' : '-'}${m.writable ? 'w' : '-'}${m.executable ? 'x' : '-'}` : '')
const maskString = (mask: any) => (mask ? `${rwx(mask.user)}${rwx(mask.group)}${rwx(mask.world)}` : '')

const HANDLED = new Set(['type', 'path', 'exists', 'extension', 'magic_header', 'hashes', 'first_bytes', 'file_times', 'size', 'unpack_source', 'content', 'permissions', 'line', 'line_index', 'mode'])

function ObjectTab({ d }: { d: FindingDetail }) {
  const s: any = d.subject
  const row = d.row
  const times = s.file_times ?? {}
  const hashes = s.hashes ?? {}
  const perms = s.permissions
  const others = Object.entries(s).filter(([k, v]) => !HANDLED.has(k) && ['string', 'number', 'boolean'].includes(typeof v))
  return (
    <>
      <section className="dsection">
        <h3 className="h2">Object</h3>
        <dl className="kv">
          {row.path ? (
            <KV label="Path">
              <CopyValue value={row.path} label="path" mono />
            </KV>
          ) : (
            row.dir && (
              <KV label="Found in">
                <CopyValue value={row.dir} label="location" mono />
              </KV>
            )
          )}
          {d.localPath && (
            <KV label="On this workstation">
              <CopyValue value={d.localPath} label="local path" mono />
              <div className="field__help">Derived from this scan’s original-location mapping.</div>
            </KV>
          )}
          {row.archive && (
            <KV label="Archive">
              {row.archive.map((a, k) => (
                <span key={k}>
                  {k > 0 && ' › '}
                  <EvidenceText value={a} />
                </span>
              ))}
            </KV>
          )}
          <KV label="Type">{[s.type, s.magic_header && s.magic_header !== 'UNKNOWN' ? s.magic_header : null].filter(Boolean).join(' · ') || '–'}</KV>
          {s.extension && (
            <KV label="Extension">
              <EvidenceText value={String(s.extension)} />
            </KV>
          )}
          {typeof s.size === 'number' && (
            <KV label="Size">
              <span className="num">
                {formatBytes(s.size)} ({formatCount(s.size)} bytes)
              </span>
            </KV>
          )}
          {s.exists && <KV label="Exists">{s.exists}</KV>}
          {typeof s.line_index === 'number' && <KV label="Line number">{s.line_index}</KV>}
          {typeof s.line === 'string' && (
            <KV label="Line">
              <CopyValue value={s.line} label="line" mono />
            </KV>
          )}
          {others.map(([k, v]) => (
            <KV key={k} label={label(k)}>
              <EvidenceText value={String(v)} />
            </KV>
          ))}
        </dl>
      </section>
      {(hashes.md5 || hashes.sha1 || hashes.sha256) && (
        <section className="dsection">
          <h3 className="h2">Hashes</h3>
          <dl className="kv">
            {(['md5', 'sha1', 'sha256'] as const).map((h) => hashes[h] && <KV key={h} label={h.toUpperCase()}><CopyValue value={hashes[h]} label={h.toUpperCase()} mono /></KV>)}
          </dl>
        </section>
      )}
      {(times.modified || times.created || perms) && (
        <section className="dsection">
          <h3 className="h2">File times and permissions</h3>
          <dl className="kv">
            {(['modified', 'accessed', 'changed', 'created'] as const).map((k) => times[k] && <KV key={k} label={k[0].toUpperCase() + k.slice(1)}><span className="num">{formatDateTimeZone(times[k])}</span></KV>)}
            {perms?.owner && (
              <KV label="Owner">
                <EvidenceText value={[perms.owner, perms.group].filter(Boolean).join(' : ')} />
              </KV>
            )}
            {perms?.mask && <KV label="Mode"><span className="mono">{maskString(perms.mask)}</span></KV>}
          </dl>
        </section>
      )}
    </>
  )
}

function ContextTab({ d }: { d: FindingDetail }) {
  const meta: any = d.meta
  const content: any = (d.subject as any).content
  const first = content?.elements?.[0]?.data
  return (
    <>
      <section className="dsection">
        <h3 className="h2">Scan information</h3>
        <dl className="kv">
          <KV label="Module">{d.row.module}</KV>
          <KV label="Reported"><span className="num">{formatDateTimeZone(meta.time)}</span></KV>
          {meta.hostname && (
            <KV label="Source host">
              <EvidenceText value={String(meta.hostname)} />
            </KV>
          )}
          {meta.scan_id && <KV label="Scan ID"><span className="mono">{meta.scan_id}</span></KV>}
          {Object.entries(d.extra).filter(([, v]) => typeof v === 'string').map(([k, v]) => <KV key={k} label={label(k)}><EvidenceText value={String(v)} /></KV>)}
        </dl>
      </section>
      {d.related.length > 0 && (
        <section className="dsection">
          <h3 className="h2">Related objects</h3>
          {d.related.map((r, k) => (
            <div key={k} style={{ marginBottom: 8 }}>
              {r.path ? <CopyValue value={r.path} label="related path" mono /> : <span className="muted">{r.type ?? 'object'}</span>}
              <div className="meta">{[r.type, r.relations.join(', '), r.exists ? `exists: ${r.exists}` : ''].filter(Boolean).join(' · ')}</div>
            </div>
          ))}
        </section>
      )}
      {first && typeof first.data === 'string' && (
        <section className="dsection">
          <h3 className="h2">Content excerpt</h3>
          <div className="meta" style={{ marginBottom: 4 }}>
            {content.type ?? 'content'} · {first.encoding ?? 'plain'} · {typeof content.length === 'number' ? `${formatBytes(content.length)} total` : ''}
          </div>
          <pre className="rawjson">
            <EvidenceText value={first.data.slice(0, 2000)} keepLayout />
          </pre>
        </section>
      )}
    </>
  )
}

function RawTab({ runId, seq }: { runId: string; seq: number }) {
  const r = useAsync(() => window.lab.raw(runId, seq), [runId, seq])
  if (r.error) return <p className="status status--err">{r.error}</p>
  if (!r.data) return <p className="muted">Loading…</p>
  const cut = r.data.length > RAW_LIMIT
  const shown = cut ? r.data.slice(0, RAW_LIMIT) : r.data
  const hidden = hasHidden(shown, { keepLayout: true })
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span className="meta">
          {cut ? `Showing the first ${formatCount(RAW_LIMIT)} of ${formatCount(r.data.length)} characters. Copy includes everything.` : 'Complete original record.'}
          {hidden && ' Characters that are not visible or that change the reading direction are shown as JSON escapes (\\u202e); Copy JSON copies the record as it is.'}
        </span>
        <span style={{ marginLeft: 'auto' }}>
          <CopyButton text={r.data} label="Copy JSON" />
        </span>
      </div>
      <pre className="rawjson">{visibleJson(shown) + (cut ? '\n…' : '')}</pre>
    </>
  )
}

interface Props {
  runId: string
  seq: number
  /** Revision of the reader's decisions: the finding is read again when it changes, so the mark and the notes are current. */
  rev: number
  tab: PanelTab
  onTab(t: PanelTab): void
  mode: 'side' | 'drawer'
  onClose(): void
  /** Marks the finding relevant (true) or takes the mark off (false). The key is the finding's identity as the panel read it. */
  onRelevant(on: boolean, key?: string): void
  /** The rule behind a reason (its key): list its findings, deactivate it, or activate it again. */
  onRule?(key: string, action: 'show' | 'off' | 'on'): void
  style?: React.CSSProperties
}

export function FindingPanel({ runId, seq, rev, tab, onTab, mode, onClose, onRelevant, onRule, style }: Props) {
  const d = useAsync(() => window.lab.finding(runId, seq), [runId, seq, rev])
  const detail = d.data && d.data.row.seq === seq ? d.data : undefined
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    if (mode !== 'drawer') return
    const opener = document.activeElement as HTMLElement | null
    ref.current?.querySelector<HTMLElement>('button')?.focus()
    return () => opener?.focus?.()
  }, [mode])

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      // In a field (Search reasons, the note) Escape leaves the field first; the next one closes the details. A note is saved as it is
      // left. A search field that holds text is emptied by the field itself.
      const field = e.target as HTMLElement
      if (field.matches('input, textarea, select')) {
        if (!(field instanceof HTMLInputElement && field.type === 'search' && field.value)) ref.current?.focus()
        return
      }
      onClose()
    } else if (mode === 'drawer' && e.key === 'Tab') {
      const f = [...(ref.current?.querySelectorAll<HTMLElement>('button, a[href], input, textarea, select, [tabindex="0"]') ?? [])].filter((el) => !el.hasAttribute('disabled'))
      if (!f.length) return
      if (e.shiftKey && document.activeElement === f[0]) {
        e.preventDefault()
        f[f.length - 1].focus()
      } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) {
        e.preventDefault()
        f[0].focus()
      }
    }
  }

  const row = detail?.row
  return (
    <>
      {mode === 'drawer' && <div className="scrim" onClick={onClose} />}
      {/* tabIndex -1: a click or a drag over its text (to select it) leaves the focus in the panel, so Escape still closes it. */}
      <aside ref={ref} tabIndex={-1} className={`dpanel ${mode === 'drawer' ? 'dpanel--drawer' : ''}`} style={style} role={mode === 'drawer' ? 'dialog' : 'complementary'} aria-modal={mode === 'drawer' || undefined} aria-label="Finding details" onKeyDown={onKey}>
        <div className="dpanel__head">
          <div className="dpanel__top">
            {mode === 'drawer' && (
              <Button size="sm" icon={ArrowLeft} onClick={onClose}>
                Back to findings
              </Button>
            )}
            {/* What THOR says about the finding: tags, nothing to click. */}
            <span className="dpanel__tags">
              {row && (
                <span title="THOR’s level for this finding">
                  <SeverityBadge severity={row.severity} />
                </span>
              )}
              {row?.score !== undefined && (
                <span className="badge num" title="THOR’s score for this finding">
                  Score {row.score}
                </span>
              )}
            </span>
            {/* What can be done with it: buttons, drawn as buttons, apart from the tags. */}
            <span className="dpanel__actions">
              {row && (
                <Button size="sm" onClick={() => onTab('reasons')} title="Show the reasons of this finding" aria-label={`${formatCount(row.reasonCount)} ${row.reasonCount === 1 ? 'reason' : 'reasons'}. Show reasons`}>
                  {formatCount(row.reasonCount)} {row.reasonCount === 1 ? 'reason' : 'reasons'}
                </Button>
              )}
              {row && (
                <Button
                  size="sm"
                  icon={Star}
                  className={`relbtn${row.relevant ? ' relbtn--on' : ''}`}
                  aria-label={row.relevant ? 'Relevant. Take the mark off' : undefined}
                  title={row.relevant ? 'Relevant: listed first, and no filter hides it. Click to take the mark off (M in the list).' : 'Mark this finding as relevant: it is then listed first, and no filter hides it (M in the list).'}
                  onClick={() => onRelevant(!row.relevant, detail?.recordKey)}
                >
                  {row.relevant ? 'Relevant' : 'Mark relevant'}
                </Button>
              )}
              {row?.path && <CopyButton text={row.path} label="Copy path" />}
              {mode === 'side' && <Button variant="ghost" size="sm" iconOnly icon={X} aria-label="Close details" onClick={onClose} />}
            </span>
          </div>
          <div className="dpanel__title">{row ? <EvidenceText value={row.name} /> : d.error ? 'Could not load this finding' : 'Loading…'}</div>
          {row && (
            <div className="dpanel__sub">
              <EvidenceText value={row.message} /> · {row.module}
            </div>
          )}
          {row && hiddenObjectText(row) && (
            <p className="dpanel__note dpanel__note--issue">
              <Ic as={Pilcrow} size={14} />
              <span>
                {hiddenObjectText(row)}
                {row.path && ' Copy path copies the path as it is stored, hidden characters included.'}
              </span>
            </p>
          )}
          {!!detail?.issues.length && (
            <div className="dpanel__note dpanel__note--issue">
              <Ic as={CircleAlert} size={14} />
              <div>
                <strong>THOR reported {detail.issues.length === 1 ? 'an issue' : `${detail.issues.length} issues`} for this finding</strong>
                <ul className="dpanel__issues">
                  {detail.issues.map((i, k) => {
                    const t = describeIssue(i)
                    return (
                      <li key={k}>
                        <EvidenceText value={t.summary} />
                        {t.thor && (
                          <>
                            {' (THOR: '}
                            <EvidenceText value={t.thor} />)
                          </>
                        )}
                        . {t.effect}
                        {i.affected && (
                          <span className="mono">
                            {' '}
                            <EvidenceText value={i.affected} />
                          </span>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            </div>
          )}
          {row?.relevant && (
            <p className="dpanel__note dpanel__note--mark">
              <Ic as={Star} size={14} />
              <span>
                You marked this finding relevant on {formatDateTimeZone(row.relevant.at)}. That is your own note: THOR’s rating (
                {row.severity}
                {row.score !== undefined ? `, score ${row.score}` : ''}) is unchanged.
                {!!row.relevant.excludedBy && ` It contains the text of ${hidingFilters(row.relevant.excludedBy)} and stays visible because it is relevant.`}
                {row.relevant.rulesOff && ' The matches of every rule that matched it are hidden; it stays visible because it is relevant.'}
              </span>
            </p>
          )}
          {!!detail?.hiddenBy && (
            <p className="dpanel__note dpanel__note--hidden">
              <Ic as={EyeOff} size={14} />
              <span>
                {detail.hiddenBy === 1 ? 'A filter hides' : `${detail.hiddenBy} filters hide`} this finding in the normal list (you can still read it here). Mark it relevant to keep it in the list.
              </span>
            </p>
          )}
          {detail?.hiddenByRules && (
            <p className="dpanel__note dpanel__note--hidden">
              <Ic as={EyeOff} size={14} />
              <span>The matches of every rule that matched this finding are hidden, so it is not in the normal list (you can still read it here). Show the matches of one of them under Reasons, or mark it relevant to keep it in the list.</span>
            </p>
          )}
          {d.error && <p className="status status--err">{d.error}</p>}
          {/* Beside the list the focus stays in the list (so the arrows go on working): which finding is open is said instead. */}
          {mode === 'side' && (
            <span className="sr-only dpanel__said" role="status">
              {row ? `Details of ${visibleText(row.name)} open beside the list. Escape closes them.` : ''}
            </span>
          )}
        </div>
        <div className="dpanel__tabs">
          <Tabs<PanelTab>
            label="Finding sections"
            idPrefix="fp"
            value={tab}
            onChange={onTab}
            items={[
              { key: 'object', label: 'Object' },
              { key: 'reasons', label: 'Reasons', count: row?.reasonCount },
              { key: 'context', label: 'Context' },
              { key: 'notes', label: 'Analyst note' },
              { key: 'raw', label: 'Raw JSON' }
            ]}
          />
        </div>
        <div className="dpanel__body" role="tabpanel" id={`fp-panel-${tab}`} aria-labelledby={`fp-tab-${tab}`} tabIndex={0}>
          {!detail ? (
            d.error ? null : <p className="muted">Loading…</p>
          ) : tab === 'object' ? (
            <ObjectTab d={detail} />
          ) : tab === 'reasons' ? (
            <ReasonsList runId={runId} seq={seq} total={detail.row.reasonCount} rev={rev} onRule={onRule} />
          ) : tab === 'notes' ? (
            <NoteEditor key={`${runId}:${seq}`} runId={runId} seq={seq} />
          ) : tab === 'context' ? (
            <ContextTab d={detail} />
          ) : (
            <RawTab runId={runId} seq={seq} />
          )}
        </div>
      </aside>
    </>
  )
}
