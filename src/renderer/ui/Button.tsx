import type { LucideIcon } from 'lucide-react'
import { LoaderCircle } from 'lucide-react'
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { Ic } from './Ic'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerOutline'

interface Common {
  variant?: Variant
  size?: 'md' | 'sm'
  icon?: LucideIcon
  /** Icon-only buttons must set aria-label. */
  iconOnly?: boolean
  children?: ReactNode
}

const cls = (v: Variant, size: string, iconOnly?: boolean, extra?: string) =>
  ['btn', v !== 'secondary' && `btn--${v === 'dangerOutline' ? 'danger-outline' : v}`, size === 'sm' && 'btn--sm', iconOnly && 'btn--icon', extra].filter(Boolean).join(' ')

export function Button({ variant = 'secondary', size = 'md', icon, iconOnly, loading, children, className, onClick, ref, ...rest }: Common & { loading?: boolean; ref?: Ref<HTMLButtonElement> } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      ref={ref}
      type="button"
      className={cls(variant, size, iconOnly, className)}
      aria-busy={loading || undefined}
      onClick={(e) => {
        if (loading) return
        onClick?.(e)
      }}
      {...rest}
    >
      {loading ? <Ic as={LoaderCircle} className="spinner" /> : icon && <Ic as={icon} />}
      {children}
    </button>
  )
}

/** A navigation link that looks like a button (used for routes such as New scan). */
export function LinkButton({ variant = 'secondary', size = 'md', icon, iconOnly, children, className, ...rest }: Common & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a className={cls(variant, size, iconOnly, className)} {...rest}>
      {icon && <Ic as={icon} />}
      {children}
    </a>
  )
}
