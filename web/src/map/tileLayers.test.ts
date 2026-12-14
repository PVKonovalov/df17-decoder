import { afterEach, beforeEach, describe, expect, it, type Mock, type MockInstance, vi } from 'vitest'
import { MAX_LAYERS, parseLayers, RELOAD_MS, RETRY_MS, type TileLayers, watchLayers } from './tileLayers'

const BASE = 'http://tiles.lan:8082/layers.json'

const layer = (id: string, extra: object = {}) => ({
  id,
  url: `styles/${id}/{z}/{x}/{y}.png?v=1`,
  minZoom: id === 'world' ? 0 : 8,
  maxZoom: 12,
  bounds: [5.9, 45.8, 10.5, 47.9],
  ...extra,
})
const file = (version: string, ...layers: object[]) => ({ version, layers })

describe('parseLayers', () => {
  it('resolves URLs, keeps the order and ignores unknown fields', () => {
    const { result, problems } = parseLayers({ ...file('1', layer('world'), layer('alps', { note: 'x' })), extra: 1 }, BASE)
    expect(problems).toEqual([])
    expect(result?.layers.map((l) => l.id)).toEqual(['world', 'alps'])
    expect(result?.layers[1]?.url).toBe('http://tiles.lan:8082/styles/alps/{z}/{x}/{y}.png?v=1')
    expect(result?.layers[1]).not.toHaveProperty('note')
  })

  it('keeps the {r} placeholder for Retina tiles', () => {
    const { result } = parseLayers(file('1', layer('world', { url: 'w/{z}/{x}/{y}{r}.png' })), BASE)
    expect(result?.layers[0]?.url).toBe('http://tiles.lan:8082/w/{z}/{x}/{y}{r}.png')
  })

  it.each([
    ['not an object', [1]],
    ['no version', { layers: [layer('world')] }],
    ['no layers', { version: '1', layers: [] }],
    ['bad world', file('1', layer('world', { bounds: [1, 2] }), layer('alps'))],
    ['world not from zoom 0', file('1', layer('alps'))],
  ])('rejects the file: %s', (_, data) => {
    const { result, problems } = parseLayers(data, BASE)
    expect(result).toBeNull()
    expect(problems).toHaveLength(1)
  })

  it.each([
    ['bounds reversed', { bounds: [10, 45, 5, 47] }],
    ['latitude out of range', { bounds: [5, 45, 10, 91] }],
    ['not a number', { bounds: [5, 45, 10, 'x'] }],
    ['zoom range reversed', { minZoom: 13 }],
    ['zoom too high', { maxZoom: 23 }],
    ['fractional zoom', { minZoom: 8.5 }],
    ['no placeholders', { url: 'styles/a.png' }],
    ['not http', { url: 'ftp://t/{z}/{x}/{y}.png' }],
  ])('skips a bad region: %s', (_, extra) => {
    const { result, problems } = parseLayers(file('1', layer('world'), layer('bad', extra), layer('alps')), BASE)
    expect(result?.layers.map((l) => l.id)).toEqual(['world', 'alps'])
    expect(problems).toHaveLength(1)
  })

  it('skips repeated ids and keeps at most MAX_LAYERS', () => {
    const many = Array.from({ length: MAX_LAYERS + 3 }, (_, i) => layer(`r${i}`))
    const { result, problems } = parseLayers(file('1', layer('world'), layer('r0'), ...many), BASE)
    expect(result?.layers).toHaveLength(MAX_LAYERS)
    expect(problems).toHaveLength(2)
  })
})

describe('watchLayers', () => {
  const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body)))
  let fetchMock: Mock<() => Promise<Response>>
  let warn: MockInstance<typeof console.warn>

  beforeEach(() => {
    vi.useFakeTimers()
    fetchMock = vi.fn<() => Promise<Response>>()
    vi.stubGlobal('fetch', fetchMock)
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    warn.mockRestore()
  })

  it('retries with backoff, warns once, then reports each new version once', async () => {
    fetchMock.mockRejectedValue(new Error('down'))
    const seen: TileLayers[] = []
    const stop = watchLayers(BASE, (l) => seen.push(l))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    expect(fetchMock).toHaveBeenCalledTimes(2) // the second wait is twice as long
    expect(warn).toHaveBeenCalledTimes(1)

    fetchMock.mockImplementation(() => ok(file('1', layer('world'))))
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    await vi.advanceTimersByTimeAsync(RELOAD_MS)
    expect(seen.map((l) => l.version)).toEqual(['1'])

    fetchMock.mockImplementation(() => ok(file('2', layer('world'))))
    await vi.advanceTimersByTimeAsync(RELOAD_MS)
    expect(seen.map((l) => l.version)).toEqual(['1', '2'])

    stop()
    const calls = fetchMock.mock.calls.length
    await vi.advanceTimersByTimeAsync(10 * RELOAD_MS)
    expect(fetchMock).toHaveBeenCalledTimes(calls)
  })

  it('keeps the loaded layers when a reload fails or is invalid', async () => {
    fetchMock.mockImplementationOnce(() => ok(file('1', layer('world')))).mockImplementation(() => ok({ nonsense: true }))
    const onChange = vi.fn()
    const stop = watchLayers(BASE, onChange)
    await vi.advanceTimersByTimeAsync(RELOAD_MS)
    expect(onChange).toHaveBeenCalledTimes(1)
    stop()
  })
})
