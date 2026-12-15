import 'dotenv/config'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const editor = resolve(process.env.EXPORT_EDITOR_DIR || '../no-code-platform-v2')
const root = resolve(process.env.EXPORT_STORAGE || '.exports', 'templates')
const resolveEditor = createRequire(join(editor, 'package.json'))
const { build } = await import(pathToFileURL(resolveEditor.resolve('vite')))
const { rolldown } = await import(pathToFileURL(resolveEditor.resolve('rolldown')))
const sha = data => createHash('sha256').update(data).digest('hex')
const files = new Map()

// 从同一个前端工作区生成浏览器模板与服务端校验器，不改写编辑器的 public 目录。
const result = await build({
  root: editor, configFile: join(editor, 'vite.runtime.config.ts'), configLoader: 'runner',
  build: { write: false, rolldownOptions: { input: join(editor, 'index.runtime.html') } },
})
for (const item of result.output) {
  files.set(item.fileName, Buffer.from(item.type === 'chunk' ? item.code : item.source))
}
const bundle = await rolldown({
  cwd: editor, input: 'adapter', platform: 'node',
  plugins: [{
    name: 'export-adapter',
    resolveId(id) { if (id === 'adapter') return join(editor, 'adapter.ts') },
    load(id) {
      if (id === join(editor, 'adapter.ts')) return [
        "export { parseProject } from './src/features/project/model/project-schema'",
        "export { apiEndpointUsages } from './src/features/project/model/apiConfig'",
        "export { createZip } from './src/features/project/export/zip'",
      ].join('\n')
    },
  }],
})
const { output } = await bundle.generate({ format: 'cjs' })
await bundle.close()
files.set('adapter.cjs', Buffer.from(output[0].code))
const publicDir = join(editor, 'public')
for (const path of await readdir(publicDir, { recursive: true })) {
  const name = path.replaceAll('\\', '/')
  if (!name.startsWith('runtime-template/') && /\.(png|jpe?g|gif|webp|avif)$/i.test(name)) {
    files.set('images/' + name, await readFile(join(publicDir, path)))
  }
}
const manifest = JSON.stringify({
  entry: 'index.runtime.html', documentVersion: 1,
  files: [...files.keys()].sort().map(path => ({ path, bytes: files.get(path).length, sha256: sha(files.get(path)) })),
})
const version = sha(manifest)
const target = join(root, version)
await mkdir(root, { recursive: true })
if (!(await readdir(root)).includes(version)) {
  const tmp = join(root, randomUUID())
  for (const [name, data] of files) {
    await mkdir(resolve(tmp, name, '..'), { recursive: true })
    await writeFile(join(tmp, name), data)
  }
  await writeFile(join(tmp, 'manifest.json'), manifest)
  await rename(tmp, target)
}
const pointer = join(root, randomUUID())
await writeFile(pointer, version)
await rename(pointer, join(root, 'current'))
console.log('已发布模板', version)
