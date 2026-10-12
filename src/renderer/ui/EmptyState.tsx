import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Ic } from './Ic'

export function EmptyState({ icon, title, children, actions }: { icon: LucideIcon; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="empty">
      <Ic as={icon} size={32} className="empty__icon" />
      <h2 className="empty__title">{title}</h2>
      {children && <p>{children}</p>}
      {actions && <div style={{ display: 'flex', gap: 8 }}>{actions}</div>}
    </div>
  )
}
