// Reads regions.yaml from stdin, validates it and writes <dir>/plan.json and <dir>/date.
// Usage: node plan.mjs <dir> < regions.yaml
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parse } from 'yaml'

const MAX_REGIONS = 15 // 16 layers with the world, the UI's limit
const BUILDS = 'https://build-metadata.protomaps.dev/builds.json'

const fail = (message) => {
  console.error(`regions: ${message}`)
  process.exit(1)
}
const isMap = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const onlyKeys = (v, keys, where) => {
  if (!isMap(v)) fail(`${where} must be a mapping`)
  const unknown = Object.keys(v).filter((k) => !keys.includes(k))
  if (unknown.length) fail(`${where}: unknown key ${unknown.join(', ')} (known: ${keys.join(', ')})`)
}
const zoom = (v, where) => {
  if (!Number.isInteger(v) || v < 0 || v > 15) fail(`${where}: maxzoom must be a whole number from 0 to 15`)
  return v
}

let config
try {
  config = parse(readFileSync(0, 'utf8'))
} catch (err) {
  fail(`not valid YAML: ${err.message}`)
}
onlyKeys(config, ['build', 'world', 'regions'], 'the file')
onlyKeys(config.world, ['maxzoom'], 'world')
const worldZoom = zoom(config.world.maxzoom, 'world')
const list = config.regions ?? []
if (!Array.isArray(list)) fail('regions must be a list')
if (list.length > MAX_REGIONS) {
  fail(`${list.length} regions, at most ${MAX_REGIONS} are supported (16 layers with the world): merge or drop some`)
}

const plan = [{ id: 'world', maxzoom: worldZoom, bounds: [-180, -85.051129, 180, 85.051129] }]
const seen = new Set(['world'])
for (const [i, region] of list.entries()) {
  onlyKeys(region, ['id', 'bbox', 'maxzoom'], `regions[${i}]`)
  const { id, bbox } = region
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) {
    fail(`regions[${i}]: id must be 1-32 characters of a-z, 0-9, _ and -`)
  }
  if (seen.has(id)) fail(`${id}: repeated id ("world" is reserved)`)
  seen.add(id)
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every((n) => Number.isFinite(n))) {
    fail(`${id}: bbox must be [minLon, minLat, maxLon, maxLat]`)
  }
  const [w, s, e, n] = bbox
  if (w < -180 || e > 180 || s < -85.051129 || n > 85.051129 || w >= e || s >= n) {
    fail(`${id}: bbox out of range, or min not below max`)
  }
  const maxzoom = zoom(region.maxzoom, id)
  if (maxzoom <= worldZoom) {
    console.error(`regions: WARNING: ${id}: maxzoom ${maxzoom} is not above the world's ${worldZoom}, skipped`)
    continue
  }
  plan.push({ id, maxzoom, bounds: bbox })
}

let date = String(config.build ?? 'latest')
if (date === 'latest') {
  const response = await fetch(BUILDS).catch((err) => fail(`can't read the builds list: ${err.message}`))
  if (!response.ok) fail(`can't read the builds list: HTTP ${response.status}`)
  const keys = (await response.json()).map((b) => b.key).filter((k) => /^\d{8}\.pmtiles$/.test(k)).sort()
  if (!keys.length) fail('the builds list is empty')
  date = keys.at(-1).slice(0, 8)
} else if (!/^\d{8}$/.test(date)) {
  fail(`build must be "latest" or YYYYMMDD, got ${date}`)
}

const [dir] = process.argv.slice(2)
mkdirSync(dir, { recursive: true })
writeFileSync(`${dir}/plan.json`, JSON.stringify(plan, null, 2) + '\n')
writeFileSync(`${dir}/date`, date + '\n')
