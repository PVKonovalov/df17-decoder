import { TileLayer } from 'react-leaflet'
import type { MapConfig } from '../api/types'
import { useTileLayers } from './tileLayers'

/**
 * BaseLayers draws the map tiles: the layers of map.tileLayersUrl (the world, then each region within its bounds
 * from its minZoom), or map.tileUrl alone without it or while it can't be loaded.
 */
export function BaseLayers({ config }: { config: MapConfig }) {
  const tiles = useTileLayers(config.tileLayersUrl)
  const common = {
    attribution: config.attribution,
    maxZoom: config.maxZoom,
    className: config.darkFilter ? 'tiles tiles-dark-filter' : 'tiles',
  }
  if (tiles === undefined) {
    return null
  }
  if (tiles === null) {
    return <TileLayer key={config.tileUrl} url={config.tileUrl} {...common} />
  }
  return tiles.layers.map((l, i) => {
    const [w, s, e, n] = l.bounds
    // The world has no bounds, so it also covers the wrapped copies of the map.
    const region = i > 0 ? { bounds: [[s, w], [n, e]] as [[number, number], [number, number]], minZoom: l.minZoom } : {}
    return <TileLayer key={`${tiles.version}:${l.id}`} url={l.url} zIndex={i + 1} {...region} {...common} />
  })
}
