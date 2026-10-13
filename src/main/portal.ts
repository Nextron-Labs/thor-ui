import type { ContractChoice, PortalLookup } from '../shared/types'

export const PORTAL_URL = 'https://portal.nextron-systems.com/api/v1'

/** An error whose message can be shown to the user as it is. */
export class SetupError extends Error {}

interface PortalLicense {
  id: string
  /** The portal returns a hash of the host name here (e.g. "WgzD7odnVosHauylCqhbziEXVzQ"), not the name. */
  hostname?: string
  disabled?: boolean
  created_time?: string
  expires_on?: number
  expires_on_time?: string
  starts_on?: number
  starts_on_time?: string
  license_type_string?: string
  contract_type_string?: string
  contract_id?: string
}

interface PortalContract {
  id: string
  contract_number?: number
  contract_type_string?: string
  contract_type_info?: { name?: string }
  description?: string
  disabled?: boolean
  begins_on?: number
  expires_on?: number
  expires_on_time?: string
  license_count?: number
  issued_count?: number
  hostname_limit?: number
  hostname_count?: number
}

export interface PortalClient {
  base: string
  key: string
  signal?: AbortSignal
}

/** "fetch failed" alone says nothing: the cause (a DNS, connection or certificate error) is what helps. */
export const reason = (e: unknown) => {
  const cause = (e as { cause?: { code?: string; message?: string } }).cause
  return [(e as Error).message, cause?.code ?? cause?.message].filter(Boolean).join(': ')
}

const detail = async (r: Response) => (await r.text().catch(() => '')).trim().slice(0, 300)

async function call(c: PortalClient, method: 'GET' | 'POST', path: string, params?: Record<string, string>): Promise<Response> {
  const url = new URL(c.base.replace(/\/$/, '') + path)
  const init: RequestInit = { method, headers: { Authorization: c.key }, signal: c.signal }
  if (method === 'GET') for (const [k, v] of Object.entries(params ?? {})) url.searchParams.set(k, v)
  else if (params) init.body = new URLSearchParams(params)
  let r: Response
  try {
    r = await fetch(url, init)
  } catch (e) {
    if (c.signal?.aborted) throw e
    throw new SetupError(`The Customer Portal could not be reached (${reason(e)}).`)
  }
  if (r.ok) return r
  const text = await detail(r)
  if (r.status === 401) throw new SetupError('The Customer Portal did not accept this API key.')
  if (r.status === 403) throw new SetupError(`The Customer Portal refused the request${text ? `: ${text}` : '. The API key may lack the permission to read or issue licenses.'}`)
  throw new SetupError(`The Customer Portal answered ${r.status}${text ? `: ${text}` : ''}.`)
}

const isLab = (...names: (string | undefined)[]) => names.some((n) => /\blab\b/i.test(n ?? ''))
const sameHost = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()
const day = (t?: string) => t?.slice(0, 10)

/** Why a license cannot be used for a Forensic Lab scan, or undefined when it can. */
export function whyUnusable(l: PortalLicense, now = Date.now()): string | undefined {
  if (l.disabled) return 'it is disabled'
  if (!isLab(l.license_type_string, l.contract_type_string)) return `it is a ${l.license_type_string || 'different'} license, not a Forensic Lab license`
  if ((l.starts_on ?? 0) * 1000 > now) return `it only starts on ${day(l.starts_on_time) ?? 'a later date'}`
  if ((l.expires_on ?? Infinity) * 1000 <= now) return `it expired on ${day(l.expires_on_time) ?? 'an earlier date'}`
  return undefined
}

/** The usable license that lasts longest. */
export function pickUsableLicense(licenses: PortalLicense[], now = Date.now()): PortalLicense | undefined {
  return licenses.filter((l) => !whyUnusable(l, now)).sort((a, b) => (b.expires_on ?? 0) - (a.expires_on ?? 0))[0]
}

/** Raised when a check-only call issued a license after all (it must never). */
class IssuedDuringCheck extends SetupError {}

/**
 * The portal's hash of a host name: what a license's `hostname` holds. A check-only issue call returns it and issues nothing;
 * `skip_existing` is a second guard for a host that already has a license.
 */
async function hostnameHash(c: PortalClient, contractId: string, hostname: string): Promise<string | undefined> {
  const r = await call(c, 'POST', `/contract/issue/${encodeURIComponent(contractId)}`, { check_only: 'true', skip_existing: 'true', hostname, hostname_type: 'host', multi_count: '1' })
  const res = (await r.json()) as { issued?: number; licenses?: string[] | null; hostnameHashes?: string[] }
  if (res.issued || res.licenses?.length) throw new IssuedDuringCheck('The portal issued a license during a check. Please look at your contract in the portal.')
  return res.hostnameHashes?.[0]
}

