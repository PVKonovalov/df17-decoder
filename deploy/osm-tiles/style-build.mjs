// Writes the Protomaps "light" style with two-line labels: local name, then the English name when it differs.
// Run by setup.sh inside a node container. Usage: node style-build.mjs <output file>
import { writeFileSync } from 'node:fs'
import { layers, namedFlavor } from '@protomaps/basemaps'

const bilingualLayers = new Set([
  'places_country', 'places_region', 'places_locality', 'places_subplace',
  'water_label_ocean', 'water_label_lakes', 'earth_label_islands',
])
const segments = ['', '2', '3']
const devanagari = ['literal', ['Noto Sans Devanagari Regular v1']]

function localName(n) {
  const name = `name${n}`
  const pgf = `pgf:name${n}`
  return ['case',
    ['any', ['has', pgf], ['all', ['has', name], ['is-supported-script', ['get', name]]]],
    ['to-string', ['coalesce', ['get', pgf], ['get', name]]],
    '']
}

function bilingualName(font) {
  const sections = []
  for (const n of segments) {
    const local = localName(n)
    const text = n === '' ? local : ['case', ['==', local, ''], '', ['concat', '\n', local]]
    sections.push(text, { 'text-font': ['case', ['==', ['get', `script${n}`], 'Devanagari'], devanagari, font] })
  }
  const english = ['to-string', ['get', 'name:en']]
  const noLocal = ['all', ...segments.map((n) => ['==', localName(n), ''])]
  const repeated = ['any', ...segments.map((n) => ['==', english, ['to-string', ['get', `name${n}`]]])]
  sections.push(
    ['case', noLocal, english, ['any', ['==', english, ''], repeated], '', ['concat', '\n', english]],
    { 'font-scale': ['case', noLocal, 1, 0.85], 'text-font': font },
  )
  return ['format', ...sections]
}

function patch(layer) {
  if (!bilingualLayers.has(layer.id)) return layer
  const font = layer.layout['text-font']
  const fontExpr = typeof font[0] === 'string' && font[0].startsWith('Noto') ? ['literal', font] : font
  const text = bilingualName(fontExpr)
  const field = layer.layout['text-field']
  layer.layout['text-field'] = field[0] === 'step' ? [...field.slice(0, -1), text] : text
  return layer
}

const patched = layers('protomaps', namedFlavor('light'), { lang: 'en' }).map(patch)
const missing = [...bilingualLayers].filter((id) => !patched.some((l) => l.id === id))
if (missing.length) throw new Error(`label layers not found in @protomaps/basemaps: ${missing}`)

writeFileSync(process.argv[2], JSON.stringify({
  version: 8,
  name: 'light',
  sources: { protomaps: { type: 'vector', url: 'pmtiles://{SOURCE}', attribution: '© OpenStreetMap contributors · Protomaps' } },
  glyphs: '{fontstack}/{range}.pbf',
  sprite: 'light',
  layers: patched,
}))
console.log(`style written: ${patched.length} layers`)
