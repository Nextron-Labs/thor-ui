import { ExternalLink, Lock } from 'lucide-react'
import type { ReactNode } from 'react'
import { COMPARE_URL } from '../../shared/links'
import { Ic } from './Ic'

/**
 * Why a control is switched off and what it needs, with a link to the comparison of the scanners and licenses. Always visible, not only a
 * tooltip: a switched-off control cannot be reached with the keyboard. The link opens in the browser (the main process allows exactly this address).
 */
export function Unavailable({ children }: { children: ReactNode }) {
  return (
    <span className="unavailable">
      <Ic as={Lock} size={13} />
      <span>
        {children}{' '}
        <a className="unavailable__link" href={COMPARE_URL} target="_blank" rel="noreferrer" aria-label="Compare the scanners and licenses on the Nextron website, opens in your browser">
          Compare scanners and licenses
          <Ic as={ExternalLink} size={12} />
        </a>
      </span>
    </span>
  )
}
