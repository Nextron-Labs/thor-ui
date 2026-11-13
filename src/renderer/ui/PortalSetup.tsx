import { CircleAlert, KeyRound } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import type { DownloadRecord, PortalLookup, SetupPick, SetupProgress } from '../../shared/types'
import { formatBytes, formatShortDateTime } from '../../shared/format'
import { cleanError, useReportBusy } from '../lib/hooks'
import { useLab } from '../lib/store'
import { BreakablePath } from './BreakablePath'
import { Button } from './Button'
import { Checkbox } from './Field'
import { Ic } from './Ic'
import { ActivityBar } from './Progress'

export const phaseText = (p: SetupProgress | undefined) => {
  if (p?.phase === 'check') return 'Checking that the update server can be reached…'
  if (p?.phase === 'issue') return 'Issuing a license on your contract… This takes a moment and cannot be cancelled: once the portal has the request, the license is issued.'
  if (!p || p.phase === 'license') return 'Getting the license from the Customer Portal…'
  if (p.phase === 'download') return `Downloading THOR… ${p.done !== undefined ? formatBytes(p.done) : ''}${p.total ? ` of ${formatBytes(p.total)}` : ''}`
  return 'Unpacking THOR…'
}

const CHANNEL_LABEL: Record<string, string> = { techpreview: 'tech preview', development: 'development release', stable: 'stable' }

/** Which download the update server accepted the license for, e.g. "THOR for MacOS 11.0.0-rc.1 (development release)". */
export const describeProgram = (p: Pick<DownloadRecord, 'product' | 'name' | 'version' | 'channel'>) => `${p.name ?? p.product}${p.version ? ` ${p.version}` : ''} (${CHANNEL_LABEL[p.channel] ?? `${p.channel} channel`})`

/** What the folder holds from the app's own download. Kept in the folder, so it is there after a restart too. */
export function DownloadedLine({ download }: { download: DownloadRecord }) {
  return (
    <p className="meta">
      Downloaded {describeProgram(download)}
      {download.at ? `, ${formatShortDateTime(download.at)}` : ''}.
    </p>
  )
}

/**
 * Shown once above the ways to get THOR and a license: the channel THOR comes from (one choice for the portal and for a license
 * file) and where everything is saved.
 */
export function DownloadOptions({ needsProgram }: { needsProgram: boolean }) {
  return (
    <div className="downloadopts">
      {needsProgram && <DevelopmentOption />}
      <SaveLocation needsProgram={needsProgram} />
    </div>
  )
}

/** The user's choice of channel for the THOR download: the tech preview, or its development release (thor-util's `--dev`). */
export function DevelopmentOption() {
  const lab = useLab()
  return (
    <Checkbox
      checked={lab.developmentRelease}
      onChange={lab.setDevelopmentRelease}
      label="Development release"
      help={
        <>
          The development version of the tech preview (<span className="mono nowrap">thor-util --dev</span>). THOR 11 is only there while it is not in the tech preview itself; development builds can be unstable.
        </>
      }
    />
  )
}

/** Before anything is fetched: where it goes, and which channel THOR 11 is taken from. */
export function SaveLocation({ needsProgram }: { needsProgram: boolean }) {
  const { capabilities, settings, developmentRelease } = useLab()
  const where = needsProgram ? capabilities.defaultThorDir : settings.thorDir
  if (!where) return null
  return (
    <p className="meta">
      {needsProgram ? `THOR 11 comes from the update server (${developmentRelease ? 'development release' : 'tech preview'}) and is saved in ` : 'The license is saved in '}
      <BreakablePath className="mono" value={where} />.
    </p>
  )
}

/** The download or unpacking in progress, with its progress bar. */
export function SetupProgressView({ progress }: { progress: SetupProgress | undefined }) {
  return (
    <>
      <p aria-live="polite">{phaseText(progress)}</p>
      <ActivityBar label="Setting up" percent={progress?.phase === 'download' && progress.total ? (100 * (progress.done ?? 0)) / progress.total : undefined} />
    </>
  )
}

/**
 * Gets a Forensic Lab license for this workstation from the Customer Portal with an API key and, when there is no working THOR
 * folder yet, downloads THOR from the update server (which asks for the hash of that license). The key is used for this
 * request only and is never saved.
 */
/** A date without a time (a license ends at midnight UTC). */
const dateOf = (iso: string, utc = false) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', ...(utc ? { timeZone: 'UTC' } : {}) }).format(d)
}

/**
 * What the Customer Portal did about the license, when it was fetched in this session: a new one was issued, one issued earlier in this
 * session was fetched again (its first download of THOR failed), or one already existed. With the file it was saved as.
 */
export function LicenseOriginNote() {
  const { lastSetup, settings } = useLab()
  const l = lastSetup?.license
  if (!l || lastSetup?.thorDir !== settings.thorDir) return null
  const saved = lastSetup.licenseFile ? ` It is saved as ${lastSetup.licenseFile.split(/[\\/]/).pop()}.` : ''
  if (!l.reused) return <p className="meta">A new license was issued for this workstation on your contract and downloaded from the Customer Portal.{saved}</p>
  if (l.issuedHere) return <p className="meta">This is the license issued on your contract earlier in this session, when THOR could not be downloaded. It was downloaded again; no further license was used.{saved}</p>
  const when = [l.issued && `issued ${dateOf(l.issued)}`, l.expires && `valid until ${dateOf(l.expires, true)}`].filter(Boolean).join(', ')
  return (
    <p className="meta">
      The Customer Portal already had a license for this workstation{when ? ` (${when})` : ''}. It was downloaded; no license of your contract was used.{saved}
    </p>
  )
}

