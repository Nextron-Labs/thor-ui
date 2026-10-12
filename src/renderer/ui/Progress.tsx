/** Indeterminate by default; pass `percent` only when the scanner supplies a meaningful value. */
export function ActivityBar({ label = 'Scanning', percent, width, valueText, stale }: { label?: string; percent?: number; width?: number; valueText?: string; stale?: boolean }) {
  const determinate = typeof percent === 'number'
  return (
    <div
      className={`progress ${determinate ? '' : 'progress--indeterminate'} ${stale ? 'progress--stale' : ''}`}
      aria-valuetext={valueText}
      style={width ? { width } : undefined}
      role="progressbar"
      aria-label={label}
      aria-valuemin={determinate ? 0 : undefined}
      aria-valuemax={determinate ? 100 : undefined}
      aria-valuenow={determinate ? Math.floor(percent!) : undefined}
    >
      <span className="progress__fill" style={determinate ? { width: `${Math.max(0, Math.min(100, percent!))}%` } : undefined} />
    </div>
  )
}
