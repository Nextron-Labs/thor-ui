import { Layers, LoaderCircle, Plus, Search, Settings as SettingsIcon, Workflow } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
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
import { useWaitingRuns } from './lib/workflows'
import { isActive } from './lib/runs'
import { signatureInfo } from './lib/signatures'
import type { LicenseState } from './lib/store'
import type { RunSummary, Settings, ThorInfo } from '../shared/types'
import { NewScanPage } from './pages/NewScanPage'
import { RunPage } from './pages/RunPage'
import { ScansPage } from './pages/ScansPage'
import { SearchPage } from './pages/SearchPage'
import { SETTINGS_SECTIONS, SettingsPage, settingsSectionId, type SettingsSection } from './pages/SettingsPage'
import { WorkflowEditorPage } from './pages/WorkflowEditorPage'
import { WorkflowRunPage } from './pages/WorkflowRunPage'
import { WorkflowsPage } from './pages/WorkflowsPage'

/** The THOR in the THOR folder, as the status bar names it: a dot in the colour of its state and a few words. */
function thorStatus(settings: Settings, scanner: ThorInfo | null, license: LicenseState): { dot: string; text: string; title: string } {
  if (!settings.thorDir) return { dot: 'off', text: 'No THOR folder', title: 'Choose the THOR folder in Settings.' }
  if (!scanner) return { dot: 'busy', text: 'Checking THOR…', title: 'THOR UI is looking at the THOR folder.' }
  if (!scanner.ok) return { dot: 'err', text: 'THOR cannot be used', title: scanner.error ?? 'The THOR folder holds no THOR that starts. Settings says more.' }
  const name = `${scanner.lite ? 'THOR Lite' : 'THOR'} ${scanner.version ?? ''}`.trim()
  const sigs = signatureInfo(scanner)?.version
  const detail = sigs ? ` · signatures ${sigs}` : ''
  if (license.status === 'checking') return { dot: 'busy', text: `${name} · checking the license…`, title: 'THOR is asked what the license covers.' }
  if (license.status === 'invalid') return { dot: 'err', text: `${name} · no usable license`, title: 'THOR accepted no license in the THOR folder. Settings says why.' }
  if (license.status === 'unknown') return { dot: 'warn', text: `${name}${detail}`, title: 'The license could not be checked yet.' }
  return { dot: 'ok', text: `${name}${detail}`, title: `${name} in ${settings.thorDir}` }
}

/** The scans at work and in the queue, as the status bar counts them. */
function scanStatus(runs: RunSummary[]): { dot: string; text: string } {
  const active = runs.filter((r) => isActive(r.state)).length
  const queued = runs.filter((r) => r.state === 'Queued').length
  if (!active && !queued) return { dot: 'off', text: 'No scan running' }
  return { dot: 'busy', text: [active ? `${active} running` : '', queued ? `${queued} queued` : ''].filter(Boolean).join(' · ') }
}

/**
 * The section of Settings in view: the last one whose top has passed the top of the content, or the last one when the content is
 * scrolled to its end (a short last section never reaches the top).
 */
