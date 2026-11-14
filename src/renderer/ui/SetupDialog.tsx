import { CircleAlert, CircleCheck, ExternalLink, FolderOpen, LoaderCircle, RotateCcw, Upload } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { versionWarning } from '../../shared/version'
import { cleanError } from '../lib/hooks'
import { useLab, useLicenseView } from '../lib/store'
import { Button } from './Button'
import { Ic } from './Ic'
import { LicenseFirst } from './LicenseFirst'
import { DownloadedLine, DownloadOptions, LicenseOriginNote, PortalSetup } from './PortalSetup'

function Step({ n, state, title, children }: { n: number; state: 'done' | 'todo' | 'busy' | 'problem'; title: string; children: ReactNode }) {
  return (
    <li className={`setupstep setupstep--${state}`}>
      <span className="setupstep__mark" aria-hidden="true">
        {state === 'done' ? <Ic as={CircleCheck} size={20} /> : state === 'busy' ? <Ic as={LoaderCircle} size={20} className="spinner" /> : state === 'problem' ? <Ic as={CircleAlert} size={20} /> : n}
      </span>
      <div className="setupstep__body">
        <h3 className="setupstep__title">{title}</h3>
        {children}
      </div>
    </li>
  )
}

/**
 * First start: where the THOR program is, and a license for this workstation. THOR is not bundled, and a license is issued for one
 * host name, so both have to be provided before the first scan. THOR Lite's free license is enough to scan folders; a Forensic Lab
 * license adds lab mode. Shown until both are in place (or put off with
 * "Set up later"; Settings has the same controls).
 */
