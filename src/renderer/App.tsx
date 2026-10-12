import { useEffect, useState } from 'react'
import type { RunSummary, Settings, ThorInfo } from '../shared/types'
import { NewScan } from './NewScan'
import { RunDetail } from './RunDetail'
import { SettingsView } from './SettingsView'
import { Overview } from './Overview'

type View = { name: 'scans' } | { name: 'new' } | { name: 'settings' } | { name: 'run'; id: string }

export function App() {
  const [view, setView] = useState<View>({ name: 'scans' })
  const [runs, setRuns] = useState<RunSummary[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [info, setInfo] = useState<ThorInfo | null>(null)

  const refreshInfo = (withLic = false) => window.lab.thorInfo(withLic).then(setInfo)
  useEffect(() => {
    window.lab.getSettings().then((s) => {
      setSettings(s)
      if (!s.thorDir) setView({ name: 'settings' })
      else refreshInfo(false)
    })
    window.lab.runs().then(setRuns)
    return window.lab.onUpdate((s) => setRuns((prev) => [s, ...prev.filter((r) => r.config.id !== s.config.id)].sort((a, b) => b.config.createdAt.localeCompare(a.config.createdAt))))
  }, [])

  if (!settings) return null
  const run = view.name === 'run' ? runs.find((r) => r.config.id === view.id) : undefined
  return (
    <>
      <header>
        <h1>THOR Forensic Lab</h1>
        <button onClick={() => setView({ name: 'scans' })}>Scans</button>
        <button onClick={() => setView({ name: 'settings' })}>Settings</button>
        <button className="primary" disabled={!info?.ok} onClick={() => setView({ name: 'new' })}>
          New scan
        </button>
      </header>
      <main>
        {view.name === 'scans' && <Overview runs={runs} open={(id) => setView({ name: 'run', id })} onNew={() => setView({ name: 'new' })} thorOk={!!info?.ok} />}
        {view.name === 'new' && <NewScan settings={settings} onStarted={(id) => setView({ name: 'run', id })} />}
        {view.name === 'settings' && <SettingsView settings={settings} info={info} onSettings={setSettings} onRefresh={refreshInfo} />}
        {view.name === 'run' && run && <RunDetail run={run} />}
      </main>
    </>
  )
}
