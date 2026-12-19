import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
const manifest = JSON.parse(readFileSync(new URL('../dist/manifest.json', import.meta.url), 'utf8'))
let polls = 0, listeners = 0
const window = { addEventListener: () => { listeners++ } }
for (const entry of manifest.content_scripts) {
  for (const path of entry.js) {
    const code = readFileSync(new URL(`../dist/${path}`, import.meta.url), 'utf8')
    assert.ok(!code.includes('chrome.runtime.getURL'), `${path} must not use an extension URL loader`)
    if (entry.world === 'MAIN') {
      const context = vm.createContext({ window, setInterval: () => { polls++ } })
      // The YouTube page world does not expose chrome.runtime. Execute twice
      // to check recovery never creates duplicate adapters or message listeners.
      vm.runInContext(code, context)
      vm.runInContext(code, context)
    }
  }
}
assert.equal(polls, 1)
assert.equal(listeners, 1)
console.log('Built scripts pass: MAIN world starts without extension APIs and reinjection is idempotent.')
let contentListener
const contentWindow = { location: { href: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }, addEventListener() {} }
const contentContext = vm.createContext({
  window: contentWindow, URL, console, setTimeout, clearTimeout, setInterval() {},
  chrome: { runtime: { id: 'build-test', onMessage: { addListener: handler => { contentListener = handler } } } },
})
vm.runInContext(readFileSync(new URL('../dist/content.js', import.meta.url), 'utf8'), contentContext)
let reply
contentListener({ type: 'PING' }, {}, value => { reply = value })
assert.equal(reply.pong, true)
console.log('Built content script registers its popup probe successfully.')