function useSettingsSectionInView(main: RefObject<HTMLElement | null>, active: boolean): [SettingsSection, (s: SettingsSection) => void] {
  const [current, setCurrent] = useState<SettingsSection>(SETTINGS_SECTIONS[0])
  useEffect(() => {
    const el = main.current
    if (!active || !el) return
    const update = () => {
      const top = el.getBoundingClientRect().top + 32
      const sections = [...el.querySelectorAll<HTMLElement>('[data-settings-section]')]
      if (!sections.length) return
      const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 2
      const passed = sections.filter((s) => s.getBoundingClientRect().top <= top)
      const pick = atEnd ? sections[sections.length - 1] : (passed[passed.length - 1] ?? sections[0])
      setCurrent(pick.dataset.settingsSection as SettingsSection)
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    return () => el.removeEventListener('scroll', update)
  }, [main, active])
  // Only the content scrolls, never the frame around it.
  const go = useCallback(
    (s: SettingsSection) => {
      const el = main.current
      const section = document.getElementById(settingsSectionId(s))?.closest('section')
      if (!el || !section) return
      el.scrollTo({ top: el.scrollTop + section.getBoundingClientRect().top - el.getBoundingClientRect().top - 16 })
      setCurrent(s)
    },
    [main]
  )
  return [current, go]
}

/** `covered`: the start logo is still over the window; the page takes no keys and no clicks, and the setup dialog waits for it. */
function Shell({ covered }: { covered: boolean }) {
  const route = useRoute()
  useEffect(() => window.lab.onOpenRun(id => navigate({ name: 'run', id, tab: 'findings' })), [])
  useEffect(() => window.lab.onOpenWorkflowRun((id) => navigate({ name: 'workflow-run', id })), [])
  const { loaded, loadError, retryLoad, restoring, restoreProgress, settingsProblem, dismissSettingsProblem, runs, settings, scanner, license, capabilities, setupDialog, setSetupDialog, lowDisk } = useLab()
  // Workflow runs that wait for the person, counted on the navigation and in the window title from every page (audit M-46: a batch waited
  // at item 3 of 40 without a sign outside its own page).
  const waiting = useWaitingRuns(restoring)
  const main = useRef<HTMLElement>(null)
  const section = route.name === 'run' ? 'scans' : route.name === 'workflow' || route.name === 'workflow-run' ? 'workflows' : route.name
  const [settingsInView, goToSettings] = useSettingsSectionInView(main, route.name === 'settings' && loaded && !restoring)

  // Each page starts at the top; the scroll container is shared between pages.
  const pageKey = route.name === 'run' || route.name === 'workflow' || route.name === 'workflow-run' ? `${route.name}:${route.id}` : route.name
  useEffect(() => {
    main.current?.scrollTo(0, 0)
  }, [pageKey])

  const routeRun = route.name === 'run' ? runs.find((r) => r.config.id === route.id) : undefined
  const pageTitle = { scans: 'Scans', new: 'New scan', search: 'Search', settings: 'Settings', run: routeRun ? routeRun.config.sourceHostname : 'Scan', workflows: 'Workflows', workflow: 'Workflow', 'workflow-run': 'Workflow run' }[route.name]
  useEffect(() => {
    document.title = `${waiting ? `${waiting === 1 ? 'A workflow needs you' : `${waiting} workflows need you`} · ` : ''}${pageTitle} – THOR UI`
  }, [pageTitle, waiting])
  const thor = thorStatus(settings, scanner, license)
  const scans = scanStatus(runs)
  const activeScans = runs.filter((r) => isActive(r.state)).length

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
        <span className="appbar__sep" aria-hidden="true" />
        <span className="appbar__title">{pageTitle}</span>
        <div className="appbar__spacer" />
        <LinkButton variant="primary" icon={Plus} href={hrefFor({ name: 'new' })} aria-current={section === 'new' ? 'page' : undefined}>
          New scan
        </LinkButton>
      </header>
      <nav className="appnav" aria-label="Main">
        <a className="appnav__link" href={hrefFor({ name: 'scans' })} aria-current={section === 'scans' ? 'page' : undefined} title="Scans">
          <Ic as={Layers} size={16} />
          <span className="appnav__name">Scans</span>
          {activeScans > 0 && (
            <span className="appnav__trail" title={`${activeScans} running`}>
              <span className="dot dot--busy" aria-hidden="true" />
              <span className="num">{activeScans}</span>
            </span>
          )}
        </a>
        <a className="appnav__link" href={hrefFor({ name: 'workflows' })} aria-current={section === 'workflows' ? 'page' : undefined} title="Workflows">
          <Ic as={Workflow} size={16} />
          <span className="appnav__name">Workflows</span>
          <span className="appnav__trail">
            <BetaBadge title={WORKFLOWS_BETA} />
            {waiting > 0 && (
              <span className="badge badge--warning badge--sm num appnav__count" title={`${waiting === 1 ? 'A workflow run waits' : `${waiting} workflow runs wait`} for you: a decision, the choice of items, or Continue after THOR UI ended.`}>
                {waiting}
                <span className="sr-only"> {waiting === 1 ? 'run waits' : 'runs wait'} for you</span>
              </span>
            )}
          </span>
        </a>
        <a className="appnav__link" href={hrefFor({ name: 'search' })} aria-current={section === 'search' ? 'page' : undefined} title="Search">
          <Ic as={Search} size={16} />
          <span className="appnav__name">Search</span>
        </a>
        <a className="appnav__link" href={hrefFor({ name: 'settings' })} aria-current={section === 'settings' ? 'page' : undefined} title="Settings">
          <Ic as={SettingsIcon} size={16} />
          <span className="appnav__name">Settings</span>
          {thor.dot === 'err' && (
            <span className="appnav__trail" title={thor.text}>
              <span className="dot dot--err" aria-hidden="true" />
            </span>
          )}
        </a>
        {section === 'settings' && (
          <ul className="appnav__sub" aria-label="Sections of Settings">
            {SETTINGS_SECTIONS.map((s) => (
              <li key={s}>
                <button type="button" className="appnav__sublink" aria-current={settingsInView === s ? 'location' : undefined} onClick={() => goToSettings(s)}>
                  {s}
                </button>
              </li>
            ))}
          </ul>
        )}
      </nav>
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
          {route.name === 'run' && <RunPage key={route.id} id={route.id} tab={route.tab} finding={route.finding} findingKey={route.findingKey} rule={route.rule} />}
        </ErrorBoundary>
        )}
      </main>
      <footer className="statusbar" aria-label="Status">
        <a className="statusbar__item" href={hrefFor({ name: 'settings' })} title={thor.title}>
          <span className={`dot dot--${thor.dot}`} aria-hidden="true" />
          <span className="statusbar__text">{thor.text}</span>
        </a>
        <a className="statusbar__item" href={hrefFor({ name: 'scans' })}>
          <span className={`dot dot--${scans.dot}`} aria-hidden="true" />
          <span className="statusbar__text">{scans.text}</span>
        </a>
        {waiting > 0 && (
          <a className="statusbar__item" href={hrefFor({ name: 'workflows' })}>
            <span className="dot dot--warn" aria-hidden="true" />
            <span className="statusbar__text">{waiting === 1 ? 'A workflow needs you' : `${waiting} workflows need you`}</span>
          </a>
        )}
        {lowDisk ? (
          <span className="statusbar__item" title={lowDisk.folder}>
            <span className="dot dot--warn" aria-hidden="true" />
            <span className="statusbar__text">{formatBytes(lowDisk.free)} free for results</span>
          </span>
        ) : (
          settings.resultsDir && (
            <span className="statusbar__item" title={settings.resultsDir}>
              <span className="statusbar__text">
                Results in <span className="mono">{settings.resultsDir}</span>
              </span>
            </span>
          )
        )}
        <span className="statusbar__end">THOR UI {capabilities.appVersion}</span>
      </footer>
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
