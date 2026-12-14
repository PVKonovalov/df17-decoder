// Points a link in /data at a build, atomically. Usage: node link.mjs <name> <build>
import { renameSync, rmSync, symlinkSync } from 'node:fs'

const [name, build] = process.argv.slice(2)
rmSync(`/data/.${name}.tmp`, { force: true })
symlinkSync(build, `/data/.${name}.tmp`)
renameSync(`/data/.${name}.tmp`, `/data/${name}`)
