import { CircleAlert, CircleCheck, Eye, ListFilter, Radar, ScrollText, Search, Star, StickyNote, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { visibleText } from '../../../shared/evidenceText'
import { formatCount, plural } from '../../../shared/format'
import { parseRuleKey } from '../../../shared/rules'
import type { DeactivatedRuleInfo, ExclusionFilterInfo, FilterImportPreview, FindingRow, FindingSort, RunSummary, Severity } from '../../../shared/types'
import { useFindingPages } from '../../lib/useFindingPages'
import { useFailedNotes } from '../../lib/noteDrafts'
import { useTriage } from '../../lib/useTriage'
import { hrefFor } from '../../lib/router'
import { isActive, totalFindings } from '../../lib/runs'
import { Banner } from '../../ui/Banner'
import { ConfirmDialog } from '../../ui/Dialog'
import { ErrorBoundary } from '../../ui/ErrorBoundary'
import { Button, LinkButton } from '../../ui/Button'
import { FilterChips } from '../../ui/Chips'
import { EmptyState } from '../../ui/EmptyState'
import { Ic } from '../../ui/Ic'
import { bySeverityText, ExclusionPanel, HiddenButton } from './ExclusionFilters'
import { ExportFiltersDialog, ImportPreviewDialog, ImportRefusedDialog } from './FilterSetDialogs'
import { FindingGrid, type GridPlace, type PanelTab } from './FindingGrid'
import { FindingPanel } from './FindingPanel'
import { SelectionMenu } from './SelectionMenu'

type SevFilter = 'all' | Severity

/**
 * A message under the filter bar about what the reader just did. One with something to do (Undo, Review, Show filters) stays until it is
 * closed or another message takes its place, so its buttons can be reached, also with the keyboard; one that only says something goes by
 * itself.
 */
interface Notice {
  id: number
  tone: 'info' | 'warning'
  text: ReactNode
  undo?: () => void | Promise<unknown>
  /** Opens the list of filters. */
  filters?: boolean
  /** A filter whose findings can be looked at from here (what it hides). */
  review?: string
  /** A deactivated rule whose findings can be looked at from here (what it hides). */
  reviewRule?: string
}

/** How long a message without buttons stays: it is a note in passing, and a warning is read more slowly. */
const NOTICE_MS = { info: 4000, warning: 10000 }
/** While the pointer or the keyboard is on the message it stays, and is looked at again this often. */
const NOTICE_LINGER_MS = 1500
/** How long the Hidden button stays lit after a message about a filter is gone. */
const RING_MS = 1900
/** The message folds in and out over this long (see .fnotice), and is taken out when it has folded. */
const FOLD_MS = 200

/** The name of a rule (by its key) in a message. */
const ruleName = (key: string) => parseRuleKey(key)?.name ?? key
const quoteRule = (key: string) => <code className="xquote">{ruleName(key)}</code>

/** The text of a filter in a message. A filter of several parts needs all of them: "A and B". */
const quote = (text: string) => (
  <>
    {text.split('\n').map((part, i) => (
      <span key={i}>
        {i > 0 && ' and '}
        <code className="xquote">{part}</code>
      </span>
    ))}
  </>
)

const PANEL_KEY = 'thorlab.panelWidth'
/**
 * The width of the details panel until the reader drags it. Measured: THOR's level and score and the buttons (reasons, Mark relevant, Copy,
 * Close) share one line from about 470 px for an Alert and 490 px for a Warning with a few dozen reasons; only a Warning with four digits of
 * reasons needs more (about 510 px), and then the buttons wrap to a line of their own.
 */
const PANEL_DEFAULT = 500
const readPanelWidth = () => {
  try {
    const v = Number(window.localStorage.getItem(PANEL_KEY))
    return v >= 340 && v <= 1200 ? v : PANEL_DEFAULT
  } catch {
    return PANEL_DEFAULT
  }
}
const DEFAULT_DIR: Record<FindingSort, 'asc' | 'desc'> = { level: 'asc', score: 'desc', object: 'asc', reasons: 'desc', module: 'asc' }

/**
 * How the Findings of a scan were looked at, kept while THOR UI runs: leaving the scan (for another one, Settings or another tab) and coming
 * back finds the list as it was left: the level, module, search, chips, sort, the finding that was open and where the list was scrolled to
 * (by finding, so new findings above it do not move the reader).
 */
interface ViewState {
  severity: SevFilter
  search: string
  module: string
  onlyRelevant: boolean
  withNotes: boolean
  reviewing: string | null
  /** Only the findings of this rule (its key). */
  rule: string | null
  /** The list shows what this deactivated rule hides. */
  reviewingRule: string | null
  sort: FindingSort
  dir: 'asc' | 'desc'
  snapshot: number
  selected: number | null
  panelTab: PanelTab
  filtersOpen: boolean
  place: GridPlace
}
const viewStates = new Map<string, ViewState>()

function Resizer({ width, min, max, onChange, onCommit }: { width: number; min: number; max: number; onChange(w: number): void; onCommit(w: number): void }) {
  const [drag, setDrag] = useState(false)
  const clamp = (w: number) => Math.min(max, Math.max(min, w))
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize details panel"
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className="resizer"
      data-dragging={drag}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        setDrag(true)
      }}
      onPointerMove={(e) => {
        if (!drag) return
        const right = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().right
        onChange(clamp(right - e.clientX))
      }}
      onPointerUp={() => {
        setDrag(false)
        onCommit(width)
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 96 : 24
        const next = e.key === 'ArrowLeft' ? width + step : e.key === 'ArrowRight' ? width - step : e.key === 'Home' ? max : e.key === 'End' ? min : null
        if (next === null) return
        e.preventDefault()
        const w = clamp(next)
        onChange(w)
        onCommit(w)
      }}
    />
  )
}

