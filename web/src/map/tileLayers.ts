import { useEffect, useState } from 'react'

export interface TileLayerSpec {
  id: string
  url: string
  minZoom: number
  maxZoom: number // the data zoom of the archive; the server overzooms past it
  bounds: [number, number, number, number] // minLon, minLat, maxLon, maxLat
}

export interface TileLayers {
  version: string
  layers: TileLayerSpec[] // the world first, then the regions in drawing order
}

export const MAX_LAYERS = 16
export const RELOAD_MS = 5 * 60_000
export const RETRY_MS = 60_000
export const RETRY_MAX_MS = 5 * 60_000
const TIMEOUT_MS = 10_000
/** how long the first load may take before map.tileUrl is drawn meanwhile */
export const FALLBACK_MS = 2000

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isZoom = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 22

/** tileUrl resolves a layer's URL against the layers.json address, keeping the {z}/{x}/{y} placeholders. */
function tileUrl(url: unknown, base: string): string | null {
  if (typeof url !== 'string' || !['{z}', '{x}', '{y}'].every((p) => url.includes(p))) {
    return null
  }
  try {
    const resolved = new URL(url, base)
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return null
    }
    return resolved.href.replaceAll('%7B', '{').replaceAll('%7D', '}')
  } catch {
    return null
  }
}

/** parseLayer returns the layer, or why it is unusable. */
function parseLayer(v: unknown, base: string): TileLayerSpec | string {
  if (!isObject(v) || typeof v.id !== 'string' || v.id === '') {
    return 'no id'
  }
  const url = tileUrl(v.url, base)
  if (url === null) {
    return `${v.id}: url must be an http(s) tile URL with {z}, {x} and {y}`
  }
  const { minZoom, maxZoom, bounds } = v
  if (!isZoom(minZoom) || !isZoom(maxZoom) || minZoom > maxZoom) {
    return `${v.id}: bad zoom range`
  }
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every((n) => Number.isFinite(n))) {
    return `${v.id}: bounds must be 4 numbers`
  }
  const [w, s, e, n] = bounds as TileLayerSpec['bounds']
  if (w < -180 || e > 180 || s < -90 || n > 90 || w >= e || s >= n) {
    return `${v.id}: bounds out of range`
  }
  return { id: v.id, url, minZoom, maxZoom, bounds: [w, s, e, n] }
}

/**
 * parseLayers validates layers.json fetched from base. It returns null layers when nothing usable is left (no
 * version, or no world layer first), and drops bad, repeated and surplus entries; problems says why.
 */
export function parseLayers(data: unknown, base: string): { result: TileLayers | null; problems: string[] } {
  const fail = (why: string) => ({ result: null, problems: [why] })
  if (!isObject(data) || typeof data.version !== 'string' || !/^[\w.-]{1,64}$/.test(data.version)) {
    return fail('no valid version')
  }
  if (!Array.isArray(data.layers) || data.layers.length === 0) {
    return fail('no layers')
  }
  const problems: string[] = []
  const layers: TileLayerSpec[] = []
  const seen = new Set<string>()
  for (const [i, entry] of data.layers.entries()) {
    const layer = parseLayer(entry, base)
    if (typeof layer === 'string' || seen.has(layer.id)) {
      const why = typeof layer === 'string' ? layer : `${layer.id}: repeated id`
      if (i === 0) {
        return fail(`the world layer is unusable: ${why}`)
      }
      problems.push(`skipped layer ${i}: ${why}`)
      continue
    }
    if (i === 0 && layer.minZoom !== 0) {
      return fail('the first layer must be the world, from zoom 0')
    }
    if (layers.length === MAX_LAYERS) {
      problems.push(`only the first ${MAX_LAYERS} layers are used`)
      break
    }
    seen.add(layer.id)
    layers.push(layer)
  }
  return { result: { version: data.version, layers }, problems }
}

/**
 * watchLayers loads url now and every RELOAD_MS, and calls onChange when a new version loads. A failed load keeps
 * what is shown and is retried after RETRY_MS, doubling up to RETRY_MAX_MS. It returns a function that stops.
 */
export function watchLayers(url: string, onChange: (layers: TileLayers) => void): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort: AbortController | undefined
  let version: string | undefined
  let retry = RETRY_MS
  let warned = ''

  const warn = (message: string) => {
    if (message !== warned) {
      warned = message
      if (message !== '') {
        console.warn(`map.tileLayersUrl: ${message}`)
      }
    }
  }

  const load = async () => {
    abort = new AbortController()
    const timeout = setTimeout(() => abort?.abort(), TIMEOUT_MS)
    let loaded: TileLayers | null = null
    try {
      const base = new URL(url, window.location.href).href
      const response = await fetch(base, { cache: 'no-store', signal: abort.signal })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }
      const { result, problems } = parseLayers(await response.json(), base)
      loaded = result
      if (!stopped) {
        warn(problems.join('; '))
      }
    } catch (err) {
      if (!stopped) {
        warn(`can't load it: ${err instanceof Error ? err.message : String(err)}`)
      }
    } finally {
      clearTimeout(timeout)
    }
    if (stopped) {
      return
    }
    let delay = RELOAD_MS
    if (loaded === null) {
      delay = retry
      retry = Math.min(retry * 2, RETRY_MAX_MS)
    } else {
      retry = RETRY_MS
      if (loaded.version !== version) {
        version = loaded.version
        onChange(loaded)
      }
    }
    timer = setTimeout(() => void load(), delay)
  }

  void load()
  return () => {
    stopped = true
    clearTimeout(timer)
    abort?.abort()
  }
}

/**
 * useTileLayers follows the layers.json at url. It returns the layers, null while url is unset or after a failed
 * first load (draw map.tileUrl then), and undefined while the first load is still running.
 */
export function useTileLayers(url: string | undefined): TileLayers | null | undefined {
  const [state, setState] = useState<{ url: string; layers: TileLayers | null }>()

  useEffect(() => {
    if (!url) {
      return
    }
    const fallback = setTimeout(() => {
      setState((s) => (s?.url === url ? s : { url, layers: null }))
    }, FALLBACK_MS)
    const stop = watchLayers(url, (layers) => {
      setState({ url, layers })
    })
    return () => {
      clearTimeout(fallback)
      stop()
    }
  }, [url])

  if (!url) {
    return null
  }
  return state?.url === url ? state.layers : undefined
}
