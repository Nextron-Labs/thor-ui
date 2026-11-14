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

/**
 * `reason`: why the button is switched off. With it, a switched-off button stays reachable: it is marked aria-disabled instead of
 * disabled, so the keyboard can reach it, a screen reader reads the reason as its description and the pointer shows it as a tooltip. A
 * `disabled` button gets no pointer events and no focus, so a reason put in its `title` was never seen (audit M-58). Where the reason is
 * the way out of a dead end, the page says it in visible text as well.
 */
export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  iconOnly,
  loading,
  children,
  className,
  onClick,
  ref,
  reason,
  disabled,
  title,
  ...rest
}: Common & { loading?: boolean; ref?: Ref<HTMLButtonElement>; reason?: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const held = !!disabled && !!reason
  return (
    <button
      ref={ref}
      type="button"
      className={cls(variant, size, iconOnly, className)}
      aria-busy={loading || undefined}
      disabled={held ? undefined : disabled}
      aria-disabled={held || undefined}
      title={held ? reason : title}
      onClick={(e) => {
        if (loading || held) return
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