export function FindingsTab({ run, initialFinding, initialKey, initialRule }: { run: RunSummary; initialFinding?: number; initialKey?: string; initialRule?: string }) {
  const id = run.config.id
  const total = totalFindings(run)
  const totalRef = useRef(total)
  totalRef.current = total

  // Where this scan's findings were left, if they were (see ViewState); a link to one finding opens that one instead.
  const [saved] = useState(() => viewStates.get(id))
  const [severity, setSeverity] = useState<SevFilter>(saved?.severity ?? 'all')
  const [searchInput, setSearchInput] = useState(saved?.search ?? '')
  const [search, setSearch] = useState(saved?.search ?? '')
  const [module, setModule] = useState(saved?.module ?? '')
  /** Only the findings the reader marked relevant. */
  const [onlyRelevant, setOnlyRelevant] = useState(saved?.onlyRelevant ?? false)
  /** Only the findings with an analyst note. */
  const [withNotes, setWithNotes] = useState(saved?.withNotes ?? false)
  /** The list shows the findings that one filter hides (to check them, or to mark one relevant), not the findings that are left. */
  const [reviewing, setReviewing] = useState<string | null>(saved?.reviewing ?? null)
  /** Only the findings of one rule: a lens like the module, set from the Matching rules tab or from a reason. */
  const [rule, setRule] = useState<string | null>(initialRule ?? saved?.rule ?? null)
  /** The list shows the findings that one deactivated rule hides. */
  const [reviewingRule, setReviewingRule] = useState<string | null>(saved?.reviewingRule ?? null)
  const [sort, setSort] = useState<FindingSort>(saved?.sort ?? 'level')
  const [dir, setDir] = useState<'asc' | 'desc'>(saved?.dir ?? 'asc')
  /** Frozen view of the run: findings arriving later are offered, not inserted under the reader. */
  const [snapshot, setSnapshot] = useState(saved ? Math.min(saved.snapshot, total) : total)
  const [selected, setSelected] = useState<number | null>(initialFinding === undefined ? (saved?.selected ?? null) : null)
  const [linkError, setLinkError] = useState('')
  const [panelTab, setPanelTab] = useState<PanelTab>(saved?.panelTab ?? 'object')
  // A link to one finding (from Search) starts the list at that finding, with the cursor on it: the panel used to open with the list
  // wherever it was (audit L-70). The grid finds the row by the finding, wherever the sort puts it.
  const place = useRef<GridPlace>(
    initialFinding !== undefined ? { anchor: { seq: initialFinding, offset: 0 }, activeSeq: initialFinding } : saved ? saved.place : { anchor: null, activeSeq: null }
  )
  const [bodyW, setBodyW] = useState(1200)
  const [panelW, setPanelW] = useState(readPanelWidth)
  const bodyRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const sectionRef = useRef<HTMLElement>(null)
  const lastActivity = useRef(0)

  useEffect(() => {
    if (initialFinding === undefined) return
    let cancelled = false
    setLinkError('')
    setSelected(null)
    window.lab.finding(id, initialFinding).then(detail => {
      if (cancelled) return
      if (initialKey && detail.recordKey !== initialKey) { setLinkError('This search result no longer identifies the same finding. Search again.'); return }
      setSelected(initialFinding)
      setPanelTab('object')
    }).catch(() => { if (!cancelled) setLinkError('This finding is no longer available. Search again.') })
    return () => { cancelled = true }
  }, [id, initialFinding, initialKey])
  // "Show findings" of a rule (the Matching rules tab): the list of that rule's findings, from the top.
  useEffect(() => {
    if (!initialRule) return
    setRule(initialRule)
    setReviewingRule(null)
    setReviewing(null)
    setOnlyRelevant(false)
    setSnapshot(totalRef.current)
  }, [initialRule])

  // What the reader decided about this scan's findings (what to hide, what is relevant). The main process applies it to every finding.
  const triage = useTriage(id, total)
  const { addFilter, removeFilter, clearFilters, removeFilters, applyImport, undoImport, deactivateRules, activateRules, setRelevant } = triage
  const failedNotes = useFailedNotes(id)
  const rev = triage.state?.rev ?? 0
  const [filtersOpen, setFiltersOpen] = useState(saved?.filtersOpen ?? false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [announce, setAnnounce] = useState('')
  const announceFlip = useRef(false)
  const [confirmAll, setConfirmAll] = useState(false)
  const [noticeOpen, setNoticeOpen] = useState(false)
  const noticeTimer = useRef<number | undefined>(undefined)
  const noticeBar = useRef<HTMLDivElement>(null)
  const foldTimer = useRef<number | undefined>(undefined)
  const noticeRef = useRef<Notice | null>(null)
  noticeRef.current = notice
  const [ringing, setRinging] = useState(false)
  const ringTimer = useRef<number | undefined>(undefined)
  useEffect(
    () => () => {
      window.clearTimeout(noticeTimer.current)
      window.clearTimeout(foldTimer.current)
      window.clearTimeout(ringTimer.current)
    },
    []
  )
  // What is shown about one scan is not carried over to another (the page is made anew for each scan; this is for when it is not).
  const shownId = useRef(id)
  useEffect(() => {
    if (shownId.current === id) return
    shownId.current = id
    setNotice(null)
    setNoticeOpen(false)
    setOnlyRelevant(false)
    setWithNotes(false)
    setReviewing(null)
    setRule(null)
    setReviewingRule(null)
    setFiltersOpen(false)
    setExportOpen(false)
    setImporting(null)
  }, [id])
  // Kept for when this scan's findings are looked at again.
  useEffect(() => {
    viewStates.set(id, { severity, search: searchInput, module, onlyRelevant, withNotes, reviewing, rule, reviewingRule, sort, dir, snapshot, selected, panelTab, filtersOpen, place: place.current })
  })
  /** The Hidden button lights up for a moment: that is where the filters can be looked at, now that the message is gone. */
  const ring = useCallback(() => {
    window.clearTimeout(ringTimer.current)
    setRinging(true)
    ringTimer.current = window.setTimeout(() => setRinging(false), RING_MS)
  }, [])
  /** The message goes. When it goes by itself or is closed, and was about a filter, it hands over to the Hidden button. */
  const leave = useCallback(
    (ringIt: boolean) => {
      window.clearTimeout(noticeTimer.current)
      const was = noticeRef.current
      // It folds away first, then it is taken out.
      setNoticeOpen(false)
      window.clearTimeout(foldTimer.current)
      foldTimer.current = window.setTimeout(() => setNotice(null), FOLD_MS)
      if (ringIt && was?.filters) ring()
    },
    [ring]
  )
  /**
   * When its time is up the message goes, unless the pointer or the keyboard is on it (so that its buttons can be reached): then it is
   * looked at again a moment later. The pointer and the focus are asked for when the time is up, not followed, so nothing can be missed:
   * a button that is pressed and then gone (Show filters) leaves nothing behind that holds the message.
   */
  const arm = useCallback(
    (ms: number) => {
      window.clearTimeout(noticeTimer.current)
      noticeTimer.current = window.setTimeout(() => {
        const bar = noticeBar.current
        if (bar && (bar.matches(':hover') || bar.contains(document.activeElement))) arm(NOTICE_LINGER_MS)
        else leave(true)
      }, ms)
    },
    [leave]
  )
  const say = useCallback(
    (n: Omit<Notice, 'id'>) => {
      window.clearTimeout(foldTimer.current)
      setNotice({ ...n, id: Date.now() })
      // Folded out from nothing on the next frame, so that the change in height is a movement and not a jump.
      window.requestAnimationFrame(() => setNoticeOpen(true))
      if (n.undo || n.review || n.filters) window.clearTimeout(noticeTimer.current)
      else arm(NOTICE_MS[n.tone])
    },
    [arm]
  )
  /** Used when the message has done its job (Undo, Review): nothing is left to point at. */
  const dismiss = useCallback(() => leave(false), [leave])

  /**
   * The revision of the decisions the list was opened at. A mark set since does not move its row (nor does taking it off) until the list
   * is sorted, filtered, searched or refreshed: the row under the cursor stays the one that was marked, and M again takes the mark off it.
   */
  const listId = [severity, module, search, sort, dir, onlyRelevant, withNotes, reviewing, rule, reviewingRule, snapshot].join('\u0001')
  const opened = useRef<{ list: string; rev?: number }>({ list: '' })
  if (opened.current.list !== listId || opened.current.rev === undefined) opened.current = { list: listId, rev: triage.state?.rev }
  /** A filter set or removed changes the list as much as a search does: the list is opened again with what is decided now. */
  const reopen = useCallback((r: number | undefined) => {
    if (r !== undefined) opened.current = { list: opened.current.list, rev: r }
  }, [])
  const firstAsOf = opened.current.rev
  const base = useMemo(
    () => ({
      severity,
      module: module || undefined,
      search: search || undefined,
      sort,
      dir,
      relevantOnly: onlyRelevant || undefined,
      withNotes: withNotes || undefined,
      hiddenBy: reviewing ?? undefined,
      rule: rule ?? undefined,
      hiddenByRule: reviewingRule ?? undefined,
      firstAsOf
    }),
    [severity, module, search, sort, dir, onlyRelevant, withNotes, reviewing, rule, reviewingRule, firstAsOf]
  )
  const pages = useFindingPages(id, base, snapshot, rev)
  /** Where a finding is in the list as it is shown (the grid keeps the reader's place and the cursor on their findings with it). */
  const locate = useCallback(
    (seq: number) =>
      window.lab.findings(id, { ...base, upTo: snapshot, offset: 0, limit: 1, locate: seq }).then(
        (p) => p.located ?? -1,
        () => -1
      ),
    [id, base, snapshot]
  )
  const onPlace = useCallback((p: GridPlace) => {
    place.current = p
  }, [])
  useEffect(
    () => () => {
      const v = viewStates.get(id)
      if (v) viewStates.set(id, { ...v, place: place.current })
    },
    [id]
  )
  const refresh = useCallback(() => setSnapshot(totalRef.current), [])

  useEffect(() => {
    const t = window.setTimeout(() => {
      setSearch(searchInput.trim())
      refresh()
    }, 250)
    return () => window.clearTimeout(t)
  }, [searchInput, refresh])

  const pending = Math.max(0, total - snapshot)
  useEffect(() => {
    if (pending === 0) return
    const tick = () => {
      const atTop = (scrollerRef.current?.scrollTop ?? 0) < 4
      const idle = Date.now() - lastActivity.current > 4000
      // Text that is selected in the findings is being read, or is about to be copied or filtered out: a new list would take it away.
      const sel = window.getSelection()
      const reading = !!sel && !sel.isCollapsed && !!sel.anchorNode && !!sectionRef.current?.contains(sel.anchorNode)
      if (snapshot === 0 || (selected === null && atTop && (idle || !isActive(run.state)) && !reading)) refresh()
    }
    tick()
    const t = window.setInterval(tick, 1000)
    return () => window.clearInterval(t)
  }, [pending, snapshot, selected, run.state, refresh])

  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    setBodyW(el.clientWidth)
    const ro = new ResizeObserver(() => el.clientWidth > 0 && setBodyW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Below this the list would be squeezed beside the panel, so the details open as a drawer instead.
  const mode: 'side' | 'drawer' = bodyW >= 1160 ? 'side' : 'drawer'
  const maxPanel = Math.max(340, bodyW - 560)
  const width = Math.min(Math.max(panelW, 340), maxPanel)
  const commitWidth = (w: number) => {
    try {
      window.localStorage.setItem(PANEL_KEY, String(Math.round(w)))
    } catch {
      /* optional */
    }
  }

  const filtersActive = severity !== 'all' || !!search || !!module || onlyRelevant || withNotes || !!reviewing || !!rule || !!reviewingRule
  const hiddenByText = triage.state?.hidden ?? 0
  const reviewed = triage.state?.filters.find((f) => f.id === reviewing)
  const reviewedRule = triage.state?.rules.find((r) => r.key === reviewingRule)
  /** The rule whose findings are listed, when it is deactivated: the list then has only those that another rule matched too whose matches are not hidden. */
  const ruleOff = rule ? triage.state?.rules.find((r) => r.key === rule) : undefined
  /**
   * Alerts and Warnings that arrived while the scan runs and that a filter hid at once: the list never showed them, so it is said, and it
   * stays said until it is looked at or put away. Counted from the filters' numbers by level as the scan reports more.
   */
  const levelsSeen = useRef(new Map<string, { Alert: number; Warning: number }>())
  const [arrivedHidden, setArrivedHidden] = useState<{ Alert: number; Warning: number; filter?: string; rule?: string } | null>(null)
  useEffect(() => {
    const s = triage.state
    if (!s) return
    let alerts = 0
    let warnings = 0
    let which: { filter?: string; rule?: string } | undefined
    const next = new Map<string, { Alert: number; Warning: number }>()
    // The filters by id and the deactivated rules by key (each a decision that hides findings as they arrive).
    const deciders = [...s.filters.map((f) => ({ id: `f:${f.id}`, of: { filter: f.id }, by: f.bySeverity })), ...s.rules.map((r) => ({ id: `r:${r.key}`, of: { rule: r.key }, by: r.bySeverity }))]
    for (const d of deciders) {
      const now = { Alert: d.by.Alert, Warning: d.by.Warning }
      const before = levelsSeen.current.get(d.id)
      if (before && isActive(run.state)) {
        const a = Math.max(0, now.Alert - before.Alert)
        const w = Math.max(0, now.Warning - before.Warning)
        if (a + w > 0) {
          alerts += a
          warnings += w
          which ??= d.of
        }
      }
      next.set(d.id, now)
    }
    levelsSeen.current = next
    if (alerts + warnings > 0) setArrivedHidden((prev) => ({ Alert: (prev?.Alert ?? 0) + alerts, Warning: (prev?.Warning ?? 0) + warnings, ...(prev ? { filter: prev.filter, rule: prev.rule } : which) }))
  }, [triage.state, run.state])
  // The filter or rule whose findings are listed is gone (removed here, activated, or undone): back to the list.
  useEffect(() => {
    if (reviewing && triage.state && !reviewed) setReviewing(null)
  }, [reviewing, reviewed, triage.state])
  useEffect(() => {
    if (reviewingRule && triage.state && !reviewedRule) setReviewingRule(null)
  }, [reviewingRule, reviewedRule, triage.state])
  const clear = () => {
    setSeverity('all')
    setSearchInput('')
    setSearch('')
    setModule('')
    setOnlyRelevant(false)
    setWithNotes(false)
    setReviewing(null)
    setRule(null)
    setReviewingRule(null)
    refresh()
  }
  const review = useCallback((f: ExclusionFilterInfo) => {
    setOnlyRelevant(false)
    setReviewingRule(null)
    setReviewing((now) => (now === f.id ? null : f.id))
  }, [])
  const reviewRule = useCallback((key: string) => {
    setOnlyRelevant(false)
    setReviewing(null)
    setReviewingRule((now) => (now === key ? null : key))
  }, [])
  /** Only the findings of one rule (from a reason in the details), or all of them again. */
  const showRule = useCallback(
    (key: string | null) => {
      setRule(key)
      setReviewingRule(null)
      setReviewing(null)
      setOnlyRelevant(false)
      refresh()
    },
    [refresh]
  )

  /**
   * Deactivates a rule, or activates it again, and says what that did, with a way back. A finding leaves the list when every rule that
   * matched it is deactivated; the message says how many stay because another rule matched them too whose matches are not hidden.
   */
  const setRuleOff = useCallback(
    async (key: string, off: boolean, createdAt?: string) => {
      const r = off ? await deactivateRules([{ key, ...(createdAt ? { createdAt } : {}) }]) : await activateRules([key])
      reopen(r.state?.rev)
      if (!r.ok) return say({ tone: 'warning', text: r.error ?? 'The rule could not be changed.' })
      if ((r.changed ?? []).length === 0) return say({ tone: 'info', text: <>The matches of {quoteRule(key)} are {off ? 'hidden' : 'shown'} already.</>, filters: off })
      const n = r.findings ?? 0
      const levels = r.bySeverity ? bySeverityText(r.bySeverity) : ''
      if (!off) {
        const was = createdAt
        say({
          tone: 'info',
          text: (
            <>
              Showing the matches of {quoteRule(key)} again. {n > 0 ? `${plural(n, 'finding')} ${n === 1 ? 'is' : 'are'} listed again${levels ? ` (${levels})` : ''}.` : 'No finding came back: a filter hides them, or they were listed all along.'}
            </>
          ),
          undo: async () => reopen((await deactivateRules([{ key, ...(was ? { createdAt: was } : {}) }])).state?.rev)
        })
        return
      }
      const shared = r.shared ?? 0
      const partial = r.partial ?? 0
      const kept = r.kept ?? 0
      say({
        tone: (r.bySeverity?.Alert ?? 0) > 0 ? 'warning' : 'info',
        text: (
          <>
            Hid the matches of {quoteRule(key)}. {n > 0 ? `That hides ${plural(n, 'finding')}${levels ? ` (${levels})` : ''}.` : 'That hides no finding now.'}
            {shared > 0 && ` ${plural(shared, 'finding')} ${shared === 1 ? 'stays' : 'stay'} in the list: another rule matched ${shared === 1 ? 'it' : 'them'} too, and its matches are not hidden.`}
            {partial > 0 && ` ${plural(partial, 'finding')} ${partial === 1 ? 'stays' : 'stay'} in the list: THOR logged only some of ${partial === 1 ? 'its' : 'their'} reasons.`}
            {kept > 0 && ` ${plural(kept, 'relevant finding')} ${kept === 1 ? 'stays' : 'stay'} in the list.`}
            {isActive(run.state) ? ' Its matches that arrive are hidden too.' : ''}
          </>
        ),
        undo: async () => reopen((await activateRules([key])).state?.rev),
        ...(n > 0 ? { reviewRule: key } : {}),
        filters: true
      })
    },
    [deactivateRules, activateRules, reopen, say, run.state]
  )
  const activateOne = useCallback((r: DeactivatedRuleInfo) => void setRuleOff(r.key, false, r.createdAt), [setRuleOff])

  /**
   * "Filter out": hide every finding that contains the text, and say what that did, with a way back. The text comes from a selection or
   * from the field in the list of filters; `inline` says that the person is looking at that field, which then shows a refusal itself.
   * Returns what to show in that field.
   */
  const filterOut = useCallback(
    async (text: string, inline = false): Promise<string | undefined> => {
      const r = await addFilter(text)
      reopen(r.state?.rev)
      if (!r.ok || !r.filter) {
        const problem = r.error ?? 'The filter could not be set.'
        if (!inline) say({ tone: 'warning', text: problem })
        return problem
      }
      const f = r.filter
      if (r.duplicate) {
        if (inline) return 'A filter with this text is set already.'
        say({ tone: 'info', text: <>A filter with this text is set already: {quote(f.text)}.</>, filters: true })
        return undefined
      }
      const kept = r.kept ?? 0
      const keptText = kept > 0 ? ` ${plural(kept, 'relevant finding')} contain${kept === 1 ? 's' : ''} it and ${kept === 1 ? 'stays' : 'stay'} in the list.` : ''
      const undo = () => removeFilter(f.id)
      if ((r.newlyHidden ?? 0) > 0) {
        // The levels are said: a filter that also takes Warnings, or Alerts, with it is to be noticed, and it can be looked at.
        const levels = r.newlyHiddenBySeverity ? bySeverityText(r.newlyHiddenBySeverity) : ''
        say({
          tone: (r.newlyHiddenBySeverity?.Alert ?? 0) > 0 ? 'warning' : 'info',
          text: (
            <>
              Hid {plural(r.newlyHidden ?? 0, 'finding')}
              {levels ? ` (${levels})` : ''} that contain {quote(f.text)}.{keptText}
              {isActive(run.state) ? ' Findings that arrive and contain it are hidden too.' : ''}
            </>
          ),
          undo,
          review: f.id,
          filters: true
        })
      } else if (f.hides > 0) {
        say({ tone: 'info', text: <>The findings that contain {quote(f.text)} are hidden already, or relevant.{keptText}</>, undo, review: f.id, filters: true })
      } else if (isActive(run.state)) {
        say({ tone: 'info', text: <>No finding contains {quote(f.text)} yet. Findings that arrive and contain it are hidden.</>, undo, filters: true })
      } else {
        // A finished scan gets no more findings: a filter that hides nothing would only be a filter that does nothing. It is not kept.
        reopen((await removeFilter(f.id))?.rev)
        if (inline) return `No finding contains “${f.text.split('\n').join(' + ')}”: nothing to hide, so no filter was set.`
        say({ tone: 'warning', text: <>No finding contains {quote(f.text)}, so nothing is hidden and no filter was set. Only the text of a finding (path, message, rules, matched strings) is looked in, not labels.</> })
      }
      return undefined
    },
    [addFilter, removeFilter, say, run.state, reopen]
  )
  const removeOne = useCallback(
    async (f: ExclusionFilterInfo) => {
      reopen((await removeFilter(f.id))?.rev)
      say({ tone: 'info', text: <>Removed the filter {quote(f.text)}. The findings that contain it are listed again, unless another filter hides them.</>, undo: async () => reopen((await addFilter(f.text)).state?.rev) })
    },
    [removeFilter, addFilter, say, reopen]
  )
  const removeAll = useCallback(async () => {
    const before = triage.state?.filters ?? []
    reopen((await clearFilters())?.rev)
    say({
      tone: 'info',
      text: <>Removed {plural(before.length, 'filter')}. Every finding is listed again.</>,
      undo: async () => {
        for (const f of before) reopen((await addFilter(f.text)).state?.rev)
      }
    })
  }, [triage.state, clearFilters, addFilter, say, reopen])
  /**
   * Filter sets. Export writes this scan's filters to a file; Import reads one, checks all of it and shows what it would do before
   * anything is applied, then adds its new filters in one step, with one Undo for the whole import.
   */
  const [exportOpen, setExportOpen] = useState(false)
  const [importing, setImporting] = useState<{ preview: FilterImportPreview; busy?: boolean; error?: string } | { refused: string; file?: string } | null>(null)
  const startImport = useCallback(async () => {
    const r = await window.lab.importFilters(id)
    if ('cancelled' in r) return
    if ('error' in r) setImporting({ refused: r.error, file: r.file })
    else setImporting({ preview: r.preview })
  }, [id])
  const closeImport = useCallback(() => {
    if (importing && 'preview' in importing) void window.lab.cancelFilterImport(importing.preview.token)
    setImporting(null)
  }, [importing])
  const runImport = useCallback(async () => {
    if (!importing || !('preview' in importing)) return
    const { preview } = importing
    setImporting({ preview, busy: true })
    const r = await applyImport(preview.token)
    reopen(r.state?.rev)
    if (!r.ok) return setImporting({ preview, error: r.error ?? 'The filters could not be imported.' })
    setImporting(null)
    const added = r.added ?? []
    const addedRules = r.addedRules ?? []
    const from = preview.name ? `“${preview.name}”` : preview.file
    const what = [added.length > 0 ? plural(added.length, 'filter') : '', addedRules.length > 0 ? plural(addedRules.length, 'rule with hidden matches', 'rules with hidden matches') : ''].filter(Boolean).join(' and ')
    const withRules = preview.totalRules > 0
    const nSkipped = r.skipped ?? 0
    const skipped = nSkipped > 0 ? ` ${withRules ? plural(nSkipped, 'filter or rule', 'filters and rules') : plural(nSkipped, 'filter')} ${nSkipped === 1 ? 'was' : 'were'} set already.` : ''
    const kept = r.kept ?? 0
    const keptText =
      kept === 0
        ? ''
        : withRules
          ? ` ${plural(kept, 'relevant finding')} ${kept === 1 ? 'stays' : 'stay'} in the list.`
          : ` ${plural(kept, 'relevant finding')} contain${kept === 1 ? 's' : ''} their text and ${kept === 1 ? 'stays' : 'stay'} in the list.`
    const hid = r.newlyHidden ?? 0
    const levels = r.newlyHiddenBySeverity ? bySeverityText(r.newlyHiddenBySeverity) : ''
    say({
      tone: (r.newlyHiddenBySeverity?.Alert ?? 0) > 0 ? 'warning' : 'info',
      text: (
        <>
          Imported {what || 'nothing new'} from {from}.{' '}
          {hid > 0 ? `They hide ${plural(hid, 'finding')}${levels ? ` (${levels})` : ''}.` : 'They hide no finding yet.'}
          {keptText}
          {isActive(run.state) ? (withRules ? ' Findings that arrive are hidden by them too.' : ' Findings that arrive and contain their text are hidden too.') : ''}
          {skipped}
        </>
      ),
      undo: async () => reopen((await undoImport(added, addedRules))?.rev),
      filters: true
    })
  }, [importing, applyImport, undoImport, say, reopen, run.state])
  /** Marks a finding relevant or takes the mark off, by its number and its key. A refusal (it is not that finding any more) is said. */
  const mark = useCallback(
    async (seq: number, on: boolean, key?: string) => {
      const refused = await setRelevant(seq, on, key)
      if (refused) say({ tone: 'warning', text: refused })
      return !refused
    },
    [setRelevant, say]
  )
  /** Marks a finding relevant, or takes the mark off. A relevant finding moves to the top of the list, so the change is also spoken. */
  const toggleRelevant = useCallback(
    (row: FindingRow) => {
      const on = !row.relevant
      void mark(row.seq, on, row.key)
      // A screen reader speaks a live region when its text changes: the same words twice in a row need a difference.
      announceFlip.current = !announceFlip.current
      setAnnounce(
        (on
          ? `Marked ${visibleText(row.name)} relevant. It stays in its place until the list is sorted, filtered or refreshed; then relevant findings are listed first.`
          : `Took the relevant mark off ${visibleText(row.name)}.`) + (announceFlip.current ? '' : ' ')
      )
    },
    [mark]
  )
  /** What the reasons of a finding offer for the rule behind each: its findings, deactivating it, activating it again. */
  const onRule = useCallback(
    (key: string, action: 'show' | 'off' | 'on') => {
      if (action === 'show') return showRule(key)
      const was = triage.state?.rules.find((r) => r.key === key)?.createdAt
      void setRuleOff(key, action === 'off', was)
    },
    [showRule, setRuleOff, triage.state]
  )
  const onSort = (k: FindingSort) => {
    if (k === sort) setDir(dir === 'asc' ? 'desc' : 'asc')
    else {
      setSort(k)
      setDir(DEFAULT_DIR[k])
    }
    refresh()
  }
  const open = useCallback((row: { seq: number }, tab?: PanelTab) => {
    setSelected(row.seq)
    if (tab) setPanelTab(tab)
  }, [])
  const close = useCallback(() => {
    setSelected(null)
    window.requestAnimationFrame(() => scrollerRef.current?.focus())
  }, [])

  const finished = !isActive(run.state) && run.state !== 'Queued'
  const clean = run.state === 'Completed' && run.issueCount === 0
  const nFilters = triage.state?.filters.length ?? 0
  const nRules = triage.state?.rules.length ?? 0
  const hiders = [nFilters > 0 ? plural(nFilters, 'filter') : '', nRules > 0 ? plural(nRules, 'rule') : ''].filter(Boolean).join(' and ') || 'filters'
  let empty
  if (total === 0) {
    empty = !finished ? (
      <EmptyState icon={Radar} title="No findings yet">
        Findings appear here as THOR reports them.
      </EmptyState>
    ) : clean ? (
      <EmptyState icon={CircleCheck} title="No findings">
        The scan completed and THOR reported no scan issues.
      </EmptyState>
    ) : (
      <EmptyState
        icon={CircleAlert}
        title="No findings, but this is not a clean result"
        actions={
          run.issueCount > 0 ? (
            <LinkButton href={hrefFor({ name: 'run', id, tab: 'issues' })}>View scan issues</LinkButton>
          ) : undefined
        }
      >
        {run.state === 'Completed' || run.state === 'Completed with issues'
          ? 'The scan reported issues that may have limited its coverage, so the absence of findings does not mean the evidence is clean.'
          : 'The scan did not finish, so parts of the evidence were not examined.'}
      </EmptyState>
    )
  } else {
    empty = (
      <EmptyState
        icon={ListFilter}
        title={filtersActive ? 'No findings match the search and the chips' : 'Every finding is hidden'}
        actions={
          <>
            {filtersActive && <Button onClick={clear}>Reset view</Button>}
            {hiddenByText > 0 && <Button onClick={() => setFiltersOpen(true)}>Show the hiding filters</Button>}
            {ruleOff && hiddenByText > 0 && <Button onClick={() => reviewRule(ruleOff.key)}>Show what the rule hides</Button>}
          </>
        }
      >
        {filtersActive
          ? `Nothing in this scan matches the search, the level, the module, the rule or the chips above.${hiddenByText > 0 ? ` ${plural(hiddenByText, 'finding')} ${hiddenByText === 1 ? 'is' : 'are'} hidden by filters or hidden rule matches.` : ''}`
          : `${total === 1 ? 'The finding' : `All ${plural(total, 'finding')}`} in this scan ${total === 1 ? 'is' : 'are'} hidden by ${hiders}. Remove a filter or show the matches of a rule to list ${total === 1 ? 'it' : 'them'} again.`}
      </EmptyState>
    )
  }

  return (
    <section className="findings" aria-label="Findings" ref={sectionRef}>
      {linkError && <Banner tone="warning">{linkError}</Banner>}
      {pages.loadError && (
        <div className="fsave" data-noselmenu>
          <Banner
            tone="error"
            title="Findings could not be read"
            actions={
              <Button size="sm" onClick={pages.retry}>
                Try again
              </Button>
            }
          >
            {pages.loadError}
          </Banner>
        </div>
      )}
      {/* Decisions and notes that are not saved: said above the list for as long as it is so, not only in the Hidden panel. */}
      {triage.state?.saveError && (
        <div className="fsave" data-noselmenu>
          <Banner
            tone="error"
            title="Your decisions about this scan are not saved"
            actions={
              <Button size="sm" onClick={() => void triage.retry()}>
                Try again
              </Button>
            }
          >
            {triage.state.saveError} Stars and filters work until THOR UI is closed. Export a handover to keep the findings you marked relevant.
          </Banner>
        </div>
      )}
      {triage.state?.notesLocked && (
        <div className="fsave" data-noselmenu>
          <Banner tone="error" title="Analyst notes cannot be saved for this scan">
            {triage.state.notesProblem}
          </Banner>
        </div>
      )}
      {failedNotes.length > 0 && (
        <div className="fsave" data-noselmenu>
          <Banner
            tone="error"
            title={failedNotes.length === 1 ? 'A note is not saved' : `${failedNotes.length} notes are not saved`}
            actions={
              <Button
                size="sm"
                onClick={() => {
                  setSelected(failedNotes[0].seq)
                  setPanelTab('notes')
                }}
              >
                Open {failedNotes.length === 1 ? 'the note' : 'the first'}
              </Button>
            }
          >
            {failedNotes[0].error} The text is kept, unsaved, while THOR UI is open.
          </Banner>
        </div>
      )}
      <div className="fbar" data-noselmenu>
        <FilterChips<SevFilter>
          label="Filter by severity"
          value={severity}
          onChange={(v) => {
            setSeverity(v)
            refresh()
          }}
          options={[
            { value: 'all', label: 'All', count: total },
            { value: 'Alert', label: 'Alerts', count: run.counts.Alert },
            { value: 'Warning', label: 'Warnings', count: run.counts.Warning },
            { value: 'Notice', label: 'Notices', count: run.counts.Notice }
          ]}
        />
        {((triage.state?.relevant ?? 0) > 0 || onlyRelevant) && (
          <button
            type="button"
            className="chip chip--mark"
            aria-pressed={onlyRelevant}
            title="List only the findings you marked relevant"
            onClick={() => {
              setOnlyRelevant((v) => !v)
              setReviewing(null)
              refresh()
            }}
          >
            <Ic as={Star} size={14} />
            Relevant
            <span className="n">{formatCount(triage.state?.relevant ?? 0)}</span>
          </button>
        )}
        {((triage.state?.noted ?? 0) > 0 || withNotes) && (
          <button
            type="button"
            className="chip"
            aria-pressed={withNotes}
            title="List only the findings you wrote an analyst note on"
            onClick={() => {
              setWithNotes((v) => !v)
              setReviewing(null)
              refresh()
            }}
          >
            <Ic as={StickyNote} size={14} />
            With notes
            <span className="n">{formatCount(triage.state?.noted ?? 0)}</span>
          </button>
        )}
        {rule && (
          <span className="chip chip--rule" aria-label={`Only the findings of the rule ${ruleName(rule)}`}>
            <Ic as={ScrollText} size={14} />
            <span className="chip--rule__name mono" title={`Only the findings of the rule ${ruleName(rule)}`}>
              {ruleName(rule)}
            </span>
            <button type="button" className="chip__x" aria-label="Show the findings of all rules" title="Show the findings of all rules" onClick={() => showRule(null)}>
              <Ic as={X} size={12} />
            </button>
          </span>
        )}
        <div className="searchbox fbar__search">
          <Ic as={Search} size={16} />
          <input className="input input--sm" type="search" aria-label="Search findings" placeholder="Search path, message, module, rule or hash" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} style={{ height: 28 }} />
        </div>
        {pages.modules.length > 1 && (
          <select
            className="select select--sm"
            style={{ width: 150 }}
            aria-label="Filter by module"
            value={module}
            onChange={(e) => {
              setModule(e.target.value)
              refresh()
            }}
          >
            <option value="">All modules</option>
            {pages.modules.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        )}
        <HiddenButton state={triage.state} open={filtersOpen} onToggle={() => setFiltersOpen((o) => !o)} controls="exclusion-filters" ringing={ringing} />
        {filtersActive && (
          <Button variant="ghost" size="sm" icon={X} onClick={clear} title="Clear the search, the level, the module, the rule and the Relevant and With notes chips. The filters and hidden rule matches that hide findings stay (see Hidden).">
            Reset view
          </Button>
        )}
        <span className="fbar__count" role="status" aria-live={isActive(run.state) && !filtersActive ? 'off' : 'polite'}>
          {filtersActive || hiddenByText > 0 ? `${formatCount(pages.filtered)} of ${formatCount(total)} shown` : `${formatCount(total)} ${total === 1 ? 'finding' : 'findings'}`}
        </span>
      </div>
      {filtersOpen && triage.state && (
        <ExclusionPanel
          id="exclusion-filters"
          state={triage.state}
          reviewing={reviewing}
          onAdd={(text) => filterOut(text, true)}
          onReview={review}
          onRemove={removeOne}
          onClear={() => setConfirmAll(true)}
          onImport={() => void startImport()}
          onExport={() => setExportOpen(true)}
          reviewingRule={reviewingRule}
          onReviewRule={(r) => reviewRule(r.key)}
          onActivateRule={activateOne}
        />
      )}
      {exportOpen && <ExportFiltersDialog runId={id} count={triage.state?.filters.length ?? 0} rules={triage.state?.rules.length ?? 0} onClose={() => setExportOpen(false)} />}
      {importing && 'preview' in importing && (
        <ImportPreviewDialog preview={importing.preview} running={isActive(run.state)} busy={!!importing.busy} error={importing.error} onImport={() => void runImport()} onClose={closeImport} />
      )}
      {importing && 'refused' in importing && <ImportRefusedDialog file={importing.file} error={importing.refused} onClose={() => setImporting(null)} />}
      {/* A message about what was just done, between the filter bar and the list. It stays for a moment and folds away. */}
      <div className="fnotice" data-open={noticeOpen || undefined} data-noselmenu>
        <div className="fnotice__clip">
          {notice && (
            <div className="fnotice__bar" key={notice.id} ref={noticeBar}>
              <Banner
                tone={notice.tone}
                actions={
                  <>
                    {notice.undo && (
                      <Button
                        size="sm"
                        onClick={async () => {
                          dismiss()
                          scrollerRef.current?.focus()
                          await notice.undo?.()
                        }}
                      >
                        Undo
                      </Button>
                    )}
                    {notice.review && (
                      <Button
                        size="sm"
                        icon={Eye}
                        title="Show the findings this filter hides"
                        onClick={() => {
                          setOnlyRelevant(false)
                          setReviewing(notice.review ?? null)
                          dismiss()
                          scrollerRef.current?.focus()
                        }}
                      >
                        Review
                      </Button>
                    )}
                    {notice.reviewRule && (
                      <Button
                        size="sm"
                        icon={Eye}
                        title="Show the findings this rule hides"
                        onClick={() => {
                          reviewRule(notice.reviewRule!)
                          dismiss()
                          scrollerRef.current?.focus()
                        }}
                      >
                        Review
                      </Button>
                    )}
                    {notice.filters && !filtersOpen && (
                      <Button size="sm" onClick={() => setFiltersOpen(true)}>
                        Show filters
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      icon={X}
                      aria-label="Dismiss"
                      onClick={() => {
                        leave(true)
                        scrollerRef.current?.focus()
                      }}
                    />
                  </>
                }
              >
                {notice.text}
              </Banner>
            </div>
          )}
        </div>
      </div>
      {reviewed && (
        <div className="fnew" data-noselmenu>
          <Banner
            tone="info"
            actions={
              <Button size="sm" onClick={() => setReviewing(null)}>
                Back to the list
              </Button>
            }
          >
            The list shows what the filter {quote(reviewed.text)} hides: every finding that contains it. Mark a finding relevant to keep it in the normal list, or remove the filter.
          </Banner>
        </div>
      )}
      {reviewedRule && (
        <div className="fnew" data-noselmenu>
          <Banner
            tone="info"
            actions={
              <>
                <Button size="sm" onClick={() => setReviewingRule(null)}>
                  Back to the list
                </Button>
              </>
            }
          >
            The list shows the hidden matches of {quoteRule(reviewedRule.key)}: its findings that no other rule matched whose matches are not hidden. Mark a finding relevant to keep it in the normal list, or show the rule’s matches again.
          </Banner>
        </div>
      )}
      {ruleOff && !reviewedRule && (
        <div className="fnew" data-noselmenu>
          <Banner
            tone="info"
            actions={
              ruleOff.hides > 0 ? (
                <Button size="sm" icon={Eye} onClick={() => reviewRule(ruleOff.key)}>
                  Look at hidden matches
                </Button>
              ) : undefined
            }
          >
            The matches of {quoteRule(ruleOff.key)} are hidden. The list shows only those of its findings that another rule matched too whose matches are not hidden, and the relevant ones.
          </Banner>
        </div>
      )}
      {arrivedHidden && (
        <div className="fnew" data-noselmenu>
          <Banner
            tone="warning"
            title={`${arrivedHidden.rule ? 'Hiding the matches of a rule' : 'A filter'} hid ${bySeverityText({ Alert: arrivedHidden.Alert, Warning: arrivedHidden.Warning, Notice: 0 })} that arrived since it was set`}
            actions={
              <>
                {(triage.state?.filters.some((f) => f.id === arrivedHidden.filter) || triage.state?.rules.some((r) => r.key === arrivedHidden.rule)) && (
                  <Button
                    size="sm"
                    icon={Eye}
                    onClick={() => {
                      if (arrivedHidden.rule) reviewRule(arrivedHidden.rule)
                      else if (arrivedHidden.filter) {
                        setOnlyRelevant(false)
                        setReviewingRule(null)
                        setReviewing(arrivedHidden.filter)
                      }
                      setArrivedHidden(null)
                    }}
                  >
                    Review
                  </Button>
                )}
                <Button variant="ghost" size="sm" iconOnly icon={X} aria-label="Dismiss" onClick={() => setArrivedHidden(null)} />
              </>
            }
          >
            They are not in the list. Review shows what {arrivedHidden.rule ? 'the rule' : 'the filter'} hides; mark a finding relevant to keep it in the list.
          </Banner>
        </div>
      )}
      {pending > 0 && (
        <div className="fnew">
          <Banner
            tone="info"
            actions={
              <Button size="sm" onClick={refresh}>
                Show new findings
              </Button>
            }
          >
            {plural(pending, 'new finding')} arrived{nFilters + nRules > 0 ? ' (the filters and hidden rule matches may hide some of them)' : ''}. Your list stays in place until you refresh it.
          </Banner>
        </div>
      )}
      <div className="fbody" ref={bodyRef}>
        <FindingGrid
          total={pages.filtered}
          loading={pages.loading || (!pages.ready && total > 0)}
          getRow={pages.getRow}
          ensure={pages.ensure}
          sort={sort}
          dir={dir}
          onSort={onSort}
          selectedSeq={selected}
          onOpen={open}
          onRelevant={toggleRelevant}
          relevantCount={pages.relevant}
          onEscape={() => selected !== null && close()}
          resetKey={`${id}|${severity}|${module}|${search}|${sort}|${dir}|${onlyRelevant}|${withNotes}|${reviewing}|${rule}|${reviewingRule}`}
          version={pages.version}
          locate={locate}
          initialPlace={place.current}
          onPlace={onPlace}
          scrollerRef={scrollerRef}
          onActivity={() => (lastActivity.current = Date.now())}
          empty={empty}
        />
        {selected !== null && mode === 'side' && (
          <>
            <Resizer width={width} min={340} max={maxPanel} onChange={setPanelW} onCommit={commitWidth} />
            <ErrorBoundary resetKey={`${selected}|${panelTab}`} label="The details panel" fallback={(e, reset) => (
              <aside className="dpanel" style={{ width }} role="alert">
                <div className="dpanel__body">
                  <p className="status status--err">The details of this finding could not be displayed.</p>
                  <p className="mono faint">{e.message}</p>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Button onClick={reset}>Try again</Button>
                    <Button onClick={close}>Close</Button>
                  </div>
                </div>
              </aside>
            )}>
              <FindingPanel runId={id} seq={selected} rev={rev} tab={panelTab} onTab={setPanelTab} mode="side" onClose={close} onRelevant={(on, key) => void mark(selected, on, key)} onRule={onRule} style={{ width }} />
            </ErrorBoundary>
          </>
        )}
      </div>
      {selected !== null && mode === 'drawer' && (
        <ErrorBoundary resetKey={`${selected}|${panelTab}`} label="The details panel">
          <FindingPanel runId={id} seq={selected} rev={rev} tab={panelTab} onTab={setPanelTab} mode="drawer" onClose={close} onRelevant={(on, key) => void mark(selected, on, key)} onRule={onRule} />
        </ErrorBoundary>
      )}
      {confirmAll && (
        <ConfirmDialog
          title={`Remove all ${nFilters} filters?`}
          tone="primary"
          confirmLabel="Remove all"
          cancelLabel="Keep the filters"
          onClose={() => setConfirmAll(false)}
          onConfirm={() => {
            setConfirmAll(false)
            void removeAll()
          }}
        >
          Every finding they hide is listed again. The findings you marked relevant stay as they are.
        </ConfirmDialog>
      )}
      <p className="meta fkeys" id="fgrid-keys" data-noselmenu>
        In the list: <kbd>↑</kbd> <kbd>↓</kbd> move (open details move along), <kbd>Enter</kbd> opens the details, <kbd>M</kbd> marks relevant (or takes the mark off), <kbd>Esc</kbd> closes the details. Select text to copy it or filter it out.
      </p>
      <SelectionMenu scope={sectionRef} onFilterOut={(text) => void filterOut(text)} />
      <span className="sr-only" role="status">
        {announce}
      </span>
    </section>
  )
}
