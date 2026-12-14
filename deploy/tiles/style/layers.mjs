// Writes the tileserver-gl config, one style per archive and layers.json for a set of archives.
// Usage: node layers.mjs <plan.json> <light.json> <output dir>
// plan.json: [{ "id", "maxzoom", "bounds": [minLon, minLat, maxLon, maxLat] }], the world archive having id "world".
// The output dir holds <id>.pmtiles for every entry and receives config.json, styles/<id>.json and layers.json.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'

const [planFile, styleFile, out] = process.argv.slice(2)
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const write = (name, value) => writeFileSync(resolve(out, name), JSON.stringify(value, null, 2) + '\n')

const plan = read(planFile)
// The build id (the output directory's name) is part of every tile URL, so browsers never reuse an older map.
const version = basename(resolve(out))
const world = plan.find((a) => a.id === 'world')
if (!world) throw new Error('the plan has no "world" archive')
const regions = plan.filter((a) => a !== world).sort((a, b) => a.maxzoom - b.maxzoom || a.id.localeCompare(b.id))
const archives = [world, ...regions]

const style = read(styleFile)
const source = Object.values(style.sources)[0]
const sourceName = Object.keys(style.sources)[0]
mkdirSync(resolve(out, 'styles'), { recursive: true })
for (const { id } of archives) {
  write(`styles/${id}.json`, { ...style, name: id, sources: { [sourceName]: { ...source, url: `pmtiles://{${id}}` } } })
}

// Paths are relative to the /tiles root inside the container, through the data/current link.
write('config.json', {
  options: {
    paths: {
      root: '/tiles',
      styles: 'data/current/styles',
      fonts: 'style/fonts',
      sprites: 'style/sprites',
      pmtiles: 'data/current',
    },
    maxScaleFactor: 2,
    // Renderers are pooled per style; the defaults used 7 of 8 GB with three styles.
    minRendererPoolSizes: [1, 1],
    maxRendererPoolSizes: [4, 2],
    tileMargin: 128,
  },
  styles: Object.fromEntries(
    archives.map(({ id }) => [id, { style: `${id}.json`, tilejson: { attribution: source.attribution } }]),
  ),
  // sparse: false: a tile outside an archive's bbox is empty; tileserver-gl 5.7.0 crashes with sparse: true (#2388).
  data: Object.fromEntries(archives.map(({ id }) => [id, { pmtiles: `${id}.pmtiles`, sparse: false }])),
})

write('layers.json', {
  version,
  layers: archives.map(({ id, maxzoom, bounds }) => ({
    id,
    url: `styles/${id}/{z}/{x}/{y}{r}.png?v=${version}`, // {r}: Leaflet asks for @2x on Retina screens
    minZoom: id === 'world' ? 0 : world.maxzoom + 1,
    maxZoom: maxzoom,
    bounds,
  })),
})
console.log(`wrote ${archives.length} layers, version ${version}`)
