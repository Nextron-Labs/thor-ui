import { Download, Eye, EyeOff, Plus, Upload, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { formatCount, plural } from '../../../shared/format'
import { filterLabel, parseFilterText } from '../../../shared/triage'
import type { DeactivatedRuleInfo, ExclusionFilterInfo, Severity, TriageState } from '../../../shared/types'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { Ic } from '../../ui/Ic'

/**
 * The button in the filter bar that says the list is filtered by text, and how many filters do it. It is there with no filters too, so
 * the feature can be found; with filters it is marked, because a list with findings left out must never look like the whole scan.
 * `ringing`: it lights up for a moment, when the message about a filter has gone, to say that the filters can be looked at here.
 */
export function HiddenButton({ state, open, onToggle, controls, ringing }: { state: TriageState | null; open: boolean; onToggle(): void; controls: string; ringing?: boolean }) {
  const filters = state?.filters.length ?? 0
  const rules = state?.rules.length ?? 0
  const hidden = state?.hidden ?? 0
  const by = [filters > 0 ? plural(filters, 'filter') : '', rules > 0 ? plural(rules, 'rule') : ''].filter(Boolean).join(' and ')
  const title =
    filters + rules === 0
      ? 'Hide findings by text. Select text in a finding and choose Filter out, or hide the matches of a noisy rule in Matching rules.'
      : `${by} hide ${plural(hidden, 'finding')}. Show them, to look at them or remove one.`
  return (
    <button
      type="button"
      className="btn btn--sm xbtn"
      data-active={filters + rules > 0 || undefined}
      data-ringing={ringing || undefined}
      aria-expanded={open}
      aria-controls={controls}
      aria-label={state ? `Hidden: ${plural(hidden, 'finding')}, by ${by || plural(0, 'filter')}` : 'Hidden by filters'}
      title={title}
      onClick={onToggle}
    >
      <Ic as={EyeOff} />
      Hidden
      {/* How many findings are hidden, like the counts of the chips beside it (the filters are counted in the list they open). */}
      {state && <span className="n">{formatCount(hidden)}</span>}
    </button>
  )
}

/** The findings of a filter by level, in words: "3 Alerts, 5 Warnings, 120 Notices". */
export const bySeverityText = (s: Record<Severity, number>): string =>
  (['Alert', 'Warning', 'Notice'] as const)
    .filter((k) => s[k] > 0)
    .map((k) => `${formatCount(s[k])} ${k}${s[k] === 1 ? '' : 's'}`)
    .join(', ')

/** One filter: its text (one line per part), how many findings contain it, a way to look at them, and a way to remove it. */
function FilterChip({ filter, reviewing, onReview, onRemove }: { filter: ExclusionFilterInfo; reviewing: boolean; onReview(f: ExclusionFilterInfo): void; onRemove(f: ExclusionFilterInfo): void }) {
  const parts = filter.text.split('\n')
  const label = filterLabel(filter.text)
  return (
    <li className="xchip" data-reviewing={reviewing || undefined}>
      <span className="xchip__text" title={`Hides findings that contain ${parts.length > 1 ? 'all of: ' : ''}${label}`}>
        {parts.map((p, i) => (
          <span key={i}>
            {i > 0 && <span className="xchip__and"> + </span>}
            <code>{p}</code>
          </span>
        ))}
      </span>
      <span className="xchip__n" title={`${plural(filter.hides, 'finding')} contain${filter.hides === 1 ? 's' : ''} this text`}>
        {/* By level in words, not only in a tooltip: a filter that takes Alerts or Warnings with it is to be seen. */}
        {filter.hides > 0 ? bySeverityText(filter.bySeverity) : 'no findings'}
      </span>
      <button
        type="button"
        className="xchip__x"
        aria-pressed={reviewing}
        aria-label={`Show the findings that ${label} hides`}
        title={reviewing ? 'Back to the list' : 'Show the findings this filter hides, to check them or to mark one relevant'}
        disabled={filter.hides === 0}
        onClick={() => onReview(filter)}
      >
        <Ic as={Eye} size={14} />
      </button>
      <button type="button" className="xchip__x" aria-label={`Remove the filter ${label}`} title="Remove this filter: the findings it hides are listed again" onClick={() => onRemove(filter)}>
        <Ic as={X} size={14} />
      </button>
    </li>
  )
}

/** One rule whose matches are hidden: its name and type, how many findings that hides, a way to look at them, and a way to show its matches again. */
function RuleChip({ rule, reviewing, onReview, onActivate }: { rule: DeactivatedRuleInfo; reviewing: boolean; onReview(r: DeactivatedRuleInfo): void; onActivate(r: DeactivatedRuleInfo): void }) {
  return (
    <li className="xchip" data-reviewing={reviewing || undefined}>
      <span className="xchip__text" title={`${rule.kind}. Its matches are hidden: its findings leave the list, except those another rule matched too whose matches are not hidden.`}>
        <code>{rule.name}</code>
        <span className="xchip__kind">{rule.kind}</span>
      </span>
      <span className="xchip__n" title={`${plural(rule.findings, 'finding')} matched this rule; ${formatCount(rule.hides)} of them no other rule matched whose matches are not hidden`}>
        {rule.findings === 0 ? 'no findings' : rule.hides > 0 ? bySeverityText(rule.bySeverity) : `none of ${formatCount(rule.findings)}: other rules matched them too`}
      </span>
      <button
        type="button"
        className="xchip__x"
        aria-pressed={reviewing}
        aria-label={`Look at the hidden matches of ${rule.name}`}
        title={reviewing ? 'Back to the list' : 'Look at the findings hidden with this rule, to check them or to mark one relevant'}
        disabled={rule.hides === 0}
        onClick={() => onReview(rule)}
      >
        <Ic as={Eye} size={14} />
      </button>
      <button type="button" className="xchip__x" aria-label={`Show the matches of ${rule.name} again`} title="Show its matches again: the findings hidden with it are listed again" onClick={() => onActivate(rule)}>
        <Ic as={X} size={14} />
      </button>
    </li>
  )
}

/**
 * The filters in force, one under the other as chips, each with the number of findings it hides and an X; a field to add one by typing
 * (the keyboard way to do what Filter out does with a selection); how many findings are hidden; and what the saved file says if it
 * could not be used. It opens under the filter bar and closes again, so the expressions take room only while they are looked at.
 */
export function ExclusionPanel({
  id,
  state,
  reviewing,
  onAdd,
  onReview,
  onRemove,
  onClear,
  onImport,
  onExport,
  reviewingRule,
  onReviewRule,
  onActivateRule
}: {
  id: string
  state: TriageState
  /** The filter whose findings the list shows now. */
  reviewing: string | null
  onAdd(text: string): Promise<string | undefined>
  onReview(f: ExclusionFilterInfo): void
  onRemove(f: ExclusionFilterInfo): void
  onClear(): void
  /** Reads a filter set file into this scan (a preview first). */
  onImport(): void
  /** Writes this scan's filters to a filter set file. */
  onExport(): void
  /** The deactivated rule whose findings the list shows now. */
  reviewingRule: string | null
  onReviewRule(r: DeactivatedRuleInfo): void
  onActivateRule(r: DeactivatedRuleInfo): void
}) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const parsed = parseFilterText(text)
    if (!parsed.ok) return setError(parsed.error)
    setBusy(true)
    const problem = await onAdd(text)
    setBusy(false)
    setError(problem)
    if (!problem) setText('')
  }
  const { filters, rules, hidden, keptVisible } = state
  const by = [filters.length > 0 ? plural(filters.length, 'filter') : '', rules.length > 0 ? plural(rules.length, 'rule') : ''].filter(Boolean).join(' and ')
  return (
    <section id={id} className="xpanel" aria-label="Filters that hide findings" data-noselmenu>
      <div className="xpanel__head">
        <h2 className="xpanel__title">{rules.length > 0 ? 'Hidden by filters and rules' : 'Hidden by filters'}</h2>
        <p className="meta xpanel__sub">
          <span role="status">{by ? `${plural(hidden, 'finding')} hidden by ${by}.` : 'No filters.'}</span> A finding that contains the text of a filter is left out of the list
          {rules.length > 0 ? ', and so is one whose rules all have their matches hidden' : ''}. Findings you marked relevant are never left out.
        </p>
        <div className="xpanel__tools">
          {/* Filter sets: the filters of one case, used again in the scans of the next ones. */}
          <Button size="sm" icon={Upload} onClick={onImport} title="Add the filters and hidden rule matches of a filter set file (.thor-filters.json) to this scan. You see what they would hide first.">
            Import…
          </Button>
          <Button
            size="sm"
            icon={Download}
            onClick={onExport}
            disabled={filters.length === 0 && rules.length === 0}
            reason="There is nothing to export yet: add a filter, or hide the matches of a rule, first."
            title="Write the filters and hidden rule matches of this scan to a file, to import into the scans of other cases"
          >
            Export…
          </Button>
          {filters.length > 1 && (
            <Button variant="ghost" size="sm" onClick={onClear}>
              Remove all
            </Button>
          )}
        </div>
      </div>
      {filters.length === 0 ? (
        <p className="muted xpanel__empty">Select text in the list or in the details of a finding and choose <strong>Filter out</strong>: every finding that contains it is hidden. You can also type a text below.</p>
      ) : (
        <ul className="xlist" aria-label="Filters">
          {filters.map((f) => (
            <FilterChip key={f.id} filter={f} reviewing={reviewing === f.id} onReview={onReview} onRemove={onRemove} />
          ))}
        </ul>
      )}
      {rules.length > 0 && (
        <>
          <h3 className="xpanel__subtitle">Rules with hidden matches</h3>
          <ul className="xlist" aria-label="Rules with hidden matches">
            {rules.map((r) => (
              <RuleChip key={r.key} rule={r} reviewing={reviewingRule === r.key} onReview={onReviewRule} onActivate={onActivateRule} />
            ))}
          </ul>
        </>
      )}
      <form className="xadd" onSubmit={submit}>
        <input
          className="input input--sm"
          aria-label="Text to hide"
          aria-invalid={!!error || undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          placeholder="Hide findings that contain…"
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setError(undefined)
          }}
          maxLength={1000}
        />
        <Button type="submit" size="sm" icon={Plus} loading={busy} disabled={text.trim().length === 0}>
          Hide
        </Button>
      </form>
      {error && (
        <p className="field__error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
      <p className="meta xpanel__note">
        Not case sensitive, at least 3 characters. The text is looked for where the search box looks: the path, name and folder, THOR’s message, the module, the rules and reasons (with the first strings THOR matched), the line of a log finding and, from 8 characters on, the hashes. A text over several lines needs all of them.
      </p>
      {keptVisible > 0 && (
        <p className="meta xpanel__note">
          {plural(keptVisible, 'relevant finding')}{' '}
          {rules.length > 0 ? 'would be hidden by a filter or by hidden rule matches and' : `contain${keptVisible === 1 ? 's' : ''} the text of a filter and`} stay{keptVisible === 1 ? 's' : ''} in the list. They are marked with <Ic as={EyeOff} size={12} />.
        </p>
      )}
      {state.unmatched > 0 && (
        <p className="meta xpanel__note">
          {plural(state.unmatched, 'relevant mark')} belong{state.unmatched === 1 ? 's' : ''} to findings that are not in this scan’s log. They are kept in the saved file.
        </p>
      )}
      {state.problem && (
        <div className="xpanel__banner">
          <Banner tone="warning">{state.problem}</Banner>
        </div>
      )}
    </section>
  )
}
