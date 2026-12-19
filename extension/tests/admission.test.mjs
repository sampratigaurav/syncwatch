import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
function setup() {
  const socket = new EventEmitter(); socket.id = 'guest'; socket.connected = true
  const exported = {}
  const events = { JOIN_ROOM: 'join_room', ROOM_STATE: 'room_state' }
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/background/socketClient.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, {
    exports: exported, require: name => name === 'socket.io-client' ? { io: () => socket } : name.endsWith('events') ? { SOCKET_EVENTS: events } : name.endsWith('stateManager') ? { saveState: async () => {} } : { DEFAULT_STATE: { isInRoom: false } },
    chrome: { runtime: { sendMessage: async () => {} } }, setTimeout, clearTimeout,
  })
  exported.initSocket()
  return { api: exported, socket }
}
test('membership is confirmed by the matching server room and participant', async () => {
  const { api, socket } = setup()
  const joined = api.joinRoom('123456', 'Pam')
  assert.equal(api.getState().isInRoom, false)
  socket.emit('room_state', { id: 'different', participants: [{ id: 'guest', role: 'viewer' }] })
  assert.equal(api.getState().isInRoom, false)
  socket.emit('room_state', { id: '123456', participants: [{ id: 'guest', role: 'viewer' }], playback: {} })
  await joined
  assert.equal(api.getState().isInRoom, true)
})
test('expired invites and PIN failures reject admission without false membership', async () => {
  for (const event of ['room_not_found', 'room_requires_password', 'wrong_password', 'connect_error']) {
    const { api, socket } = setup()
    const joined = api.joinRoom('123456', 'Pam')
    socket.emit(event, {})
    await assert.rejects(joined)
    assert.equal(api.getState().isInRoom, false)
    assert.equal(api.getState().roomId, null)
  }
})
