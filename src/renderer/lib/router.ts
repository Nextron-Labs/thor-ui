import { useEffect, useState } from 'react'

export type RunTab = 'findings' | 'rules' | 'issues' | 'activity' | 'config' | 'diagnostics'
export const RUN_TABS: RunTab[] = ['findings', 'rules', 'issues', 'activity', 'config', 'diagnostics']

export type Route =
  | { name: 'scans'; workflowRun?: string }
  | { name: 'new' }
  | { name: 'settings' }
  | { name: 'search' }
  /** `rule`: the Findings tab lists the findings of this rule (its key, see shared/rules.ts); the Matching rules tab opens it. */
  | { name: 'run'; id: string; tab: RunTab; finding?: number; findingKey?: string; rule?: string }
  | { name: 'workflows' }
  /** The editor: a saved workflow's id, "new", or "example-<key>". */
  | { name: 'workflow'; id: string }
  | { name: 'workflow-run'; id: string; item?: number }

export function parseRoute(hash: string): Route {
  const [pathname, query = ''] = hash.replace(/^#\/?/, '').split('?')
  const params = new URLSearchParams(query)
  const parts = pathname.split('/').filter(Boolean)
  if (parts[0] === 'search') return { name: 'search' }
  if (parts[0] === 'new') return { name: 'new' }
  if (parts[0] === 'settings') return { name: 'settings' }
  if (parts[0] === 'workflows') {
    if (!parts[1]) return { name: 'workflows' }
    try {
      return { name: 'workflow', id: decodeURIComponent(parts[1]) }
    } catch {
      return { name: 'workflows' }
    }
  }
  if (parts[0] === 'workflow-runs' && parts[1]) {
    let id: string
    try { id = decodeURIComponent(parts[1]) } catch { return { name: 'workflows' } }
    const n = params.get('item')
    return { name: 'workflow-run', id, ...(n !== null && /^\d+$/.test(n) ? { item: Number(n) } : {}) }
  }
  if (parts[0] === 'scans' && parts[1]) {
    const tab = RUN_TABS.find((t) => t === parts[2]) ?? 'findings'
    let id: string
    try { id = decodeURIComponent(parts[1]) } catch { return { name: 'scans' } }
    const n = params.get('finding')
    const finding = n !== null && /^\d+$/.test(n) && Number.isSafeInteger(Number(n)) ? Number(n) : undefined
    const rule = params.get('rule')
    return { name: 'run', id, tab, ...(finding !== undefined ? { finding, findingKey: params.get('key') ?? undefined } : {}), ...(rule ? { rule } : {}) }
  }
  const wr = params.get('workflowRun')
  return wr ? { name: 'scans', workflowRun: wr } : { name: 'scans' }
}

export function hrefFor(r: Route): string {
  switch (r.name) {
    case 'new':
      return '#/new'
    case 'search':
      return '#/search'
    case 'settings':
      return '#/settings'
    case 'workflows':
      return '#/workflows'
    case 'workflow':
      return `#/workflows/${encodeURIComponent(r.id)}`
    case 'workflow-run':
      return `#/workflow-runs/${encodeURIComponent(r.id)}${r.item !== undefined ? `?item=${r.item}` : ''}`
    case 'run': {
      const q = [
        ...(r.finding !== undefined ? [`finding=${r.finding}`, `key=${encodeURIComponent(r.findingKey ?? '')}`] : []),
        ...(r.rule ? [`rule=${encodeURIComponent(r.rule)}`] : [])
      ]
      return `#/scans/${encodeURIComponent(r.id)}${r.tab === 'findings' ? '' : `/${r.tab}`}${q.length > 0 ? `?${q.join('&')}` : ''}`
    }
    default:
      return r.workflowRun ? `#/scans?workflowRun=${encodeURIComponent(r.workflowRun)}` : '#/scans'
  }
}

export const navigate = (r: Route) => {
  window.location.hash = hrefFor(r)
}

/**
 * A page with unsaved work can hold navigation: the guard gets the address asked for and returns false to stay. The address then goes back to
 * where it was, and the page asks the person; it lets go with `leaveTo`, which clears the guard first.
 */
let leaveGuard: ((to: string) => boolean) | undefined
export const setLeaveGuard = (g: ((to: string) => boolean) | undefined) => {
  leaveGuard = g
}
export const leaveTo = (hash: string) => {
  leaveGuard = undefined
  window.location.hash = hash
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash))
  useEffect(() => {
    const on = (e: HashChangeEvent) => {
      if (leaveGuard && !leaveGuard(window.location.hash)) {
        window.history.replaceState(null, '', new URL(e.oldURL).hash || '#/')
        return
      }
      setRoute(parseRoute(window.location.hash))
    }
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return route
}
