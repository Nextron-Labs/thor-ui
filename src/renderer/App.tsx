import { LoaderCircle, Plus } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { BetaBadge, WORKFLOWS_BETA } from './ui/Badges'
import { formatBytes, formatCount } from '../shared/format'
import { Banner } from './ui/Banner'
import { Ic } from './ui/Ic'
import { Button, LinkButton } from './ui/Button'
import { ErrorBoundary } from './ui/ErrorBoundary'
import { SetupDialog } from './ui/SetupDialog'
import { Splash, splashRequested } from './ui/Splash'
import { hrefFor, navigate, useRoute } from './lib/router'
import { LabProvider, useLab } from './lib/store'
import { NewScanPage } from './pages/NewScanPage'
import { RunPage } from './pages/RunPage'
import { ScansPage } from './pages/ScansPage'
import { SearchPage } from './pages/SearchPage'
import { SettingsPage } from './pages/SettingsPage'
import { WorkflowEditorPage } from './pages/WorkflowEditorPage'
import { WorkflowRunPage } from './pages/WorkflowRunPage'
import { WorkflowsPage } from './pages/WorkflowsPage'

/** `covered`: the start logo is still over the window; the page takes no keys and no clicks, and the setup dialog waits for it. */
function Shell({ covered }: { covered: boolean }) {
  const route = useRoute()
  useEffect(() => window.lab.onOpenRun(id => navigate({ name: 'run', id, tab: 'findings' })), [])
  const { loaded, loadError, retryLoad, restoring, restoreProgress, settingsProblem, dismissSettingsProblem, runs, settings, scanner, setupDialog, setSetupDialog, lowDisk } = useLab()
  const main = useRef<HTMLElement>(null)
  const section = route.name === 'run' ? 'scans' : route.name === 'workflow' || route.name === 'workflow-run' ? 'workflows' : route.name

  // Each page starts at the top; the scroll container is shared between pages.
  const pageKey = route.name === 'run' || route.name === 'workflow' || route.name === 'workflow-run' ? `${route.name}:${route.id}` : route.name
  useEffect(() => {
    main.current?.scrollTo(0, 0)
  }, [pageKey])

  useEffect(() => {
    const run = route.name === 'run' ? runs.find((r) => r.config.id === route.id) : undefined
    document.title = { scans: 'Scans', new: 'New scan', search: 'Search', settings: 'Settings', run: run ? run.config.sourceHostname : 'Scan', workflows: 'Workflows', workflow: 'Workflow', 'workflow-run': 'Workflow run' }[route.name] + ' – THOR UI'
  }, [route, runs])

  // Decided once, when the app has loaded, and then only closed by the person: importing a license must not make it vanish before
  // they have seen whether THOR accepted it. "Set up THOR…" opens it again from anywhere (audit M-23).
  useEffect(() => {
    if (!loaded || setupDialog !== 'unknown') return
    // First start: no THOR folder, or a folder with no license file in it.
    const needsSetup = !settings.thorDir || !scanner?.ok || (scanner.licenseFiles?.length ?? 0) === 0
    setSetupDialog(needsSetup && route.name !== 'settings' ? 'auto' : 'closed')
  }, [loaded, setupDialog, setSetupDialog, settings.thorDir, scanner, route.name])

  if (loadError)
    return (
      <main className="page page--form" id="main">
        <Banner tone="error" title="THOR UI could not load its data" actions={<Button onClick={retryLoad}>Try again</Button>}>
          {loadError}
        </Banner>
        <p className="muted">
          The settings file can be the cause when it was edited by hand. Settings → the line under the title names it; if the window does not get that far, it is <code>settings.json</code> in the
          application's data folder (see the README, "Where the app keeps its data").
        </p>
      </main>
    )
  if (!loaded) return null
  // At the first start it is not opened over Settings, which has the same controls (decided above); "Set up THOR…" opens it anywhere.
  // Not under the start logo: a key that skips the logo would reach it (audit M-22).
  const showSetup = !covered && (setupDialog === 'auto' || setupDialog === 'asked')
  return (
    <div className={`shell ${settingsProblem || lowDisk ? 'shell--notice' : ''}`} aria-busy={restoring || undefined} inert={covered || undefined}>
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
          <a className="appnav__link" href={hrefFor({ name: 'workflows' })} aria-current={section === 'workflows' ? 'page' : undefined}>
            Workflows
            <BetaBadge title={WORKFLOWS_BETA} />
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
      {(settingsProblem || lowDisk) && (
        <div className="appnotice appnotice--stack">
          {settingsProblem && (
            <Banner
              tone="warning"
              title="Settings"
              actions={
                <>
                  <Button size="sm" onClick={() => void window.lab.reveal('settings')}>Show the file</Button>
                  <LinkButton size="sm" href={hrefFor({ name: 'settings' })}>Open Settings</LinkButton>
                  <Button size="sm" variant="ghost" onClick={dismissSettingsProblem}>Dismiss</Button>
                </>
              }
            >
              {settingsProblem}
            </Banner>
          )}
          {lowDisk && (
            <Banner tone="warning" title="The results drive is running out of space">
              {formatBytes(lowDisk.free)} are free where scans are writing ({lowDisk.folder}), less than {formatBytes(lowDisk.limit)}. A scan that fills the drive stops, and its records can be
              left damaged. Free some space, or move results elsewhere. The limit is the low disk threshold under Settings › Notifications.
            </Banner>
          )}
        </div>
      )}
      <main className={`main ${route.name === 'run' || route.name === 'workflow' ? 'main--fill' : ''}`} id="main" tabIndex={-1} ref={main}>
        {restoring ? (
          <div className="page restoring" role="status">
            <Ic as={LoaderCircle} className="spinner" size={20} />
            <span>
              Loading earlier scans
              {restoreProgress && restoreProgress.total > 0 ? ` (${formatCount(restoreProgress.done)} of ${formatCount(restoreProgress.total)})` : ''}…
            </span>
            <span className="muted">Each scan’s log is read again; running scans go on meanwhile.</span>
          </div>
        ) : (
        <ErrorBoundary resetKey={JSON.stringify(route)} label="This page">
          {route.name === 'scans' && <ScansPage workflowRun={route.workflowRun} />}
          {route.name === 'workflows' && <WorkflowsPage />}
          {route.name === 'workflow' && <WorkflowEditorPage key={route.id} id={route.id} />}
          {route.name === 'workflow-run' && <WorkflowRunPage key={route.id} id={route.id} item={route.item} />}
          {route.name === 'new' && <NewScanPage />}
          {route.name === 'search' && <SearchPage />}
          {route.name === 'settings' && <SettingsPage />}
          {route.name === 'run' && <RunPage key={route.id} id={route.id} tab={route.tab} finding={route.finding} findingKey={route.findingKey} />}
        </ErrorBoundary>
        )}
      </main>
      {showSetup && <SetupDialog onClose={() => setSetupDialog('closed')} />}
    </div>
  )
}

export function App() {
  const [covered, setCovered] = useState(splashRequested)
  const uncover = useCallback(() => setCovered(false), [])
  return (
    <LabProvider>
      <Shell covered={covered} />
      <Splash onGone={uncover} />
    </LabProvider>
  )
}
