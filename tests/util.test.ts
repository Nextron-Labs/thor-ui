import { describe, expect, it } from 'vitest'
import { thorState, utilSummary } from '../src/renderer/lib/signatures'
import { cleanLine, failureText, utilArgs } from '../src/main/util'
import type { ThorInfo } from '../src/shared/types'

describe('thor-util arguments', () => {
  it('update fetches the signatures of this folder', () => {
    expect(utilArgs('update', '/t', false)).toEqual(['update', '--path', '/t', '--license-path', '/t'])
  })

  it('upgrade stays on THOR 11 (without the constraint thor-util takes THOR 10) and takes the development release only when asked', () => {
    expect(utilArgs('upgrade', '/t', false)).toEqual(['upgrade', '--path', '/t', '--license-path', '/t', '--version', '^11.0.0-0'])
    expect(utilArgs('upgrade', '/t', true)).toEqual(['upgrade', '--path', '/t', '--license-path', '/t', '--version', '^11.0.0-0', '--dev'])
  })
})

describe('what thor-util prints', () => {
  it('drops the time and host of its log lines and keeps the level', () => {
    expect(cleanLine('Oct 14 18:19:36 ion.local THOR_UTIL: Info: Downloading thor-osx from update1.nextron-systems.com\r')).toBe('Info: Downloading thor-osx from update1.nextron-systems.com')
    expect(cleanLine('Oct  4 08:01:02 host THOR_UTIL: Error: Download failed')).toBe('Error: Download failed')
    expect(cleanLine('Oct 14 18:37:49 ion.local THOR_LITE_UTIL: Info: Downloading signatures-lite from update-lite.nextron-systems.com')).toBe('Info: Downloading signatures-lite from update-lite.nextron-systems.com')
  })

  it('leaves out blank lines and the list of configuration files it keeps', () => {
    expect(cleanLine('   ')).toBeUndefined()
    expect(cleanLine("Oct 14 18:20:33 ion.local THOR_UTIL: Info: skipping file 'config/thor.yml' because config files should not be replaced")).toBeUndefined()
    expect(cleanLine('\u001b[32mdone\u001b[0m')).toBe('done')
  })

  it('never passes on the owner of the license', () => {
    expect(cleanLine('Oct 14 18:19:36 ion.local THOR_UTIL: Info: License file found OWNER: Someone')).toBeUndefined()
    expect(cleanLine('Info: License file found for owner someone@example.com')).toBeUndefined()
  })

  it('names the last error, and the way out when THOR 11 is not in the channel', () => {
    const lines = [
      'Info: Starting Upgrade Process',
      'Error: Download problem encountered: HTTP request failed: 404 Not Found ({"error":"Not Found","message":"No matching version found"})',
      'Error: Could not get latest archive: communication failed with all configured update servers'
    ]
    expect(failureText(1, null, lines, false)).toBe(
      'Could not get latest archive: communication failed with all configured update servers\nThe update server has no THOR 11 in this channel. If THOR 11 is not in the tech preview yet, tick “Development release” and try again.'
    )
    // the development release was already chosen: no advice to choose it
    expect(failureText(1, null, lines, true)).not.toContain('Development release')
    expect(failureText(2, null, [], true)).toBe('thor-util ended with exit code 2.')
    expect(failureText(null, 'SIGTERM', [], false)).toContain('was stopped')
  })
})

describe('what an update or upgrade changed', () => {
  const info = (version: string, sig: string): ThorInfo => ({ ok: true, version, licenses: [], workstationHostname: 'h', versionLines: [`THOR ${version}`, `Signature Database ${sig}`] })
  const old = thorState(info('11.0.0-dev.260527143559', '1.260531.53229'))
  const now = thorState(info('11.0.0-rc.2', '1.261012.161123'))

  it('says which signature set replaced which', () => {
    expect(utilSummary('update', old, { ...old, signatures: '1.261012.161123' })).toBe('Signatures: 1.260531.53229 → 1.261012.161123.')
    expect(utilSummary('update', now, now)).toBe('The signatures were already up to date (1.261012.161123).')
  })

  it('says which THOR replaced which, and which signatures came with it', () => {
    expect(utilSummary('upgrade', old, now)).toBe('THOR: 11.0.0-dev.260527143559 → 11.0.0-rc.2. Signatures: 1.260531.53229 → 1.261012.161123.')
    expect(utilSummary('upgrade', now, now)).toBe('THOR was already on 11.0.0-rc.2. The signatures were already up to date (1.261012.161123).')
  })

  it('says what is there now when THOR did not start before (a broken build is the case for an upgrade)', () => {
    expect(utilSummary('upgrade', {}, now)).toBe('THOR is now 11.0.0-rc.2. The signatures are now 1.261012.161123.')
  })

  it('has something to say when THOR reports neither', () => {
    expect(utilSummary('upgrade', {}, {})).toBe('THOR and the signatures were upgraded.')
    expect(utilSummary('update', {}, {})).toBe('The signatures were updated.')
  })
})