/** The API key is used for these requests only and never saved. An existing license is downloaded at once; issuing a new one is up to the user. */
export function PortalSetup({ needsProgram, onBusy }: { needsProgram: boolean; onBusy?: (busy: boolean) => void }) {
  const lab = useLab()
  const [key, setKey] = useState('')
  const [phase, setPhase] = useState<'key' | 'looking' | 'choose' | 'installing'>('key')
  const [found, setFound] = useState<PortalLookup>()
  const [contractId, setContractId] = useState('')
  const [error, setError] = useState<string>()
  const [progress, setProgress] = useState<SetupProgress>()
  const keyId = useId()
  const busy = phase === 'looking' || phase === 'installing'

  useReportBusy(busy, onBusy)
  useEffect(() => window.lab.onSetupProgress(setProgress), [])

  const install = async (pick: SetupPick, lookup: PortalLookup) => {
    setError(undefined)
    // Issuing starts with the check of the update server (when THOR is downloaded too), then the license; neither waits for a first message.
    setProgress('contractId' in pick ? { phase: needsProgram ? 'check' : 'issue' } : undefined)
    setFound(lookup)
    setPhase('installing')
    try {
      await lab.portalInstall(key, pick, 'licenseId' in pick ? lookup.license : undefined)
      setKey('')
    } catch (e) {
      // The main process says "Cancelled." when the person cancelled; anything else is shown as it is (audit L-67).
      setError(cleanError(e))
    }
    setFound(undefined)
    setPhase('key')
  }
  const look = async () => {
    setError(undefined)
    setPhase('looking')
    try {
      const r = await lab.portalLookup(key)
      // A license that was already issued is only downloaded: nothing on the contract is used, so there is nothing to confirm.
      if (r.license) return void (await install({ licenseId: r.license.id }, r))
      if (r.contracts.length === 0) {
        setError(
          `No usable Forensic Lab license exists for ${r.hostname}${r.notes?.length ? ` (${r.notes.join('; ')})` : ''}, and no active Forensic Lab contract with free licenses was found for this API key.`
        )
        setPhase('key')
        return
      }
      setFound(r)
      setContractId(r.contracts[0].id)
      setPhase('choose')
    } catch (e) {
      setError(cleanError(e))
      setPhase('key')
    }
  }
  const what = needsProgram ? 'license and THOR' : 'license'

  return (
    <div className="portalsetup">
      {phase === 'installing' ? (
        <>
          {found?.license &&
            (found.license.issuedHere ? (
              <p>
                The license issued for <strong>{found.hostname}</strong> earlier in this session is downloaded again; no further license of your contract is used.
              </p>
            ) : (
              <p>
                A Forensic Lab license for <strong>{found.hostname}</strong> was already issued{found.license.issued ? ` on ${dateOf(found.license.issued)}` : ''}
                {found.license.expires ? ` and is valid until ${dateOf(found.license.expires, true)}` : ''}. Downloading it; no license of your contract is used.
              </p>
            ))}
          <SetupProgressView progress={progress} />
          {/* The issue call is not cancelled half way: the portal may have issued the license when the answer is dropped (audit M-20). */}
          {progress?.phase !== 'issue' && (
            <Button size="sm" onClick={() => window.lab.setupCancel()}>
              Cancel
            </Button>
          )}
        </>
      ) : phase === 'choose' && found ? (
        <>
          <p>
            No license has been issued for <strong>{found.hostname}</strong> yet.
            {found.notes?.length ? ` (${found.notes.join('; ')}.)` : ''}
          </p>
          <fieldset className="portalsetup__contracts">
            <legend>Issue one on:</legend>
            {found.contracts.map((c) => (
              <label key={c.id} className="check">
                <input type="radio" name="portal-contract" checked={contractId === c.id} onChange={() => setContractId(c.id)} />
                <span>
                  {c.name}
                  {c.number ? ` #${c.number}` : ''}
                  <span className="meta">
                    {' '}
                    · {c.remaining} left{c.expires ? ` · until ${c.expires}` : ''}
                    {c.description ? ` · ${c.description}` : ''}
                  </span>
                </span>
              </label>
            ))}
            <p className="meta">Issuing the license uses one license of the contract.</p>
          </fieldset>
          <div className="portalsetup__row">
            <Button variant="primary" size="sm" icon={KeyRound} disabled={!contractId} onClick={() => install({ contractId }, found)}>
              Issue and get {what}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setFound(undefined)
                setPhase('key')
              }}
            >
              Back
            </Button>
          </div>
        </>
      ) : (
        <>
          <label htmlFor={keyId} className="field__label">Customer Portal API key</label>
          <div className="portalsetup__row">
            <input
              id={keyId}
              className="input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={key}
              disabled={busy}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && key.trim() && look()}
            />
            <Button icon={KeyRound} loading={phase === 'looking'} disabled={!key.trim() || busy} onClick={look}>
              Get {what}
            </Button>
            {phase === 'looking' && (
              <Button size="sm" variant="ghost" onClick={() => window.lab.setupCancel()}>
                Cancel
              </Button>
            )}
          </div>
          <p className="meta">
            From My Settings › API Key in the portal. It is used for these requests only and is not saved. A license that was already issued for this workstation is downloaded; otherwise you choose a contract to issue one on.
          </p>
        </>
      )}
      {error && (
        <p className="status status--err" role="alert">
          <Ic as={CircleAlert} />
          {error}
        </p>
      )}
    </div>
  )
}
