import { Fragment } from 'react'

/** A path that wraps after its separators, so a long one breaks between folders rather than inside a name. */
export function BreakablePath({ value, className = '' }: { value: string; className?: string }) {
  return (
    <span className={className}>
      {value.split(/(?<=[\\/])/).map((part, i) => (
        <Fragment key={i}>
          {part}
          <wbr />
        </Fragment>
      ))}
    </span>
  )
}
