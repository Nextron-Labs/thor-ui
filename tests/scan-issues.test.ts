import { describe, expect, it } from 'vitest'
import { bannerIssues, issuePlace } from '../src/renderer/lib/scanIssues'
import type { ValidationIssue } from '../src/shared/types'

// Every field of ValidationIssue, checked by the type: a new field does not compile here until it is listed.
const EVERY_FIELD = { roots: 1, mappings: 1, outputDir: 1, sourceHostname: 1, threads: 1, license: 1, excludes: 1, customFlags: 1, fileSizeLimit: 1 } satisfies Record<ValidationIssue['field'], 1>
const FIELDS = Object.keys(EVERY_FIELD) as ValidationIssue['field'][]

describe('where New scan shows what the main process refuses', () => {
  it('has a place for every field, with or without the original locations on the form', () => {
    for (const mappings of [true, false]) for (const f of FIELDS) expect(['field', 'banner']).toContain(issuePlace(f, { mappings }))
  })

  it('puts what has no control of its own in the banner: thor-util at work, a license check that could not run', () => {
    const issues: ValidationIssue[] = [
      { field: 'license', message: 'thor-util is updating THOR. Start the scan when it has finished.' },
      { field: 'sourceHostname', message: 'Enter the source host name' },
      { field: 'roots', message: 'Not readable: /x', index: 0 }
    ]
    expect(bannerIssues(issues, { mappings: true }).map((i) => i.message)).toEqual(['thor-util is updating THOR. Start the scan when it has finished.'])
  })

  it('shows a refusal of the original locations in the banner while the form does not show them', () => {
    const issue: ValidationIssue = { field: 'mappings', message: 'Original locations need a Forensic Lab license.' }
    expect(bannerIssues([issue], { mappings: false })).toEqual([issue])
    expect(bannerIssues([issue], { mappings: true })).toEqual([])
  })

  it('leaves the fields with a place of their own to the form', () => {
    const issues = FIELDS.filter((f) => !['license', 'threads', 'mappings'].includes(f)).map((field) => ({ field, message: field }))
    expect(bannerIssues(issues, { mappings: true })).toEqual([])
  })
})
