import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
const exports = {}
vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/shared/invite.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { exports, URL })
test('share links preserve the exact room and video and open on YouTube', () => {
  const link = exports.createInvite({ roomId: 'sam-movie', videoId: 'dQw4w9WgXcQ' })
  assert.equal(link, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&sw_room=sam-movie')
  const invite = exports.parseInvite(link)
  assert.equal(invite.roomId, 'sam-movie'); assert.equal(invite.videoId, 'dQw4w9WgXcQ')
})
test('rejects malformed links and lookalike hosts', () => {
  for (const url of ['javascript:alert(1)', 'https://www.youtube.com.evil.com/watch?v=dQw4w9WgXcQ&sw_room=123456', 'https://www.youtube.com/watch?v=bad&sw_room=123456', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&sw_room=../../x']) {
    assert.equal(exports.parseInvite(url), null)
  }
})
