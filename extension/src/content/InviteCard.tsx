import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { parseInvite, type YouTubeInvite } from '../shared/invite'
import type { ExtensionState, MessageResponse } from '../shared/messages'

function InviteCard({ invite }: { invite: YouTubeInvite }) {
  const [name, setName] = useState('')
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [joined, setJoined] = useState(false)
  const [error, setError] = useState('')
  const [dismissed, setDismissed] = useState(false)
  useEffect(() => {
    chrome.storage.local.get('nickname').then(data => setName(typeof data.nickname === 'string' ? data.nickname : ''))
    chrome.runtime.sendMessage({ type: 'GET_STATE' }).then((state: ExtensionState) => {
      if (state.isInRoom && state.roomId === invite.roomId) setJoined(true)
    }).catch(() => setError('Reload the page to reconnect to SyncWatch.'))
  }, [invite.roomId])
  if (dismissed) return null
  return <section aria-label="SyncWatch invitation">
    <button className="close" aria-label="Dismiss invitation" onClick={() => setDismissed(true)}>×</button>
    <span className="eyebrow">SYNCWATCH · YOU’RE INVITED</span>
    <h2>{joined ? 'You’re in. Enjoy the show.' : 'Movie night starts here.'}</h2>
    <p>{joined ? 'Playback follows your host. If YouTube blocks playback, click Play once.' : 'The right video is already open. Choose a name and join your friends.'}</p>
    {!joined && <form onSubmit={async event => {
      event.preventDefault()
      if (busy) return
      setBusy(true); setError('')
      try {
        const response: MessageResponse = await chrome.runtime.sendMessage({ type: 'JOIN_ROOM', roomId: invite.roomId, nickname: name.trim(), password: pin || undefined })
        if (!response?.success) throw new Error(response?.success === false ? response.error : 'Could not join. Please try again.')
        await chrome.storage.local.set({ nickname: name.trim() })
        setJoined(true)
      } catch (err) { setError(err instanceof Error ? err.message : 'Could not connect.') }
      finally { setBusy(false) }
    }}>
      <label htmlFor="sw-name">Your name</label>
      <input id="sw-name" value={name} onChange={event => setName(event.target.value)} required minLength={2} maxLength={24} autoComplete="nickname" placeholder="e.g. Pam" disabled={busy} />
      <details><summary>Have a room PIN?</summary><label htmlFor="sw-pin">Room PIN</label><input id="sw-pin" type="password" value={pin} onChange={event => setPin(event.target.value)} maxLength={8} disabled={busy} /></details>
      {error && <p role="alert" className="error">{error}</p>}
      <button className="join" disabled={busy || name.trim().length < 2}>{busy ? 'Joining your friends…' : 'Join watch party ↗'}</button>
    </form>}
    {joined && <button className="join" onClick={() => setDismissed(true)}>Let’s watch →</button>}
    <small>Room {invite.roomId} · Each person streams through YouTube.</small>
  </section>
}

const css = `
:host{all:initial;position:fixed;right:20px;bottom:24px;z-index:2147483647;width:min(350px,calc(100vw - 32px));font-family:system-ui,sans-serif;color:#f8f4ff;color-scheme:dark}
*{box-sizing:border-box}section{position:relative;padding:24px;background:#211d2a;border:1px solid #5d516d;border-radius:22px;box-shadow:0 16px 60px #0008;animation:arrive .3s ease-out}.eyebrow{font-size:10px;letter-spacing:1.5px;color:#c6b3ff;font-weight:750}h2{font-size:23px;line-height:1.15;margin:16px 0 10px;letter-spacing:-.7px}p{font-size:13px;line-height:1.5;color:#d1c8db;margin:0 0 18px}label{display:block;font-size:12px;margin-bottom:6px}input{width:100%;padding:12px;border-radius:10px;border:1px solid #756884;background:#15121a;color:#fff;font:inherit;font-size:14px}button{font:inherit;cursor:pointer}button:disabled{opacity:.6;cursor:wait}.close{position:absolute;right:14px;top:10px;border:0;background:none;color:#d1c8db;font-size:23px}.join{display:block;width:100%;padding:13px;border:0;border-radius:12px;background:#e3ff86;color:#252914;font-size:14px;font-weight:750;margin-top:16px;transition:transform .15s,background .15s}.join:hover:enabled{transform:translateY(-2px);background:#edffb3}small{display:block;margin-top:16px;color:#b9aec5;font-size:10px;line-height:1.5}summary{font-size:12px;cursor:pointer;margin:12px 0;color:#c6b3ff}.error{color:#ffb3aa;margin:12px 0 0}input:focus-visible,button:focus-visible,summary:focus-visible{outline:2px solid #c6b3ff;outline-offset:3px}@keyframes arrive{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:translateY(0)}}@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}`

export function mountInviteCard(): void {
  let currentKey = ''
  let cleanup: (() => void) | undefined
  const refresh = () => {
    const invite = parseInvite(window.location.href)
    const key = invite ? `${invite.roomId}:${invite.videoId}` : ''
    if (key === currentKey) return
    cleanup?.(); cleanup = undefined; currentKey = key
    if (!invite) return
    const host = document.createElement('div')
    host.id = 'syncwatch-invite'
    const shadow = host.attachShadow({ mode: 'open' })
    const style = document.createElement('style'); style.textContent = css; shadow.appendChild(style)
    const container = document.createElement('div'); shadow.appendChild(container)
    document.body.appendChild(host)
    const root = createRoot(container); root.render(<InviteCard invite={invite} />)
    cleanup = () => { root.unmount(); host.remove() }
  }
  refresh()
  window.addEventListener('yt-navigate-finish', refresh)
  window.addEventListener('popstate', refresh)
  setInterval(refresh, 1000)
}
