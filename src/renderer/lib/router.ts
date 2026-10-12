import { useEffect, useState } from 'react'

export type RunTab = 'findings' | 'issues' | 'activity' | 'config' | 'diagnostics'
export const RUN_TABS: RunTab[] = ['findings', 'issues', 'activity', 'config', 'diagnostics']

export type Route = { name: 'scans' } | { name: 'new' } | { name: 'settings' } | { name: 'run'; id: string; tab: RunTab }

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean)
  if (parts[0] === 'new') return { name: 'new' }
  if (parts[0] === 'settings') return { name: 'settings' }
  if (parts[0] === 'scans' && parts[1]) {
    const tab = RUN_TABS.find((t) => t === parts[2]) ?? 'findings'
    return { name: 'run', id: decodeURIComponent(parts[1]), tab }
  }
  return { name: 'scans' }
}

export function hrefFor(r: Route): string {
  switch (r.name) {
    case 'new':
      return '#/new'
    case 'settings':
      return '#/settings'
    case 'run':
      return `#/scans/${encodeURIComponent(r.id)}${r.tab === 'findings' ? '' : `/${r.tab}`}`
    default:
      return '#/scans'
  }
}

export const navigate = (r: Route) => {
  window.location.hash = hrefFor(r)
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash))
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.hash))
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return route
}
