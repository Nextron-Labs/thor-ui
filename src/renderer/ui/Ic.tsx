import type { LucideIcon } from 'lucide-react'
import type { SVGAttributes } from 'react'

/** Outlined icon with the app's default stroke, hidden from assistive technology (labels carry the meaning). */
export function Ic({ as: C, size = 16, className = '', ...rest }: { as: LucideIcon; size?: number; className?: string } & Omit<SVGAttributes<SVGElement>, 'ref'>) {
  return <C size={size} strokeWidth={1.75} aria-hidden="true" focusable="false" className={`icon ${className}`.trim()} {...rest} />
}
