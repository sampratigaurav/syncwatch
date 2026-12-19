export type YouTubeInvite = { roomId: string; videoId: string }
const roomPattern = /^[a-zA-Z0-9_-]{1,64}$/
const videoPattern = /^[a-zA-Z0-9_-]{11}$/

/** A normal YouTube link remains usable even before the extension is installed. */
export function createInvite(invite: YouTubeInvite): string {
  if (!roomPattern.test(invite.roomId) || !videoPattern.test(invite.videoId)) {
    throw new Error('Open a YouTube video before sharing an invite.')
  }
  const url = new URL('https://www.youtube.com/watch')
  url.searchParams.set('v', invite.videoId)
  url.searchParams.set('sw_room', invite.roomId)
  return url.href
}

export function parseInvite(value: string): YouTubeInvite | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.hostname !== 'www.youtube.com' || url.pathname !== '/watch') return null
    const roomId = url.searchParams.get('sw_room') ?? ''
    const videoId = url.searchParams.get('v') ?? ''
    return roomPattern.test(roomId) && videoPattern.test(videoId) ? { roomId, videoId } : null
  } catch { return null }
}
