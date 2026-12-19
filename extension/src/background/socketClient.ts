import { io, type Socket } from 'socket.io-client'
import { SOCKET_EVENTS } from '../shared/events'
import { saveState } from './stateManager'
import type { ExtensionMessage, ExtensionState, Participant } from '../shared/messages'
import { DEFAULT_STATE } from '../shared/messages'

const SERVER_URL = 'https://syncwatch-backend-vwk3.onrender.com'

let socket: Socket | null = null
let pingInterval: ReturnType<typeof setInterval> | null = null
let pingSentAt = 0

let admittedPlayback: RoomStatePayload['playback'] | null = null
let matchingVideo = false
let state: ExtensionState = { ...DEFAULT_STATE }

export function getSocket(): Socket | null {
  return socket
}

export function getState(): ExtensionState {
  return state
}

export function patchState(partial: Partial<ExtensionState>): void {
  state = { ...state, ...partial }
}

export function notifyPopup(message: ExtensionMessage): void {
  chrome.runtime.sendMessage(message).catch(() => {})
}

// ─── Exact shapes the server sends ───────────────────────────────────────────

/**
 * room_state payload (sent to the joining socket only).
 * It is the full serialized RoomState — participants is an array, not a Map.
 * There is NO top-level `role` field; the role lives inside each Participant.
 */
type RoomStatePayload = {
  id: string
  participants: ServerParticipant[]
  playback: {
    hostId: string
    isPlaying: boolean
    currentTime: number
    lastUpdatedAt: number
  }
  controlPolicy: string
  // (other fields we don't use are ignored)
}

/**
 * participant_update payload — the server sends a SINGLE Participant object
 * (not an array, not a wrapper object).
 * It can also carry status === 'removed' when someone permanently leaves.
 */
type ServerParticipant = {
  id: string
  nickname: string
  role: 'host' | 'viewer'
  status: 'ready' | 'buffering' | 'disconnected' | 'removed'
  fileHash: string | null
  latencyMs: number
  joinedAt: number
}

type PlaybackBroadcastPayload = {
  action: string
  currentTime: number
  timestamp: number
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function toParticipant(p: ServerParticipant): Participant {
  return { id: p.id, nickname: p.nickname, role: p.role, latencyMs: p.latencyMs }
}

// ─── Socket init ──────────────────────────────────────────────────────────────

export function initSocket(onYouTubeTabNeeded?: () => Promise<number | null>): Socket {
  if (socket) return socket

  socket = io(SERVER_URL, {
    reconnection: true,
    reconnectionAttempts: 5,
    reconnectionDelay: 2000,
    reconnectionDelayMax: 10_000,
    timeout: 20_000,
    transports: ['websocket', 'polling'],
  })

  // ── connect ─────────────────────────────────────────────────────────────────
  socket.on('connect', async () => {
    const shouldRejoin = !joining
    patchState({ connectionStatus: 'connected' })
    startPingInterval()
    await saveState({ connectionStatus: 'connected' })

    // Re-join room after service-worker wake / reconnect
    if (shouldRejoin && state.roomId && state.nickname) {
      socket!.emit(SOCKET_EVENTS.JOIN_ROOM, {
        roomId: state.roomId,
        nickname: state.nickname,
      })
    }

    notifyPopup({ type: 'STATE_UPDATE', state })
  })

  // ── disconnect ──────────────────────────────────────────────────────────────
  socket.on('disconnect', async () => {
    patchState({ connectionStatus: 'disconnected' })
    await saveState({ connectionStatus: 'disconnected' })
    notifyPopup({ type: 'STATE_UPDATE', state })
    stopPingInterval()
  })

  socket.on('connect_error', () => {
    patchState({ connectionStatus: 'disconnected' })
    notifyPopup({ type: 'STATE_UPDATE', state })
  })

  // ── room_state ───────────────────────────────────────────────────────────────
  // Sent ONLY to the socket that just joined.
  // The full room object is spread — there is NO top-level `role` field.
  // We find our own role by looking up socket.id in the participants array.
  socket.on(SOCKET_EVENTS.ROOM_STATE, async (data: RoomStatePayload) => {
    const mySocketId = socket!.id

    const me = data.participants.find(p => p.id === mySocketId)
    // Fall back to whatever role we already have (e.g. restored from storage)
    if (!me || data.id !== state.roomId) return
    const myRole: 'host' | 'viewer' = me.role

    admittedPlayback = data.playback
    matchingVideo = false
    const participants: Participant[] = data.participants.map(toParticipant)

    patchState({ participants, role: myRole, isInRoom: true, connectionStatus: 'connected' })
    await saveState({ role: myRole })
    // Announce the selected video after admission, including reconnects.
    if (state.videoId) {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(state.videoId))
      const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
      socket?.emit(SOCKET_EVENTS.FILE_VERIFIED, { hash, name: `YouTube: ${state.videoId}`, size: 0 })
    }
    notifyPopup({ type: 'STATE_UPDATE', state })
  })

  // ── participant_update ───────────────────────────────────────────────────────
  // Sent to ALL OTHER sockets in the room (not the one who just joined).
  // Payload is a SINGLE Participant object — NOT an array, NOT { participants: [] }.
  // We merge/add/remove it into our local participants array.
  socket.on(SOCKET_EVENTS.PARTICIPANT_UPDATE, (p: ServerParticipant) => {
    let updated: Participant[]

    if (p.status === 'removed') {
      // Participant permanently left — remove from list
      updated = state.participants.filter(existing => existing.id !== p.id)
    } else {
      const idx = state.participants.findIndex(existing => existing.id === p.id)
      const entry = toParticipant(p)
      if (idx >= 0) {
        // Update existing entry
        updated = [...state.participants]
        updated[idx] = entry
      } else {
        // New participant joined
        updated = [...state.participants, entry]
      }
    }

    patchState({ participants: updated })
    notifyPopup({ type: 'STATE_UPDATE', state })
  })

  socket.on('file_match', async () => {
    matchingVideo = true
    if (state.role !== 'viewer' || !admittedPlayback) return
    const playback = admittedPlayback
    admittedPlayback = null
    const tabId = onYouTubeTabNeeded ? await onYouTubeTabNeeded() : null
    if (tabId === null) return
    const elapsed = playback.isPlaying ? Math.max(0, (Date.now() - playback.lastUpdatedAt) / 1000) : 0
    await chrome.tabs.sendMessage(tabId, { type: 'APPLY_PLAYBACK', action: playback.isPlaying ? 'play' : 'pause', currentTime: playback.currentTime + elapsed }).catch(() => {})
  })
  socket.on('file_mismatch', () => { matchingVideo = false })

  // ── playback_broadcast ───────────────────────────────────────────────────────
  socket.on(SOCKET_EVENTS.PLAYBACK_BROADCAST, async (data: PlaybackBroadcastPayload) => {
    if (!matchingVideo) return
    const tabId = onYouTubeTabNeeded ? await onYouTubeTabNeeded() : null
    if (tabId === null) return

    chrome.tabs.sendMessage(tabId, {
      type: 'APPLY_PLAYBACK',
      action: data.action,
      currentTime: data.currentTime,
    }).catch(() => {})
  })

  // ── pong ─────────────────────────────────────────────────────────────────────
  socket.on(SOCKET_EVENTS.PONG, () => {
    const latencyMs = Math.round((Date.now() - pingSentAt) / 2)
    patchState({ latencyMs })
    notifyPopup({ type: 'STATE_UPDATE', state })
  })

  return socket
}