export function SetupDialog({ onClose }: { onClose: () => void }) {
  const lab = useLab()
  const { settings, scanner, license } = lab
  const view = useLicenseView()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  // A download runs in one of them; while it does, the dialog stays open (its progress is shown here).
  const [portalBusy, setPortalBusy] = useState(false)
  const [fileBusy, setFileBusy] = useState(false)
  const downloading = portalBusy || fileBusy
  const primary = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const folderOk = !!scanner?.ok
  const files = scanner?.licenseFiles ?? []
  const licenseOk = license.status === 'ok'
  const checking = folderOk && (license.status === 'checking' || license.status === 'unknown')
  const host = scanner?.workstationHostname ?? ''
  const vwarn = folderOk ? versionWarning(scanner?.version, scanner?.lite ? 'THOR Lite' : 'THOR') : undefined

  // As soon as the folder works, find out whether THOR accepts a license for this workstation.
  useEffect(() => {
    if (folderOk) void lab.ensureLicense()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderOk, scanner?.binary])
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    ;(primary.current ?? dialog.current)?.focus()
    return () => opener?.focus?.()
  }, [])
  // A part of the dialog can go away with the keyboard focus in it: the download for a license file takes its buttons along when the
  // THOR folder starts to work. The focus would then be on the page behind, where Escape and Tab do nothing for the dialog.
  useEffect(() => {
    const at = document.activeElement
    if (!at || at === document.body) (primary.current ?? dialog.current)?.focus()
  })

  const choose = async () => {
    setError(undefined)
    const dir = await window.lab.pickFolder('Choose the folder that contains THOR')
    if (!dir) return
    setBusy(true)
    try {
      await lab.saveSettings({ ...settings, thorDir: dir })
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }
  const importLicense = async () => {
    setError(undefined)
    setBusy(true)
    try {
      const r = await lab.importLicense()
      if (r.error) setError(r.error)
    } finally {
      setBusy(false)
    }
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      if (!downloading) onClose()
    }
    if (e.key === 'Tab') {
      const f = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled])')]
      const [first, last] = [f[0], f[f.length - 1]]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  const licenseState = !folderOk ? 'todo' : checking || busy ? 'busy' : licenseOk ? 'done' : 'problem'
  const ready = folderOk && licenseOk

  return (
    <>
      <div className="scrim scrim--dialog" />
      <div ref={dialog} tabIndex={-1} className="dialog dialog--setup" role="dialog" aria-modal="true" aria-labelledby="setup-title" aria-describedby="setup-body" onKeyDown={onKey}>
        <h2 className="dialog__title" id="setup-title">
          Set up THOR
        </h2>
        <p className="muted" id="setup-body">
          THOR UI runs the THOR scanner. It needs the folder that contains the THOR program and a license for this workstation: a Forensic Lab license for lab mode, or THOR Lite’s free license (folders are then scanned in file scan mode). With a Customer Portal API key, both can be fetched for you; otherwise choose a folder you already have.
        </p>
        {!ready && <DownloadOptions needsProgram={!folderOk} />}
        {!ready && (
          <section className="setupquick" aria-labelledby="setup-quick">
            <h3 className="setupstep__title" id="setup-quick">
              {folderOk ? 'Get the license from the Customer Portal' : 'Get THOR and a license from the Customer Portal'}
            </h3>
            <PortalSetup needsProgram={!folderOk} onBusy={setPortalBusy} />
          </section>
        )}
        <ol className="setupsteps">
          <Step n={1} title="THOR program folder" state={folderOk ? (vwarn ? 'problem' : 'done') : scanner && !scanner.ok && settings.thorDir ? 'problem' : busy ? 'busy' : 'todo'}>
            {folderOk ? (
              <>
                <p>
                  {scanner?.lite ? 'THOR Lite' : 'THOR'} {scanner?.version} {vwarn ? 'was found' : 'is ready'}{scanner?.platform ? ` (${scanner.platform})` : ''}.
                </p>
                {vwarn && (
                  <p>
                    <strong>{vwarn.title}.</strong> {vwarn.text}
                  </p>
                )}
              </>
            ) : (
              <p>{settings.thorDir && scanner?.error ? scanner.error : 'Choose the folder that holds the THOR executable, its signatures and, usually, your license.'}</p>
            )}
            {settings.thorDir && <p className="mono setupstep__path">{settings.thorDir}</p>}
            {scanner?.download && <DownloadedLine download={scanner.download} />}
            <div className="setupstep__actions">
              <Button ref={folderOk ? undefined : primary} variant={folderOk ? 'secondary' : 'primary'} size="sm" icon={FolderOpen} disabled={busy} onClick={choose}>
                {folderOk ? 'Change folder…' : 'Choose folder…'}
              </Button>
              {settings.thorDir && (
                <Button variant="ghost" size="sm" icon={ExternalLink} onClick={() => window.lab.openThorFolder()}>
                  Open folder
                </Button>
              )}
            </div>
          </Step>
          <Step n={2} title="License" state={licenseState}>
            {folderOk && lab.pendingLicense?.result && <p className={lab.pendingLicense.result.tone === 'error' ? 'status status--err' : 'meta'}>{lab.pendingLicense.result.text}</p>}
            {!folderOk ? (
              <>
                <p className="muted">Choose the THOR folder first; if it already holds a license for this workstation, nothing more is needed. Without a THOR folder, choose a license file and download THOR for it.</p>
                <LicenseFirst onBusy={setFileBusy} />
              </>
            ) : checking ? (
              <p>
                {files.length > 0 ? `Found ${files.join(', ')}. ` : ''}Checking the license with THOR…
              </p>
            ) : licenseOk ? (
              <>
                <p>THOR accepted the license for this workstation{host ? ` (${host})` : ''}.</p>
                <LicenseOriginNote />
                {view.mode === 'lab' && <p className="meta">It includes Forensic Lab mode.</p>}
                {view.mode === 'filescan' && <p className="meta">{view.lite ? 'THOR Lite' : 'This license'} does not include Forensic Lab mode: scans run in file scan mode, one at a time.</p>}
              </>
            ) : license.problems.length > 0 ? (
              <>
                <p>THOR could not complete its license check, so the license could not be confirmed. It reported the following, none of it about the license:</p>
                <ul className="meta setupstep__list">
                  {license.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
                <Button ref={primary} variant="primary" size="sm" icon={RotateCcw} disabled={busy} onClick={() => lab.ensureLicense(true)}>
                  Check again
                </Button>
              </>
            ) : (
              <>
                <p>
                  {files.length === 0 ? 'No license file was found in the THOR folder.' : 'THOR did not accept the license in the THOR folder.'} A license is issued for one host name{host ? <>; this workstation is called <strong>{host}</strong></> : ''}.
                </p>
                {license.rejected.length > 0 && (
                  <ul className="meta setupstep__list">
                    {license.rejected.map((l) => (
                      <li key={l.path}>
                        <span className="mono">{l.path.split(/[\\/]/).pop()}</span>: {l.reason ?? 'rejected'}
                        {l.expires ? ` (expires ${l.expires})` : ''}
                      </li>
                    ))}
                  </ul>
                )}
                <Button ref={primary} variant="primary" size="sm" icon={Upload} disabled={busy} onClick={importLicense}>
                  Import license…
                </Button>
              </>
            )}
          </Step>
        </ol>
        {error && (
          <p className="status status--err" role="alert">
            <Ic as={CircleAlert} />
            {error}
          </p>
        )}
        <div className="dialog__actions">
          <Button disabled={downloading} onClick={onClose}>
            {ready ? 'Close' : 'Set up later'}
          </Button>
          {ready && (
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          )}
        </div>
      </div>
    </>
  )
}
