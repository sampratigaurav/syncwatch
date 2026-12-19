import { build } from 'vite'
import { readFile, writeFile, cp } from 'node:fs/promises'
import { watch } from 'node:fs'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
async function compile() {
  await build()
  // Content scripts are classic scripts. Bundle all imports, including React,
  // directly so neither world needs dynamic imports or extension URL loaders.
  for (const [name, entry] of [['content', 'src/content/index.tsx'], ['page', 'src/page/index.ts']]) {
    await build({ configFile: false, build: {
      outDir: 'dist', emptyOutDir: false, target: 'chrome116',
      lib: { entry, name: `SyncWatch_${name}`, formats: ['iife'], fileName: () => `${name}.js` },
      minify: true,
    }, define: { 'process.env.NODE_ENV': JSON.stringify('production') }, esbuild: { jsx: 'automatic' } })
  }
  const manifest = JSON.parse(await readFile('manifest.json', 'utf8'))
  manifest.background.service_worker = 'assets/background.js'
  manifest.content_scripts[0].js = ['content.js']
  manifest.content_scripts[1].js = ['page.js']
  await writeFile('dist/manifest.json', JSON.stringify(manifest, null, 2))
  await cp('icons', 'dist/icons', { recursive: true })
}
await compile()
if (process.argv.includes('--watch')) {
  let timer, running = false, pending = false
  const rebuild = async () => {
    if (running) { pending = true; return }
    running = true
    try { await compile() } catch (error) { console.error(error) }
    finally { running = false; if (pending) { pending = false; await rebuild() } }
  }
  watch('src', { recursive: true }, () => { clearTimeout(timer); timer = setTimeout(rebuild, 150) })
}