// ─── Ping interval ────────────────────────────────────────────────────────────

export function startPingInterval(): void {
  stopPingInterval()
  pingInterval = setInterval(() => {
    if (!state.isInRoom || !socket?.connected) return
    pingSentAt = Date.now()
    // Server echoes the payload back; we send sentAt for compatibility
    socket.emit(SOCKET_EVENTS.PING, { sentAt: pingSentAt })
  }, 10_000)
}

export function stopPingInterval(): void {
  if (pingInterval !== null) {
    clearInterval(pingInterval)
    pingInterval = null
  }
}

// ─── Teardown ─────────────────────────────────────────────────────────────────

export function disconnectSocket(): void {
  stopPingInterval()
  socket?.removeAllListeners()
  socket?.disconnect()
  socket = null
}


let joining = false
/** Resolve only after the server includes this socket in the requested room. */
export function joinRoom(roomId: string, nickname: string, password?: string): Promise<void> {
  if (!socket || joining) return Promise.reject(new Error('A room request is already in progress.'))
  const current = socket
  joining = true
  patchState({ roomId, nickname, isInRoom: false, connectionStatus: 'connecting' })
  return new Promise((resolve, reject) => {
    const cleanups: Array<() => void> = []
    const finish = (error?: string) => {
      clearTimeout(timer)
      cleanups.forEach(cleanup => cleanup())
      joining = false
      if (error) {
        patchState({ roomId: null, role: null, isInRoom: false })
        reject(new Error(error))
      } else resolve()
    }
    const listen = (event: string, handler: (...args: any[]) => void) => {
      current.on(event, handler)
      cleanups.push(() => current.off(event, handler))
    }
    const timer = setTimeout(() => finish('The room took too long to respond. Please try again.'), 25000)
    listen(SOCKET_EVENTS.ROOM_STATE, (data: RoomStatePayload) => {
      if (data.id === roomId && data.participants.some(p => p.id === current.id)) finish()
    })
    listen('room_not_found', () => finish('This room has ended or the invite has expired.'))
    listen('room_requires_password', () => finish('This room needs a PIN. Enter it below.'))
    listen('wrong_password', (data: { message?: string }) => finish(data?.message || 'Incorrect room PIN.'))
    listen('error', (data: { message?: string }) => finish(data?.message || 'Could not join this room.'))
    listen('connect_error', () => finish('Could not reach SyncWatch. Please try again.'))
    const send = () => current.emit(SOCKET_EVENTS.JOIN_ROOM, { roomId, nickname, password })
    if (current.connected) send()
    else { current.once('connect', send); cleanups.push(() => current.off('connect', send)) }
  })
}
