import type { ContractChoice, PortalLookup } from '../shared/types'

export const PORTAL_URL = 'https://portal.nextron-systems.com/api/v1'

/** An error whose message can be shown to the user as it is. */
export class SetupError extends Error {}

interface PortalLicense {
  id: string
  hostname?: string
  disabled?: boolean
  expires_on?: number
  expires_on_time?: string
  starts_on?: number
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
    throw new SetupError(`The Customer Portal could not be reached (${(e as Error).message}).`)
  }
  if (r.ok) return r
  const text = await detail(r)
  if (r.status === 401) throw new SetupError('The Customer Portal did not accept this API key.')
  if (r.status === 403) throw new SetupError(`The Customer Portal refused the request${text ? `: ${text}` : '. The API key may lack the permission to read or issue licenses.'}`)
  throw new SetupError(`The Customer Portal answered ${r.status}${text ? `: ${text}` : ''}.`)
}

const isLab = (...names: (string | undefined)[]) => names.some((n) => /\blab\b/i.test(n ?? ''))
const sameHost = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()

/** Only a Forensic Lab license works for this application. */
export function pickExistingLicense(licenses: PortalLicense[], hostname: string, now = Date.now()): PortalLicense | undefined {
  return licenses
    .filter((l) => sameHost(l.hostname, hostname) && !l.disabled && isLab(l.license_type_string, l.contract_type_string))
    .filter((l) => (l.expires_on ?? Infinity) * 1000 > now && (l.starts_on ?? 0) * 1000 <= now)
    .sort((a, b) => (b.expires_on ?? 0) - (a.expires_on ?? 0))[0]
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

/** Looks for a Forensic Lab license for `hostname`; when there is none, for the contracts one could be issued on. */
export async function lookup(c: PortalClient, hostname: string): Promise<PortalLookup> {
  const found = await call(c, 'GET', '/license/search', { limit: '-1', query: JSON.stringify([{ field: 'hostname', value: hostname }]) })
  const existing = pickExistingLicense(((await found.json()) as { data?: PortalLicense[] }).data ?? [], hostname)
  if (existing) return { hostname, license: { id: existing.id, expires: existing.expires_on_time, contract: existing.contract_id }, contracts: [] }
  const r = await call(c, 'GET', '/contract/search', { limit: '-1' })
  return { hostname, contracts: issuableContracts(((await r.json()) as { data?: PortalContract[] }).data ?? []) }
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
