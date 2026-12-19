import type { RoomState } from '../../../shared/types';

export const validLocalIdentity = (hash: unknown, size: unknown): hash is string =>
  typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) && !/^0+$/.test(hash) &&
  typeof size === 'number' && Number.isSafeInteger(size) && size > 0;

export function clearRoomFile(room: RoomState) {
  room.fileHash = null;
  room.fileSize = null;
  room.fileName = null;
  room.magnetURI = null;
  room.playback = { ...room.playback, isPlaying: false, currentTime: 0, lastUpdatedAt: Date.now() };
  for (const p of room.participants.values()) {
    p.fileHash = null;
    p.fileSize = null;
    p.status = 'disconnected';
  }
}

// Old rooms may have accepted a torrent or placeholder hash. They must
// go through local selection again, never regain torrent readiness.
export function sanitizeLocalRoom(room: RoomState): RoomState {
  if (room.magnetURI || (room.fileHash && !validLocalIdentity(room.fileHash, room.fileSize))) clearRoomFile(room);
  room.magnetURI = null;
  for (const p of room.participants.values()) {
    if (p.fileHash && !validLocalIdentity(p.fileHash, p.fileSize)) {
      p.fileHash = null;
      p.fileSize = null;
      p.status = 'disconnected';
    }
  }
  return room;
}
