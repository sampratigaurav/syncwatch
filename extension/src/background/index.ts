import {
  initSocket,
  joinRoom,
  getSocket,
  getState,
  patchState,
  notifyPopup,
  disconnectSocket,
  startPingInterval,
} from './socketClient'
import { saveState, loadState, clearState } from './stateManager'
import { SOCKET_EVENTS } from '../shared/events'
import { DEFAULT_STATE } from '../shared/messages'
import type { ExtensionMessage, MessageResponse, ExtensionState } from '../shared/messages'

const SERVER_URL = 'https://syncwatch-backend-vwk3.onrender.com'

let activeYouTubeTabId: number | null = null
let admissionBusy = false
let driftInterval: ReturnType<typeof setInterval> | null = null

// ─── Wake-readiness gate ──────────────────────────────────────────────────────
// Message handlers must await this before reading state, so they don't race
// against onWake()'s async storage read.
let wakeReady: Promise<void>

async function onWake(): Promise<void> {
  const stored = await loadState()
  const binding = await chrome.storage.session.get('activeYouTubeTabId')
  activeYouTubeTabId = typeof binding.activeYouTubeTabId === 'number' ? binding.activeYouTubeTabId : null
  patchState(stored)

  if (stored.roomId && stored.nickname) {
    initSocket(getYouTubeTabId)
    startPingInterval()
    if (stored.role === 'host') startDriftCorrection()
  }
}

wakeReady = onWake().catch(console.error) as Promise<void>

// ─── SHA-256 ──────────────────────────────────────────────────────────────────

