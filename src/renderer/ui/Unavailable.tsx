import { ExternalLink, Lock } from 'lucide-react'
import type { ReactNode } from 'react'
import { GET_STARTED_URL } from '../../shared/links'
import { Ic } from './Ic'

/**
 * Why a control is switched off and what it needs, with a way to get started. Always visible, not only a tooltip: a switched-off
 * control cannot be reached with the keyboard. The link opens in the browser (the main process allows exactly this address).
 */
export function Unavailable({ children }: { children: ReactNode }) {
  return (
    <span className="unavailable">
      <Ic as={Lock} size={13} />
      <span>
        {children}{' '}
        <a className="unavailable__link" href={GET_STARTED_URL} target="_blank" rel="noreferrer" aria-label="Get started with Nextron, opens in your browser">
          Get started
          <Ic as={ExternalLink} size={12} />
        </a>
      </span>
    </span>
  )
}
