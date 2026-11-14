import { FolderOpen } from 'lucide-react'
import { showFlags } from '../../../shared/customFlags'
import { formatShortDateTime } from '../../../shared/format'
import { modeName, rewritesHostname, scanModeOf } from '../../../shared/mode'
import { WITHOUT_SUBFOLDERS } from '../../../shared/scanForm'
import { describeSizeLimit, SIZE_LIMIT_COVERAGE, type SizeLimitInfo } from '../../../shared/sizelimit'
import type { RunSummary } from '../../../shared/types'
import { useAsync } from '../../lib/useAsync'
import { useLab } from '../../lib/store'
import { Button } from '../../ui/Button'
import { CopyButton, CopyValue } from '../../ui/CopyButton'

/** The limit, where it comes from, and what it does and does not apply to: it is not "files above this are skipped". */
function SizeLimitValue({ limit }: { limit: SizeLimitInfo }) {
  if (limit.source === 'none') {
    return (
      <>
        {limit.label}
        <div className="meta">THOR reads files of any size, which can use a lot of memory.</div>
      </>
    )
  }
  return (
    <>
      <span className="num">{limit.label}</span> <span className="muted">{limit.source === 'default' ? '(the default of the deep scan)' : '(chosen for this scan)'}</span>
      <div className="meta">THOR does not scan the content of larger files. Their names and paths are still checked.</div>
      <details className="coverage">
        <summary>What the limit covers</summary>
        {Object.values(SIZE_LIMIT_COVERAGE).map((group) => (
          <div key={group.title}>
            <div className="coverage__title">{group.title}</div>
            <ul className="coverage__list">
              {group.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        ))}
      </details>
    </>
  )
}

export function ConfigTab({ run }: { run: RunSummary }) {
  const c = run.config
  // Asked again when the state changes: a queued scan has a preview; once it has started, the command THOR was given (audit L-54).
  const cmd = useAsync(() => window.lab.command(c.id), [c.id, run.state])
  // On Windows a form for PowerShell too: the one above is for the Command Prompt, and PowerShell runs $(…) in a path in it (audit L-16).
  const windows = /^win32/.test(useLab().capabilities.platform)
  const ps = useAsync(() => (windows ? window.lab.command(c.id, 'powershell') : Promise.resolve(undefined)), [c.id, run.state, windows])
  const sizeLimit = describeSizeLimit(c.fileSizeLimit)
  const reduces = sizeLimit.reduces || c.excludePaths.length > 0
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
                <div key={r.path}>
                  <CopyValue value={r.path} label="evidence directory" mono />
                  {r.withoutSubfolders && <div className="meta">{WITHOUT_SUBFOLDERS} (THOR’s <span className="mono">:NOWALK</span>).</div>}
                </div>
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
              <span className="muted">{c.threadsAuto === true ? (c.threadsShared ? `(its share of the CPU budget: ${c.threadsShared} scans ran together when it started)` : '(the CPU budget when it started)') : c.threadsAuto === false ? '(chosen for this scan)' : ''}</span>
            </dd>
            <dt>CPU limit at start</dt>
            <dd className="num">{run.launch?.cpuLimit !== undefined ? `${run.launch.cpuLimit}% of this computer` : '–'}</dd>
            <dt>File size limit</dt>
            <dd>
              <SizeLimitValue limit={sizeLimit} />
            </dd>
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
            {c.customFlags && c.customFlags.length > 0 && (
              <>
                <dt>Custom flags</dt>
                <dd>
                  <div className="mono" style={{ userSelect: 'text', overflowWrap: 'anywhere' }}>
                    {showFlags(c.customFlags)}
                  </div>
                  <div className="meta">Added at the end of the command from Settings → Advanced when the scan was created.</div>
                </dd>
              </>
            )}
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
            Shown without secrets, so the scan can be reproduced.{windows ? ' This is the command for the Command Prompt.' : ''}
          </p>
          {windows && ps.data && (
            <>
              <div className="codeblock" style={{ marginTop: 8 }}>
                {ps.data}
                <CopyButton className="copy" text={ps.data} label="Copy command for PowerShell" />
              </div>
              <p className="meta" style={{ marginTop: 6 }}>
                The same command for PowerShell: every argument is a literal string, so a $ or ( ) in a path stays as it is.
              </p>
            </>
          )}
        </section>
      </div>
    </div>
  )
}
