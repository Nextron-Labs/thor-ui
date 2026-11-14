import type { ValidationIssue } from '../../shared/types'

/** What the New scan page shows right now, as far as it decides where a problem can be shown. */
export interface ScanFormView {
  /** The original locations are on the form (the license includes them). */
  mappings: boolean
}

/**
 * Where the New scan page shows a problem the main process reports: next to the part of the form it is about, or, for what has no
 * control on the page (the license, thor-util at work, a check THOR could not complete) and for a part the page does not show right
 * now, in the banner at the top. Every field has an answer, so a refusal is never reported where nobody can see it.
 */
export function issuePlace(field: ValidationIssue['field'], view: ScanFormView): 'field' | 'banner' {
  switch (field) {
    case 'sourceHostname':
    case 'roots':
    case 'outputDir':
    case 'excludes':
    // Under the file size limit, in the Advanced section (which opens for it).
    case 'fileSizeLimit':
      return 'field'
    // The banner about the custom flags of Settings → Advanced.
    case 'customFlags':
      return 'field'
    case 'mappings':
      return view.mappings ? 'field' : 'banner'
    // The threads field shows its own check; a number it lets through and the main process refuses has no other place.
    case 'threads':
    case 'license':
      return 'banner'
  }
}

export const bannerIssues = (issues: ValidationIssue[], view: ScanFormView) => issues.filter((i) => issuePlace(i.field, view) === 'banner')
