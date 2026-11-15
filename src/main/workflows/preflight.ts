import { placedSteps } from '../../shared/workflow/steps'
import type { WorkflowDefinition, WorkflowIssue } from '../../shared/workflow/types'
import { findBinary, knownLicense, listLicenseFiles } from '../thor'

/**
 * What would make every scan of a workflow fail, checked once before it starts (audit L-56: a missing THOR folder or license was said for each
 * item, 40 times for 40 hosts). Only what is known without running THOR: the folder, the program in it, a license file, and the answer THOR
 * gave about the license the last time it was asked.
 */
export function thorPreflight(def: WorkflowDefinition, thorDir: string): WorkflowIssue[] {
  if (!placedSteps(def).some((p) => p.step.kind === 'thor-scan')) return []
  const issue = (message: string): WorkflowIssue[] => [{ message, severity: 'error' }]
  if (!thorDir) return issue('No THOR folder has been chosen yet, and this workflow runs THOR scans. Choose the THOR folder in Settings, then start it.')
  if (!findBinary(thorDir)) return issue(`No THOR executable found in ${thorDir}, and this workflow runs THOR scans. Choose the THOR folder in Settings, then start it.`)
  if (!listLicenseFiles(thorDir).length) return issue(`No THOR license in ${thorDir}, and this workflow runs THOR scans. Import a license in Settings, then start it.`)
  const known = knownLicense(thorDir)
  // Settings says why, with THOR's own words.
  if (known && !known.usable && !known.busy) return issue(`THOR could not be used with the licenses in ${thorDir} when it was last asked. Settings says why; fix that, then start the workflow.`)
  return []
}
