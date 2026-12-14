import { act, render } from '@testing-library/react'
import { MapContainer } from 'react-leaflet'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MapConfig } from '../api/types'
import { BaseLayers } from './BaseLayers'
import { FALLBACK_MS } from './tileLayers'

const config: MapConfig = {
  tileUrl: 'http://tiles.lan/plain/{z}/{x}/{y}.png',
  attribution: 'x',
  maxZoom: 19,
  darkFilter: false,
  waypointLabelMinZoom: 9,
  waypoints: [],
}
const layersUrl = 'http://tiles.lan/layers.json'
const world = { id: 'world', url: 'w/{z}/{x}/{y}.png?v=7', minZoom: 0, maxZoom: 7, bounds: [-180, -85, 180, 85] }

const draw = (c: MapConfig) =>
  render(
    <MapContainer center={[47.37, 8.54]} zoom={9} style={{ width: 512, height: 512 }}>
      <BaseLayers config={c} />
    </MapContainer>,
  )
const sources = (el: HTMLElement) => [...el.querySelectorAll('img.leaflet-tile')].map((i) => i.getAttribute('src') ?? '')

describe('BaseLayers', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('draws map.tileUrl without tileLayersUrl', () => {
    const { container } = draw(config)
    expect(sources(container).every((s) => s.startsWith('http://tiles.lan/plain/'))).toBe(true)
    expect(sources(container).length).toBeGreaterThan(0)
  })

  it('falls back to map.tileUrl while layers.json fails', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('fetch', () => Promise.reject(new Error('down')))
    const { container } = draw({ ...config, tileLayersUrl: layersUrl })
    expect(sources(container)).toEqual([])
    await act(() => vi.advanceTimersByTimeAsync(FALLBACK_MS))
    expect(sources(container).some((s) => s.includes('/plain/'))).toBe(true)
  })

  it('draws the layers with their versioned URLs', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ version: '7', layers: [world] }))))
    const { container } = draw({ ...config, tileLayersUrl: layersUrl })
    await vi.waitFor(() => {
      expect(sources(container).some((s) => s.startsWith('http://tiles.lan/w/') && s.endsWith('?v=7'))).toBe(true)
    })
  })
})