async function sha256Hex(text: string): Promise<string> {
  const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

// ─── YouTube tab helpers ──────────────────────────────────────────────────────

async function getYouTubeTabId(): Promise<number | null> {
  if (activeYouTubeTabId !== null) {
    try {
      const tab = await chrome.tabs.get(activeYouTubeTabId)
      if (tab.url?.startsWith('https://www.youtube.com/watch?')) return activeYouTubeTabId
    } catch {
      activeYouTubeTabId = null
    }
  }
  return null
}

// (Script injection is not done programmatically — loader filenames are
// content-hashed and change each build.  The popup's PING probe already
// tells the user to refresh their YouTube tab if the content script is
// absent, which is the correct and reliable fix.)

// ─── Drift correction (host only, every 5 s) ─────────────────────────────────

function startDriftCorrection(): void {
  if (driftInterval !== null) clearInterval(driftInterval)

  driftInterval = setInterval(async () => {
    const state = getState()
    if (!state.isInRoom || state.role !== 'host') return

    const tabId = await getYouTubeTabId()
    if (tabId === null) return

    chrome.tabs.sendMessage(
      tabId,
      { type: 'GET_CURRENT_TIME' } satisfies ExtensionMessage,
      (response: { currentTime: number } | undefined) => {
        if (chrome.runtime.lastError || typeof response?.currentTime !== 'number' || !Number.isFinite(response.currentTime)) return
        const socket = getSocket()
        if (socket?.connected) {
          socket.emit(SOCKET_EVENTS.PLAYBACK_EVENT, {
            action: 'sync_check',
            currentTime: response.currentTime,
            timestamp: Date.now(),
          })
        }
      },
    )
  }, 5_000)
}

function stopDriftCorrection(): void {
  if (driftInterval !== null) {
    clearInterval(driftInterval)
    driftInterval = null
  }
}

// ─── Main message handler ─────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener(
  (
    message: ExtensionMessage,
    sender: chrome.runtime.MessageSender,
    sendResponse: (r: MessageResponse | ExtensionState | { pong: true }) => void,
  ) => {
    if (!getState().isInRoom && sender.tab?.id && sender.url?.startsWith('https://www.youtube.com/')) {
      activeYouTubeTabId = sender.tab.id
    }

    let ownsAdmission = false
    const handle = async (): Promise<void> => {
      // Wait for state to be restored from storage before handling any message.
      await wakeReady

      if (message.type === 'CREATE_ROOM' || message.type === 'JOIN_ROOM') {
        if (admissionBusy) {
          sendResponse({ success: false, error: 'Already connecting to a room. Please wait.' })
          return
        }
        if (getState().isInRoom) {
          sendResponse({ success: false, error: 'Leave your current room first.' })
          return
        }
        admissionBusy = true
        ownsAdmission = true
        const tab = sender.tab ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0]
        const url = tab?.url ? new URL(tab.url) : null
        const videoId = url?.searchParams.get('v')
        if (!tab?.id || url?.hostname !== 'www.youtube.com' || url.pathname !== '/watch' || !videoId) {
          sendResponse({ success: false, error: 'Open a YouTube video first.' })
          return
        }
        activeYouTubeTabId = tab.id
        patchState({ videoId })
        await chrome.storage.session.set({ activeYouTubeTabId })
      }

      switch (message.type) {

        // ── CREATE_ROOM ────────────────────────────────────────────────────
        case 'CREATE_ROOM': {
          let roomId: string
          try {
            const res = await fetch(`${SERVER_URL}/api/rooms`, {
              method: 'POST',
              signal: AbortSignal.timeout(15000),
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({}),
            })
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            const data = (await res.json()) as { roomId: string }
            roomId = data.roomId
          } catch (e) {
            console.error('[SW] CREATE_ROOM fetch failed', e)
            sendResponse({ success: false, error: 'Failed to create room' })
            return
          }

          initSocket(getYouTubeTabId)
          await joinRoom(roomId, message.nickname)
          await saveState({ roomId, nickname: message.nickname, role: getState().role, connectionStatus: 'connected', videoId: getState().videoId, socketId: null })

          startPingInterval()
          startDriftCorrection()

          sendResponse({ success: true, roomId })
          notifyPopup({ type: 'STATE_UPDATE', state: getState() })
          break
        }

        // ── JOIN_ROOM ──────────────────────────────────────────────────────
        case 'JOIN_ROOM': {
          try {
            const res = await fetch(`${SERVER_URL}/api/rooms/${encodeURIComponent(message.roomId)}/exists`, { signal: AbortSignal.timeout(15000) })
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            const data = (await res.json()) as { exists: boolean }
            if (!data.exists) { sendResponse({ success: false, error: 'Room not found' }); return }
          } catch (e) {
            console.error('[SW] JOIN_ROOM check failed', e)
            sendResponse({ success: false, error: 'Could not reach server' })
            return
          }

          initSocket(getYouTubeTabId)
          await joinRoom(message.roomId, message.nickname, message.password)
          await saveState({ roomId: message.roomId, nickname: message.nickname, role: getState().role, connectionStatus: 'connected', videoId: getState().videoId, socketId: null })

          startPingInterval()
          sendResponse({ success: true })
          notifyPopup({ type: 'STATE_UPDATE', state: getState() })
          break
        }

        // ── LEAVE_ROOM ─────────────────────────────────────────────────────
        case 'LEAVE_ROOM': {
          stopDriftCorrection()
          disconnectSocket()
          await clearState()
          patchState({ ...DEFAULT_STATE })
          sendResponse({ success: true })
          notifyPopup({ type: 'STATE_UPDATE', state: getState() })
          break
        }

        // ── GET_STATE ──────────────────────────────────────────────────────
        case 'GET_STATE': {
          sendResponse(getState())
          break
        }

        // ── PLAYBACK_EVENT ─────────────────────────────────────────────────
        case 'PLAYBACK_EVENT': {
          const state = getState()
          if (!state.isInRoom || state.role !== 'host' || sender.tab?.id !== activeYouTubeTabId) {
            console.warn('[SW] PLAYBACK_EVENT dropped — not in room')
            break
          }
          const socket = getSocket()
          if (!socket) {
            console.warn('[SW] PLAYBACK_EVENT dropped — no socket')
            break
          }
          // Emit regardless of socket.connected — socket.io buffers until connected.
          console.log('[SW] Emitting playback_event', message.action, message.currentTime)
          socket.emit(SOCKET_EVENTS.PLAYBACK_EVENT, {
            action: message.action,
            currentTime: message.currentTime,
            timestamp: message.timestamp,
          })
          break
        }

        // ── PLAYER_READY ───────────────────────────────────────────────────
        case 'PLAYER_READY': {
          if (getState().isInRoom && sender.tab?.id !== activeYouTubeTabId) break
          if (sender.tab?.id) activeYouTubeTabId = sender.tab.id
          patchState({ videoId: message.videoId })
          await saveState({ videoId: message.videoId })
          console.log('[SW] Player ready, videoId:', message.videoId)

          const socket = getSocket()
          if (socket) {
            const hash = await sha256Hex(message.videoId)
            socket.emit(SOCKET_EVENTS.FILE_VERIFIED, { hash, name: `YouTube: ${message.videoId}`, size: 0 })
          }
          break
        }

        case 'PLAYER_NOT_FOUND': {
          if (sender.tab?.id === activeYouTubeTabId) patchState({ videoId: null })
          break
        }

        default:
          break
      }
    }

    handle().catch((error) => {
      console.error('[SW] Request failed', error)
      sendResponse({ success: false, error: error instanceof Error ? error.message : 'Something went wrong. Please try again.' })
    }).finally(() => { if (ownsAdmission) admissionBusy = false })
    return true
  },
)
