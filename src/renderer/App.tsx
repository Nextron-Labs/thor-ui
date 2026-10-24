import { Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { LinkButton } from './ui/Button'
import { ErrorBoundary } from './ui/ErrorBoundary'
import { SetupDialog } from './ui/SetupDialog'
import { Splash } from './ui/Splash'
import { hrefFor, navigate, useRoute } from './lib/router'
import { LabProvider, useLab } from './lib/store'
import { NewScanPage } from './pages/NewScanPage'
import { RunPage } from './pages/RunPage'
import { ScansPage } from './pages/ScansPage'
import { SearchPage } from './pages/SearchPage'
import { SettingsPage } from './pages/SettingsPage'

function Shell() {
  const route = useRoute()
  useEffect(() => window.lab.onOpenRun(id => navigate({ name: 'run', id, tab: 'findings' })), [])
  const { loaded, runs, settings, scanner } = useLab()
  const main = useRef<HTMLElement>(null)
  // Decided once, when the app has loaded, and then only closed by the person: importing a license must not make it vanish before
  // they have seen whether THOR accepted it.
  const [setup, setSetup] = useState<'unknown' | 'open' | 'closed'>('unknown')
  const section = route.name === 'run' ? 'scans' : route.name

  // Each page starts at the top; the scroll container is shared between pages.
  const pageKey = route.name === 'run' ? `run:${route.id}` : route.name
  useEffect(() => {
    main.current?.scrollTo(0, 0)
  }, [pageKey])

  useEffect(() => {
    const run = route.name === 'run' ? runs.find((r) => r.config.id === route.id) : undefined
    document.title = { scans: 'Scans', new: 'New scan', search: 'Search', settings: 'Settings', run: run ? run.config.sourceHostname : 'Scan' }[route.name] + ' – THOR UI'
  }, [route, runs])

  useEffect(() => {
    if (!loaded || setup !== 'unknown') return
    // First start: no THOR folder, or a folder with no license file in it.
    const needsSetup = !settings.thorDir || !scanner?.ok || (scanner.licenseFiles?.length ?? 0) === 0
    setSetup(needsSetup && route.name !== 'settings' ? 'open' : 'closed')
  }, [loaded, setup, settings.thorDir, scanner, route.name])

  if (!loaded) return null
  // Settings has the same controls, so the dialog is not shown over it.
  const showSetup = setup === 'open' && route.name !== 'settings'
  return (
    <div className="shell">
      <button className="skip" onClick={() => main.current?.focus()}>
        Skip to content
      </button>
      <header className="appbar">
        <a className="brand" href={hrefFor({ name: 'scans' })}>
          <b>THOR</b> UI
        </a>
        <nav className="appnav" aria-label="Main">
          <a className="appnav__link" href={hrefFor({ name: 'scans' })} aria-current={section === 'scans' ? 'page' : undefined}>
            Scans
          </a>
          <a className="appnav__link" href={hrefFor({ name: 'search' })} aria-current={section === 'search' ? 'page' : undefined}>Search</a>
          <a className="appnav__link" href={hrefFor({ name: 'settings' })} aria-current={section === 'settings' ? 'page' : undefined}>
            Settings
          </a>
        </nav>
        <div className="appbar__spacer" />
        <LinkButton variant="primary" icon={Plus} href={hrefFor({ name: 'new' })} aria-current={section === 'new' ? 'page' : undefined}>
          New scan
        </LinkButton>
      </header>
      <main className={`main ${route.name === 'run' ? 'main--fill' : ''}`} id="main" tabIndex={-1} ref={main}>
        <ErrorBoundary resetKey={JSON.stringify(route)} label="This page">
          {route.name === 'scans' && <ScansPage />}
          {route.name === 'new' && <NewScanPage />}
          {route.name === 'search' && <SearchPage />}
          {route.name === 'settings' && <SettingsPage />}
          {route.name === 'run' && <RunPage key={route.id} id={route.id} tab={route.tab} finding={route.finding} findingKey={route.findingKey} />}
        </ErrorBoundary>
      </main>
      {showSetup && <SetupDialog onClose={() => setSetup('closed')} />}
    </div>
  )
}

export function App() {
  return (
    <LabProvider>
      <Shell />
      <Splash />
    </LabProvider>
  )
}