/**
 * The portal's host name filter is a substring match ("ion" also finds "ion.local") and a license holds a hash of its host name, so
 * what the filter returns is narrowed to the licenses whose hash is the one the portal gives for exactly this host name.
 */
async function licensesForHost(c: PortalClient, rows: PortalLicense[], hostname: string): Promise<{ licenses: PortalLicense[]; note?: string }> {
  const named = rows.filter((l) => sameHost(l.hostname, hostname))
  if (named.length) return { licenses: named }
  const probe = rows.find((l) => l.contract_id)
  if (!probe) return { licenses: [] }
  let hash: string | undefined
  try {
    hash = await hostnameHash(c, probe.contract_id!, hostname)
  } catch (e) {
    if (c.signal?.aborted || e instanceof IssuedDuringCheck) throw e
    // The check is refused (for instance an API key that may not issue): a single match is taken, THOR checks it afterwards.
  }
  if (hash) return { licenses: rows.filter((l) => l.hostname === hash) }
  return rows.length === 1 ? { licenses: rows } : { licenses: [], note: `the portal lists ${rows.length} licenses whose host name contains “${hostname}” and they cannot be told apart` }
}

/** Active Forensic Lab contracts with licenses left, and room for one more host name. */
export function issuableContracts(contracts: PortalContract[], now = Date.now()): ContractChoice[] {
  const out: ContractChoice[] = []
  for (const c of contracts) {
    const name = c.contract_type_info?.name || c.contract_type_string || 'Contract'
    const remaining = (c.license_count ?? 0) - (c.issued_count ?? 0)
    if (c.disabled || remaining < 1 || !isLab(name, c.contract_type_string)) continue
    if ((c.begins_on ?? 0) * 1000 > now || (c.expires_on ?? Infinity) * 1000 <= now) continue
    if (c.hostname_limit && (c.hostname_count ?? 0) >= c.hostname_limit) continue
    out.push({ id: c.id, number: c.contract_number, name, description: c.description || undefined, remaining, expires: c.expires_on_time })
  }
  return out.sort((a, b) => (a.expires ?? '').localeCompare(b.expires ?? ''))
}

/** Looks for a Forensic Lab license that was already issued for `hostname`; when there is none, for the contracts one could be issued on. */
export async function lookup(c: PortalClient, hostname: string): Promise<PortalLookup> {
  const found = await call(c, 'GET', '/license/search', { limit: '-1', query: JSON.stringify([{ field: 'hostname', value: hostname }]) })
  const { licenses, note } = await licensesForHost(c, ((await found.json()) as { data?: PortalLicense[] }).data ?? [], hostname)
  const usable = pickUsableLicense(licenses)
  if (usable) return { hostname, license: { id: usable.id, issued: usable.created_time, expires: usable.expires_on_time, contract: usable.contract_id }, contracts: [] }
  const notes = [...licenses.map((l) => `a ${l.license_type_string || ''} license for this host exists, but ${whyUnusable(l)}`.replace('a  ', 'a ')), ...(note ? [note] : [])]
  const r = await call(c, 'GET', '/contract/search', { limit: '-1' })
  return { hostname, contracts: issuableContracts(((await r.json()) as { data?: PortalContract[] }).data ?? []), notes: notes.length ? notes : undefined }
}

/** Issues one license for `hostname` on a contract and returns its id. */
export async function issueLicense(c: PortalClient, contractId: string, hostname: string): Promise<string> {
  const r = await call(c, 'POST', `/contract/issue/${encodeURIComponent(contractId)}`, {
    hostname,
    hostname_type: 'host',
    multi_count: '1',
    skip_existing: 'true',
    description: 'THOR Forensic Lab'
  })
  const res = (await r.json()) as { licenses?: string[]; errors?: { error?: string }[]; result?: string }
  const id = res.licenses?.[0]
  if (!id) throw new SetupError(`The portal issued no license${res.errors?.[0]?.error ? `: ${res.errors[0].error}` : res.result ? `: ${res.result}` : '.'}`)
  return id
}

/** The license file and the name it should be saved as. */
export async function downloadLicense(c: PortalClient, licenseId: string): Promise<{ name: string; data: Buffer }> {
  const r = await call(c, 'GET', `/license/download/${encodeURIComponent(licenseId)}`)
  const data = Buffer.from(await r.arrayBuffer())
  if (data.length === 0) throw new SetupError('The portal returned an empty license file.')
  const named = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(r.headers.get('content-disposition') ?? '')?.[1]
  // The name comes from the server; keep it a plain file name.
  const base = (named ? decodeURIComponent(named) : '').split(/[\\/]/).pop()?.replace(/[^\w.@+-]+/g, '_') ?? ''
  const name = /\.lic$/i.test(base) && base.length > 4 ? base : `thor-lab-${licenseId.slice(0, 8)}.lic`
  return { name, data }
}
