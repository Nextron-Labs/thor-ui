import { FolderOpen } from 'lucide-react'
import { formatShortDateTime } from '../../../shared/format'
import { modeName, rewritesHostname, scanModeOf } from '../../../shared/mode'
import type { RunSummary } from '../../../shared/types'
import { useAsync } from '../../lib/useAsync'
import { Button } from '../../ui/Button'
import { CopyButton, CopyValue } from '../../ui/CopyButton'

export function ConfigTab({ run }: { run: RunSummary }) {
  const c = run.config
  const cmd = useAsync(() => window.lab.command(c.id), [c.id])
  const reduces = !!c.fileSizeLimit || c.excludePaths.length > 0
  return (
    <div className="tabscroll">
      <div className="tabcols">
        <section>
          <h2 className="h2" style={{ marginBottom: 8 }}>
            Evidence
          </h2>
          <dl className="kv">
            <dt>{rewritesHostname(c) ? 'Source host name' : 'Scan name'}</dt>
            <dd>
              {c.sourceHostname}
              {!rewritesHostname(c) && <div className="meta">Only used by this application. THOR’s results carry the name of the computer it ran on.</div>}
            </dd>
            <dt>Evidence directories</dt>
            <dd style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {c.roots.map((r) => (
                <CopyValue key={r.path} value={r.path} label="evidence directory" mono />
              ))}
            </dd>
            <dt>Original locations</dt>
            <dd>
              {c.mappings.length === 0 ? (
                <span className="muted">None. Paths are shown as they appear on this workstation.</span>
              ) : (
                c.mappings.map((m, i) => (
                  <div key={i} className="mono" style={{ userSelect: 'text' }}>
                    {m.original} ← {m.current}
                  </div>
                ))
              )}
            </dd>
            <dt>Source operating system</dt>
            <dd>{c.targetOs === 'auto' ? 'Detected automatically' : c.targetOs}</dd>
          </dl>
        </section>
        <section>
          <h2 className="h2" style={{ marginBottom: 8 }}>
            Scan settings
          </h2>
          <dl className="kv">
            <dt>Scan mode</dt>
            <dd>
              {modeName(scanModeOf(c))}
              {scanModeOf(c) === 'filescan' && <div className="meta">The file scan module with the settings of lab mode; this license does not include lab mode itself.</div>}
            </dd>
            <dt>Threads</dt>
            <dd>
              <span className="num">{c.threads}</span>{' '}
              <span className="muted">{c.threadsAuto === true ? '(from the CPU budget when the scan was created)' : c.threadsAuto === false ? '(chosen for this scan)' : ''}</span>
            </dd>
            <dt>CPU limit at start</dt>
            <dd className="num">{run.launch?.cpuLimit !== undefined ? `${run.launch.cpuLimit}% of this computer` : '–'}</dd>
            <dt>File size limit</dt>
            <dd>{c.fileSizeLimit ? `${c.fileSizeLimit} (files above this are skipped, which reduces coverage)` : '200MB (the default of the deep scan)'}</dd>
            <dt>Excluded paths</dt>
            <dd>
              {c.excludePaths.length === 0 ? (
                <span className="muted">None</span>
              ) : (
                <>
                  {c.excludePaths.map((e) => (
                    <div key={e} className="mono" style={{ userSelect: 'text' }}>
                      {e}
                    </div>
                  ))}
                  <div className="meta">Excluded paths reduce coverage.</div>
                </>
              )}
            </dd>
            <dt>Audit trail</dt>
            <dd>{c.auditTrail ? 'Written' : 'Not written'}</dd>
            <dt>Created</dt>
            <dd className="num">{formatShortDateTime(c.createdAt)}</dd>
            <dt>Run ID</dt>
            <dd className="mono">{c.id}</dd>
          </dl>
          {reduces && <p className="meta" style={{ marginTop: 8 }}>This scan uses settings that reduce coverage.</p>}
        </section>
        <section>
          <h2 className="h2" style={{ marginBottom: 8 }}>
            Results folder
          </h2>
          <div className="valuebox">
            <span className="valuebox__text mono">{c.outputDir}</span>
            <CopyButton text={c.outputDir} label="Copy results folder" />
            <Button size="sm" icon={FolderOpen} onClick={() => window.lab.open(c.id, 'folder')}>
              Open
            </Button>
          </div>
        </section>
        <section>
          <h2 className="h2" style={{ marginBottom: 8 }}>
            Effective command
          </h2>
          <div className="codeblock">
            {cmd.data ?? (cmd.error ? cmd.error : 'Loading…')}
            {cmd.data && <CopyButton className="copy" text={cmd.data} label="Copy command" />}
          </div>
          <p className="meta" style={{ marginTop: 6 }}>
            Shown without secrets, so the scan can be reproduced.
          </p>
        </section>
      </div>
    </div>
  )
}
