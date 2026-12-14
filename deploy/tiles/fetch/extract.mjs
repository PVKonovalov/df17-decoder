// Cuts every archive of <dir>/plan.json out of the planet build.
// Usage: node extract.mjs <dir> estimate   writes <dir>/estimate.json ({id: bytes}) and prints the total
//        node extract.mjs <dir> fetch      writes and verifies <dir>/<id>.pmtiles
import { execFile } from 'node:child_process'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { promisify } from 'node:util'

const run = promisify(execFile)
const PARALLEL = 4
const UNITS = { B: 1, kB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }
const [dir, mode] = process.argv.slice(2)
const plan = JSON.parse(readFileSync(`${dir}/plan.json`, 'utf8'))
const build = `https://build.protomaps.com/${readFileSync(`${dir}/date`, 'utf8').trim()}.pmtiles`
const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`
const sizes = {}

async function extract({ id, maxzoom, bounds }) {
  const out = `${dir}/${id}.pmtiles`
  const args = ['extract', build, out, `--maxzoom=${maxzoom}`, '--download-threads=4']
  if (id !== 'world') args.push(`--bbox=${bounds.join(',')}`)
  if (mode === 'estimate') args.push('--dry-run')
  const { stdout, stderr } = await run('pmtiles', args, { maxBuffer: 64 * 1024 * 1024 }).catch((err) => {
    const why = (err.stderr || err.message).trim().split('\n').at(-1)
    throw new Error(`${id}: pmtiles extract failed (is the build still kept by Protomaps?): ${why}`)
  })
  if (mode === 'estimate') {
    const found = /archive size of ([\d.]+) (\wB|B)/.exec(stdout + stderr)
    if (!found || !(found[2] in UNITS)) throw new Error(`${id}: no archive size in the dry-run output`)
    sizes[id] = Math.round(Number(found[1]) * UNITS[found[2]])
  } else {
    await run('pmtiles', ['verify', out])
    sizes[id] = statSync(out).size
  }
  console.error(`  ${id.padEnd(12)} z0-${String(maxzoom).padEnd(3)} ${mb(sizes[id])}`)
}

const queue = [...plan]
try {
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let part = queue.shift(); part; part = queue.shift()) await extract(part)
    }),
  )
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
const total = Object.values(sizes).reduce((a, b) => a + b, 0)
console.error(`  total             ${mb(total)}`)
if (mode === 'estimate') {
  writeFileSync(`${dir}/estimate.json`, JSON.stringify(sizes) + '\n')
  console.log(total)
} else {
  const estimate = JSON.parse(readFileSync(`${dir}/estimate.json`, 'utf8'))
  const expected = Object.values(estimate).reduce((a, b) => a + b, 0)
  const info = { date: readFileSync(`${dir}/date`, 'utf8').trim(), plan, bytes: total, estimate: expected }
  writeFileSync(`${dir}/build.json`, JSON.stringify(info, null, 2) + '\n')
}
