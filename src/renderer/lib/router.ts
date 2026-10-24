import { useEffect, useState } from 'react'

export type RunTab = 'findings' | 'issues' | 'activity' | 'config' | 'diagnostics'
export const RUN_TABS: RunTab[] = ['findings', 'issues', 'activity', 'config', 'diagnostics']

export type Route = { name: 'scans' } | { name: 'new' } | { name: 'settings' } | { name: 'search' } | { name: 'run'; id: string; tab: RunTab; finding?: number; findingKey?: string }

export function parseRoute(hash: string): Route {
  const [pathname, query = ''] = hash.replace(/^#\/?/, '').split('?')
  const params = new URLSearchParams(query)
  const parts = pathname.split('/').filter(Boolean)
  if (parts[0] === 'search') return { name: 'search' }
  if (parts[0] === 'new') return { name: 'new' }
  if (parts[0] === 'settings') return { name: 'settings' }
  if (parts[0] === 'scans' && parts[1]) {
    const tab = RUN_TABS.find((t) => t === parts[2]) ?? 'findings'
    let id: string
    try { id = decodeURIComponent(parts[1]) } catch { return { name: 'scans' } }
    const n = params.get('finding')
    const finding = n !== null && /^\d+$/.test(n) && Number.isSafeInteger(Number(n)) ? Number(n) : undefined
    return { name: 'run', id, tab, ...(finding !== undefined ? { finding, findingKey: params.get('key') ?? undefined } : {}) }
  }
  return { name: 'scans' }
}

export function hrefFor(r: Route): string {
  switch (r.name) {
    case 'new':
      return '#/new'
    case 'search':
      return '#/search'
    case 'settings':
      return '#/settings'
    case 'run':
      return `#/scans/${encodeURIComponent(r.id)}${r.tab === 'findings' ? '' : `/${r.tab}`}${r.finding !== undefined ? `?finding=${r.finding}&key=${encodeURIComponent(r.findingKey ?? '')}` : ''}`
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
