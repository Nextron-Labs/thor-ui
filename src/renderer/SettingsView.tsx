import { useState } from 'react'
import type { LicenseInfo, Settings, ThorInfo } from '../shared/types'

export function SettingsView({ settings, info, onSettings, onRefresh }: { settings: Settings; info: ThorInfo | null; onSettings: (s: Settings) => void; onRefresh: (withLic?: boolean) => Promise<unknown> }) {
  const [licenses, setLicenses] = useState<LicenseInfo[] | null>(null)
  const [usable, setUsable] = useState<boolean | null>(null)
  const [msg, setMsg] = useState<string>()
  const [checking, setChecking] = useState(false)
  const [key, setKey] = useState('')
  const [contracts, setContracts] = useState('')
  const [issueNew, setIssueNew] = useState(false)

  const save = async (s: Settings) => onSettings(await window.lab.setSettings(s))
  const pickThor = async () => {
    const p = await window.lab.pickFolder('THOR folder')
    if (p) {
      await save({ ...settings, thorDir: p })
      await onRefresh(false)
    }
  }
  const pickResults = async () => {
    const p = await window.lab.pickFolder('Results folder')
    if (p) await save({ ...settings, resultsDir: p })
  }
  const check = async () => {
    setChecking(true)
    setMsg(undefined)
    const i = await window.lab.thorInfo(true)
    setLicenses(i.licenses)
    setUsable(!!i.licenseUsable)
    setChecking(false)
  }
  const importLic = async () => {
    const f = await window.lab.pickLicense()
    if (!f) return
    try {
      await window.lab.importLicense(f)
      await check()
    } catch (e: any) {
      setMsg(String(e.message ?? e))
    }
  }
  const portal = async () => {
    setChecking(true)
    setMsg(undefined)
    const r = await window.lab.portalLicense(key, !issueNew, contracts.trim() || undefined)
    setKey('')
    setLicenses(r.licenses)
    setUsable(r.usable)
    setMsg(r.messages.map((m) => `${m.level}: ${m.message}`).join('\n') || undefined)
    setChecking(false)
  }

  return (
    <div>
      <div className="card">
        <h2>THOR</h2>
        <div className="row"><input readOnly value={settings.thorDir} placeholder="THOR package folder" /><button onClick={pickThor}>Choose…</button></div>
        {info?.ok && <div className="ok">{info.version}</div>}
        {info && !info.ok && <div className="err">{info.error}</div>}
        <label className="f">Results folder</label>
        <div className="row"><input readOnly value={settings.resultsDir} /><button onClick={pickResults}>Choose…</button></div>
        <div className="row">
          <label>Max concurrent scans <input type="number" min={1} value={settings.maxConcurrent} onChange={(e) => save({ ...settings, maxConcurrent: Math.max(1, Number(e.target.value)) })} style={{ width: 70 }} /></label>
          <label>Thread budget <input type="number" min={1} value={settings.threadBudget} onChange={(e) => save({ ...settings, threadBudget: Math.max(1, Number(e.target.value)) })} style={{ width: 70 }} /></label>
        </div>
      </div>

      <div className="card">
        <h2>Lab license</h2>
        <div className="hint">Forensic workstation: <strong>{info?.workstationHostname}</strong> (the license binds to this machine; the source host name is set per scan).</div>
        <div className="row">
          <button disabled={!info?.ok || checking} onClick={check}>{checking ? 'Checking…' : 'Check licenses'}</button>
          <button disabled={!info?.ok} onClick={importLic}>Import .lic file…</button>
        </div>
        <div className="hint">Checking runs THOR on an empty folder; no evidence is touched.</div>
        {usable === true && <div className="ok">✔ THOR accepted a license for this workstation ({info?.workstationHostname}).</div>}
        {licenses?.map((l) => (
          <div key={l.path} className={l.valid ? 'ok' : 'err'}>
            {l.valid ? '✔' : '✖'} {l.path} · {l.type} · expires {l.expires}{l.reason ? ` · ${l.reason}` : ''}
          </div>
        ))}
        {usable === false && <div className="err">No usable license for this workstation. Use the portal below or import the correct file.</div>}

        <label className="f">Customer Portal API key</label>
        <div className="row">
          <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="API key (kept in memory, never saved)" />
          <button disabled={!key || !info?.ok || checking} onClick={portal}>{issueNew ? 'Retrieve or issue license' : 'Download existing license'}</button>
        </div>
        <div className="row"><input style={{ flex: '0 0 220px' }} value={contracts} onChange={(e) => setContracts(e.target.value)} placeholder="Contract IDs (optional)" /></div>
        <label><input type="checkbox" checked={issueNew} onChange={(e) => setIssueNew(e.target.checked)} /> Allow issuing a new license if none exists</label>
        <div className="hint">
          Off by default: only an existing license for this workstation is downloaded. Issuing a new one consumes contract capacity. Whether the Lab
          entitlement is available through this route is still to be confirmed with the portal team.
        </div>
        {msg && <pre className="mono err">{msg}</pre>}
      </div>
    </div>
  )
}
