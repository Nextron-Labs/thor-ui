import { ExternalLink } from 'lucide-react'
import { COMPARE_URL } from '../../shared/links'
import { hrefFor } from '../lib/router'
import { useLicenseView } from '../lib/store'
import { Banner } from './Banner'
import { LinkButton } from './Button'
import { Ic } from './Ic'

/**
 * The warning that goes with THOR Lite's free license, for the pages people start from: it is not for commercial use, and THOR Lite
 * does less than the full THOR. Nothing is shown for any other license.
 */
export function FreeLicenseNotice() {
  const view = useLicenseView()
  if (!view.lite) return null
  return (
    <div style={{ marginBottom: 'var(--s-4)' }}>
      <Banner
        tone="warning"
        title="Free THOR Lite license"
        actions={
          <>
            <LinkButton size="sm" href={hrefFor({ name: 'settings' })}>
              About this license
            </LinkButton>
            <LinkButton size="sm" href={COMPARE_URL} target="_blank" rel="noreferrer" aria-label="Compare the scanners and licenses on the Nextron website, opens in your browser">
              Compare scanners and licenses
              <Ic as={ExternalLink} size={14} />
            </LinkButton>
          </>
        }
      >
        This is only the free license. It does not allow commercial use, and it has limitations in functionality and in detection coverage.
      </Banner>
    </div>
  )
}
