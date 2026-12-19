import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
const source = ts.transpileModule(readFileSync(new URL('../src/popup/detectVideo.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
function setup(ping) {
  const calls = [], exports = {}
  const chrome = {
    tabs: { sendMessage: ping },
    runtime: { getManifest: () => ({ content_scripts: [{ js: ['content.js'] }, { world: 'MAIN', js: ['page.js'] }] }) },
    scripting: { executeScript: async options => { calls.push(options) } },
  }
  vm.runInNewContext(source, { exports, chrome })
  return { detect: exports.detectVideo, calls }
}
test('healthy tabs need no reinjection', async () => {
  const app = setup(async () => ({ pong: true }))
  assert.equal(await app.detect(42), true)
  assert.equal(app.calls.length, 0)
})
test('a tab opened before installation recovers both script worlds and probes again', async () => {
  let attempts = 0
  const app = setup(async () => { if (++attempts === 1) throw new Error('Receiving end does not exist'); return { pong: true } })
  assert.equal(await app.detect(42), true)
  assert.equal(app.calls.length, 2)
  assert.equal(app.calls[0].world, 'MAIN')
  assert.equal(app.calls[0].files[0], 'page.js')
  assert.equal(app.calls[1].world, 'ISOLATED')
  assert.equal(app.calls[1].target.tabId, 42)
  assert.equal(attempts, 2)
})
test('permission failures propagate instead of claiming successful detection', async () => {
  const app = setup(async () => { throw new Error('No receiver') })
  // The recovery scripts ran, but no receiver came up.
  await assert.rejects(app.detect(42), /No receiver/)
})
