import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const code = ts.transpileModule(readFileSync(new URL('../src/page/youtubeAdapter.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText

function setup() {
  let tick, receive, now = 0, state = 2, time = 10, ad = false
  const messages = [], calls = []
  const window = {
    location: { href: 'https://www.youtube.com/watch?v=abc', origin: 'https://www.youtube.com' },
    postMessage: message => messages.push(message),
    addEventListener: (_, handler) => { receive = handler },
  }
  const player = {
    getVideoData: () => ({ video_id: 'abc' }), getCurrentTime: () => time,
    getPlayerState: () => state, classList: { contains: () => ad },
    seekTo: value => { calls.push(['seek', value]); time = value },
    playVideo: () => { calls.push(['play']); state = 1 },
    pauseVideo: () => { calls.push(['pause']); state = 2 },
  }
  const context = { exports: {}, window, document: { querySelector: () => player }, URL,
    Date: { now: () => now }, setInterval: callback => { tick = callback } }
  vm.runInNewContext(code, context)
  context.exports.initYouTubeAdapter()
  tick()
  return { messages, calls, window,
    poll(ms = 500, nextTime = time) { now += ms; time = nextTime; tick() },
    setAd(value) { ad = value },
    remote(action, currentTime, source = window) {
      receive({ source, origin: window.location.origin, data: { source: 'SYNCWATCH_CONTENT', type: 'APPLY_PLAYBACK', action, currentTime } })
    },
  }
}

test('remote play aligns position and does not echo on later polls', () => {
  const app = setup()
  app.remote('play', 35)
  assert.deepEqual(app.calls, [['seek', 35], ['play']])
  app.poll(500, 35.5); app.poll(1500, 37)
  assert.equal(app.messages.filter(m => m.type === 'PLAYBACK_EVENT').length, 0)
})
test('rejects invalid positions and messages from another window', () => {
  const app = setup()
  app.remote('seek', -1); app.remote('seek', NaN); app.remote('play', 10, {})
  assert.deepEqual(app.calls, [])
})
test('does not manipulate ads', () => {
  const app = setup(); app.setAd(true); app.remote('seek', 90)
  app.poll(500, 80)
  assert.deepEqual(app.calls, [])
  assert.equal(app.messages.filter(m => m.type === 'PLAYBACK_EVENT').length, 0)
})
test('leaving a watch page clears the old player', () => {
  const app = setup(); app.window.location.href = 'https://www.youtube.com/'
  app.poll(); app.remote('play', 40)
  assert.deepEqual(app.calls, [])
  assert.equal(app.messages.at(-1).type, 'PLAYER_NOT_FOUND')
})
