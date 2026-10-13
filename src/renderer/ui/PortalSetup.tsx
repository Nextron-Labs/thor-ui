import { CircleAlert, KeyRound, Search } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import type { DownloadRecord, PortalLookup, SetupPick, SetupProgress } from '../../shared/types'
import { formatBytes, formatShortDateTime } from '../../shared/format'
import { cleanError } from '../lib/hooks'
import { useLab } from '../lib/store'
import { BreakablePath } from './BreakablePath'
import { Button } from './Button'
import { Checkbox } from './Field'
import { Ic } from './Ic'
import { ActivityBar } from './Progress'

export const phaseText = (p: SetupProgress | undefined) => {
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

  useEffect(() => onBusy?.(busy), [busy, onBusy])
  useEffect(() => window.lab.onSetupProgress(setProgress), [])

  const look = async () => {
    setError(undefined)
    setPhase('looking')
    try {
      const r = await lab.portalLookup(key)
      setFound(r)
      setContractId(r.contracts[0]?.id ?? '')
      if (!r.license && r.contracts.length === 0) {
        setError(`No Forensic Lab license exists for ${r.hostname}, and no active Forensic Lab contract with free licenses was found for this API key.`)
        setPhase('key')
      } else setPhase('choose')
    } catch (e) {
      setError(cleanError(e))
      setPhase('key')
    }
  }
  const run = async () => {
    const pick: SetupPick | undefined = found?.license ? { licenseId: found.license.id } : contractId ? { contractId } : undefined
    if (!pick) return
    setError(undefined)
    setProgress(undefined)
    setPhase('installing')
    try {
      await lab.portalInstall(key, pick)
      setKey('')
    } catch (e) {
      setError(/abort/i.test(cleanError(e)) ? 'Cancelled.' : cleanError(e))
    }
    setFound(undefined)
    setPhase('key')
  }
  const what = needsProgram ? 'license and THOR' : 'license'

  return (
    <div className="portalsetup">
      {phase === 'installing' ? (
        <>
          <SetupProgressView progress={progress} />
          <Button size="sm" onClick={() => window.lab.setupCancel()}>
            Cancel
          </Button>
        </>
      ) : phase === 'choose' && found ? (
        <>
          {found.license ? (
            <p>
              A Forensic Lab license for <strong>{found.hostname}</strong> already exists{found.license.expires ? ` (valid until ${found.license.expires})` : ''}. Downloading it uses no contract capacity.
            </p>
          ) : (
            <fieldset className="portalsetup__contracts">
              <legend>
                Issue a license for <strong>{found.hostname}</strong> on:
              </legend>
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
          )}
          <div className="portalsetup__row">
            <Button variant="primary" size="sm" icon={KeyRound} onClick={run}>
              {found.license ? `Get ${what}` : `Issue and get ${what}`}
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
          <label htmlFor={keyId}>Customer Portal API key</label>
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
            <Button size="sm" icon={Search} loading={phase === 'looking'} disabled={!key.trim() || busy} onClick={look}>
              Look up
            </Button>
          </div>
          <p className="meta">
            From My Settings › API Key in the portal. It is used for this request only and is not saved. The {what} {needsProgram ? 'are' : 'is'} fetched for this workstation’s host name.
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
