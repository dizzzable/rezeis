// The browser host is identical in Reiwa and Rezeis. Do not copy game or identity logic.
import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const root = fileURLToPath(new URL('../../', import.meta.url))
const cabinet = process.argv.find(arg => arg.startsWith('--reiwa='))
if (!cabinet) throw new Error('Pass --reiwa=../../reiwa to select a local cabinet checkout')
const web = resolve(cabinet.slice('--reiwa='.length), 'web')
for (const name of ['public/runtime40.html', ...['bridge.ts','index.tsx','markup.ts'].map(n => 'src/features/extensions/runtime40/' + n)]) {
  const source = (await readFile(join(web, name), 'utf8')).replaceAll('\r\n', '\n')
  if (name.endsWith('.html')) {
    const script = source.match(/<script>([\s\S]+?)<\/script>/)?.[1]
    if (!script) throw new Error('Missing relay script')
    const pin = 'sha256-' + createHash('sha256').update(script).digest('base64')
    for (const file of [join(web, '../src/api/app.ts'), join(root, 'rezeis-admin/src/app.module.ts')]) {
      if (!source.includes(pin) || !(await readFile(file, 'utf8')).includes(pin)) throw new Error('Relay CSP mismatch in ' + file)
    }
  }
  const target = join(root, 'rezeis-admin/web', name)
  if (process.argv.includes('--check')) {
    if ((await readFile(target, 'utf8')).replaceAll('\r\n', '\n') !== source) throw new Error('Mismatch: ' + name)
  } else {
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, source)
  }
}
