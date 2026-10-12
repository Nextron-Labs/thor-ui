import { CircleAlert, CircleCheck, CircleX, Info, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Ic } from './Ic'

const TONES: Record<string, { cls: string; icon: LucideIcon }> = {
  info: { cls: 'banner--info', icon: Info },
  warning: { cls: 'banner--warning', icon: CircleAlert },
  error: { cls: 'banner--error', icon: CircleX },
  success: { cls: 'banner--success', icon: CircleCheck },
  neutral: { cls: '', icon: Info }
}

export function Banner({ tone = 'neutral', title, children, actions }: { tone?: 'info' | 'warning' | 'error' | 'success' | 'neutral'; title?: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  const t = TONES[tone]
  return (
    <div className={`banner ${t.cls}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Ic as={t.icon} className="banner__icon" size={18} />
      <div className="banner__body">
        {title && <div className="banner__title">{title}</div>}
        {children && <div className={title ? 'muted' : undefined}>{children}</div>}
      </div>
      {actions && <div className="banner__actions">{actions}</div>}
    </div>
  )
}
