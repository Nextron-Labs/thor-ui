import type { IssueRow } from '../shared/types'

export interface IssueGroup {
  key: string
  level: string
  origin: IssueRow['origin']
  module?: string
  /** Message shown for the group; paths are replaced by "…" when occurrences differ only by path. */
  title: string
  count: number
  firstTime: string
  lastTime: string
  items: IssueRow[]
  /** Distinct file system paths mentioned by the occurrences: the first AFFECTED_SAMPLE of them (all of them: affectedPaths). */
  affected: string[]
  /** How many distinct paths there are, all of them (audit M-36: the count used to stop at 200). */
  affectedCount: number
}

/** How many affected paths a group carries with it; the page asks for the rest (affectedPaths) when they are to be shown or copied. */
export const AFFECTED_SAMPLE = 200

const PATH_PLACEHOLDER = '…'

function stripToken(tok: string): { lead: string; core: string; trail: string } {
  const m = /^([("'[]*)(.*?)([)"'\].,;:]*)$/.exec(tok)
  return { lead: m?.[1] ?? '', core: m?.[2] ?? tok, trail: m?.[3] ?? '' }
}

const looksLikePath = (s: string) => /^[A-Za-z]:\\/.test(s) || (s.startsWith('/') && s.indexOf('/', 1) > 0)

/** Replace path-like tokens so messages that differ only by path fall into one group. */
export function templateOf(message: string): { template: string; paths: string[] } {
  const paths: string[] = []
  const template = message
    .split(/(\s+)/)
    .map((tok) => {
      const { lead, core, trail } = stripToken(tok)
      if (!looksLikePath(core)) return tok
      paths.push(core)
      return `${lead}${PATH_PLACEHOLDER}${trail}`
    })
    .join('')
  return { template, paths }
}

const LEVEL_RANK: Record<string, number> = { Error: 0, Alert: 0, Warning: 1, Notice: 2 }

/** The group an issue belongs to (see groupIssues), and the paths its message names. */
export function issueKey(i: IssueRow): { key: string; template: string; paths: string[] } {
  const { template, paths } = templateOf(i.message)
  return { key: [i.origin, i.level, i.module ?? '', template].join('\u0001'), template, paths }
}

/** Every distinct path the issues of one group name, in the order they came. */
export function affectedPaths(issues: IssueRow[], key: string): string[] {
  const seen = new Set<string>()
  for (const i of issues) {
    const k = issueKey(i)
    if (k.key === key) for (const p of k.paths) seen.add(p)
  }
  return [...seen]
}

export function groupIssues(issues: IssueRow[]): IssueGroup[] {
  const groups = new Map<string, IssueGroup>()
  const distinct = new Map<string, Set<string>>()
  for (const i of issues) {
    const { key, template, paths } = issueKey(i)
    let g = groups.get(key)
    if (!g) {
      g = { key, level: i.level, origin: i.origin, module: i.module, title: template, count: 0, firstTime: i.time, lastTime: i.time, items: [], affected: [], affectedCount: 0 }
      groups.set(key, g)
      distinct.set(key, new Set())
    }
    g.count++
    g.items.push(i)
    if (i.time && (!g.firstTime || i.time < g.firstTime)) g.firstTime = i.time
    if (i.time && i.time > g.lastTime) g.lastTime = i.time
    const seen = distinct.get(key)!
    for (const p of paths) {
      if (seen.has(p)) continue
      seen.add(p)
      if (g.affected.length < AFFECTED_SAMPLE) g.affected.push(p)
    }
    g.affectedCount = seen.size
  }
  const out = [...groups.values()]
  // A group whose occurrences share one exact message keeps that message verbatim.
  for (const g of out) {
    const msgs = new Set(g.items.map((i) => i.message))
    if (msgs.size === 1) g.title = g.items[0].message
  }
  return out.sort((a, b) => (LEVEL_RANK[a.level] ?? 3) - (LEVEL_RANK[b.level] ?? 3) || b.count - a.count || a.items[0].seq - b.items[0].seq)
}
