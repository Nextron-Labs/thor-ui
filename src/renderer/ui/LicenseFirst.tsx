import { CircleAlert, Download, Upload } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { SetupProgress } from '../../shared/types'
import { cleanError } from '../lib/hooks'
import { useLab } from '../lib/store'
import { Button } from './Button'
import { Ic } from './Ic'
import { SetupProgressView } from './PortalSetup'

const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p

/**
 * A license file comes first. Without a THOR folder, THOR can be downloaded for that license: the update server hands out the
 * edition the license is valid for. A THOR folder that already exists can be used instead (it may hold its own configuration and
 * rules); the license is then copied into it.
 */
export function LicenseFirst({ onBusy }: { onBusy?: (busy: boolean) => void }) {
  const lab = useLab()
  const [file, setFile] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<SetupProgress>()
  const [error, setError] = useState<string>()

  useEffect(() => onBusy?.(busy), [busy, onBusy])
  useEffect(() => window.lab.onSetupProgress(setProgress), [])

  // The user chose a THOR folder after choosing the license: put the license there.
  const folderReady = !!lab.scanner?.ok
  useEffect(() => {
    if (!file || !folderReady) return
    window.lab
      .importLicense(file)
      .then(() => lab.ensureLicense(true))
      .catch((e) => setError(cleanError(e)))
      .finally(() => setFile(undefined))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, folderReady])

  const choose = async () => {
    setError(undefined)
    const f = await window.lab.pickLicense()
    if (f) setFile(f)
  }
  const download = async () => {
    if (!file) return
    setError(undefined)
    setProgress(undefined)
    setBusy(true)
    try {
      await lab.downloadForLicense(file)
      setFile(undefined)
    } catch (e) {
      setError(/abort/i.test(cleanError(e)) ? 'Cancelled.' : cleanError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="portalsetup">
      {busy ? (
        <>
          <SetupProgressView progress={progress} />
          <Button size="sm" onClick={() => window.lab.setupCancel()}>
            Cancel
          </Button>
        </>
      ) : file ? (
        <>
          <p>
            License: <span className="mono">{fileName(file)}</span>
          </p>
          <div className="portalsetup__row">
            <Button variant="primary" size="sm" icon={Download} onClick={download}>
              Download THOR for this license
            </Button>
            <Button variant="ghost" size="sm" onClick={choose}>
              Choose another…
            </Button>
          </div>
          <p className="meta">The update server hands out the edition your license is valid for: THOR, otherwise THOR Lite. To use a THOR folder you already have instead, choose that folder; the license is copied into it.</p>
        </>
      ) : (
        <>
          <Button size="sm" icon={Upload} onClick={choose}>
            Choose license file…
          </Button>
          <p className="meta">Have a license file but no THOR? Choose it, then download THOR for it.</p>
        </>
      )}
      {error && (
        <p className="status status--err" role="alert" style={{ whiteSpace: 'pre-line' }}>
          <Ic as={CircleAlert} />
          {error}
        </p>
      )}
    </div>
  )
}
