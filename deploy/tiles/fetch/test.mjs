// Requests a few tiles of every layer through the cache and checks that they are drawn.
const base = 'http://cache/'
const get = async (path) => {
  const response = await fetch(base + path)
  const body = Buffer.from(await response.arrayBuffer())
  return { ok: response.ok && body.subarray(1, 4).toString() === 'PNG', status: response.status, body }
}
const tile = (lon, lat, z) => {
  const x = Math.floor(((lon + 180) / 360) * 2 ** z)
  const y = Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z)
  return [z, Math.min(x, 2 ** z - 1), y]
}
const path = (layer, [z, x, y], r = '') => layer.url.replace('{z}', z).replace('{x}', x).replace('{y}', y).replace('{r}', r)

const { version, layers } = await (await fetch(base + 'layers.json')).json()
console.log(`map ${version}`)
let failed = 0
const check = async (name, layer, at, blank) => {
  const r = await get(path(layer, at))
  const good = r.ok && !(blank && r.body.equals(blank))
  if (!good) failed++
  const why = good ? '' : r.ok ? ' (blank)' : ` (HTTP ${r.status})`
  console.log(`${good ? 'ok  ' : 'FAIL'} ${name.padEnd(12)} ${at.join('/').padEnd(18)} ${r.body.length} B${why}`)
}

const [world, ...regions] = layers
for (const [lon, lat, z] of [[0, 0, 0], [10, 50, 4], [-74, 40.7, 6], [139.7, 35.7, 7], [13.4, 52.5, 10]]) {
  await check('world', world, tile(lon, lat, z))
}
for (const region of regions) {
  const [w, s, e, n] = region.bounds
  // A tile on the other side of the world is outside the region: what a blank tile of this layer looks like.
  const far = tile(((w + e) / 2 + 360) % 360 - 180, -(s + n) / 2, region.maxZoom)
  const blank = (await get(path(region, far))).body
  for (const z of [region.minZoom, region.maxZoom]) {
    await check(region.id, region, tile((w + e) / 2, (s + n) / 2, z), blank)
  }
}
const retina = await get(path(world, [0, 0, 0], '@2x'))
if (!retina.ok) failed++
console.log(`${retina.ok ? 'ok  ' : 'FAIL'} ${'world @2x'.padEnd(12)} ${'0/0/0'.padEnd(18)} ${retina.body.length} B`)
console.log(failed ? `${failed} tiles FAILED` : 'all tiles render')
process.exit(failed ? 1 : 0)
