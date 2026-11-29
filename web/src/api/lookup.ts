/** LookupAircraft is GET /api/lookup/aircraft/{icao}: what the provider knows about the airframe (found false: nothing). */
export interface LookupAircraft {
  provider: string
  found: boolean
  aircraft: { registration?: string; typeCode?: string; typeName?: string; operator?: string }
}

/** LookupRoute is GET /api/lookup/routes/{callsign}: origin and destination as airport codes ("LLBG TLV": ICAO, then IATA), and the airline. */
export interface LookupRoute {
  provider: string
  found: boolean
  route: { origin?: string; destination?: string; airline?: string }
}

async function get<T>(url: string): Promise<T> {
  const r = await fetch(url)
  if (r.ok) {
    return (await r.json()) as T
  }
  const body = (await r.json().catch(() => null)) as { error?: string } | null
  throw new Error(body?.error ?? `HTTP ${r.status}`)
}

export const lookupAircraft = (icao: string) => get<LookupAircraft>(`/api/lookup/aircraft/${encodeURIComponent(icao)}`)

export const lookupRoute = (callsign: string) => get<LookupRoute>(`/api/lookup/routes/${encodeURIComponent(callsign)}`)

/**
 * fillEmpty sets each key of values that is empty (after trimming) to found's non-empty value, and returns the
 * new values and the keys it set.
 */
export function fillEmpty(
  values: Readonly<Record<string, string>>,
  found: Readonly<Partial<Record<string, string>>>,
): [Record<string, string>, string[]] {
  const out = { ...values }
  const filled: string[] = []
  for (const [k, v] of Object.entries(found)) {
    if (k in out && (out[k] ?? '').trim() === '' && v !== undefined && v.trim() !== '') {
      out[k] = v
      filled.push(k)
    }
  }
  return [out, filled]
}
