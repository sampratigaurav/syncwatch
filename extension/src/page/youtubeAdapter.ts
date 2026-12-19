/** YouTube's player API is private: keep all integration details in this adapter. */
interface YTPlayer extends HTMLElement {
  playVideo(): void
  pauseVideo(): void
  seekTo(seconds: number, allowSeekAhead: boolean): void
  getCurrentTime(): number
  getPlayerState(): number
  getVideoData(): { video_id: string }
}

let player: YTPlayer | null = null
let videoId = ''
let lastState: number | null = null
let lastTime = 0
let lastPoll = 0
let suppressUntil = 0
let started = false
let pendingRemote: { action: string; currentTime: number } | null = null

function post(payload: Record<string, unknown>): void {
  window.postMessage({ source: 'SYNCWATCH_PAGE', ...payload }, window.location.origin)
}

function inAd(): boolean {
  return !!player?.classList.contains('ad-showing') || !!player?.classList.contains('ad-interrupting')
}

function reset(): void {
  player = null
  videoId = ''
  lastState = null
  suppressUntil = 0
}

export function initYouTubeAdapter(): void {
  if (started) return
  started = true
  window.addEventListener('message', handleContentMessage)
  // One discovery/poll loop also handles YouTube SPA navigation and replaced players.
  setInterval(() => {
    const url = new URL(window.location.href)
    const requestedId = url.pathname === '/watch' ? url.searchParams.get('v') : null
    const next = document.querySelector('#movie_player') as YTPlayer | null
    if (!requestedId || !next || typeof next.getVideoData !== 'function' ||
        typeof next.getCurrentTime !== 'function' || typeof next.getPlayerState !== 'function') {
      if (!requestedId) pendingRemote = null
      if (player) post({ type: 'PLAYER_NOT_FOUND' })
      reset()
      return
    }
    const actualId = next.getVideoData().video_id
    if (actualId !== requestedId) return // Navigation hasn't finished loading the new video.
    const now = Date.now()
    const state = next.getPlayerState()
    const time = next.getCurrentTime()
    if (!Number.isFinite(time)) return
    if (player !== next || videoId !== actualId) {
      player = next
      videoId = actualId
      lastState = state
      lastTime = time
      lastPoll = now
      post({ type: 'PLAYER_READY', videoId })
      if (pendingRemote) {
        const pending = pendingRemote
        pendingRemote = null
        applyPlayback(pending.action, pending.currentTime)
      }
      return
    }
    if (!inAd() && now >= suppressUntil) {
      if (state !== lastState && (state === 1 || state === 2)) {
        post({ type: 'PLAYBACK_EVENT', action: state === 1 ? 'play' : 'pause', currentTime: time, timestamp: now })
      }
      // Account for delayed/background timers instead of mistaking elapsed playback for a seek.
      const elapsed = lastState === 1 ? (now - lastPoll) / 1000 : 0
      if (state !== 3 && Math.abs(time - lastTime - elapsed) > 1.5) {
        post({ type: 'PLAYBACK_EVENT', action: 'seek', currentTime: time, timestamp: now })
      }
    }
    // Always refresh the baseline, including during remote changes and ads.
    lastState = state
    lastTime = time
    lastPoll = now
  }, 500)
}

function handleContentMessage(event: MessageEvent): void {
  if (event.source !== window || event.origin !== window.location.origin) return
  const data = event.data
  if (!data || data.source !== 'SYNCWATCH_CONTENT') return
  if (data.type === 'GET_CURRENT_TIME') {
    post({ type: 'CURRENT_TIME_RESPONSE', currentTime: player && !inAd() ? player.getCurrentTime() : null })
    return
  }
  if (data.type !== 'APPLY_PLAYBACK') return
  const { action, currentTime } = data
  if (!['play', 'pause', 'seek', 'sync_check'].includes(action) ||
      typeof currentTime !== 'number' || !Number.isFinite(currentTime) || currentTime < 0) return
  if (!player) {
    if (new URL(window.location.href).pathname === '/watch') pendingRemote = { action, currentTime }
    return
  }
  applyPlayback(action, currentTime)
}

function applyPlayback(action: string, currentTime: number): void {
  if (!player || inAd()) return
  suppressUntil = Date.now() + 1500
  if (action === 'seek' || Math.abs(player.getCurrentTime() - currentTime) > 0.5) {
    player.seekTo(currentTime, true)
  }
  if (action === 'play') player.playVideo()
  if (action === 'pause') player.pauseVideo()
  lastState = player.getPlayerState()
  lastTime = player.getCurrentTime()
  lastPoll = Date.now()
}
