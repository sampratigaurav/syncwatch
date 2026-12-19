import { clearRoomFile, sanitizeLocalRoom, validLocalIdentity } from '../rooms/localOnly';
import type { RoomState } from '../../../shared/types';
const hash = 'a'.repeat(64);
const room = () => ({
  magnetURI: 'magnet:?xt=legacy', fileHash: '0'.repeat(64), fileSize: 0, fileName: 'legacy',
  playback: { isPlaying: true, currentTime: 42, hostId: 'a', lastUpdatedAt: 1 },
  participants: new Map([['a', { id: 'a', fileHash: '0'.repeat(64), status: 'ready' }]]),
} as unknown as RoomState);
describe('local room enforcement', () => {
  it('rejects zero placeholder identities, empty files and fractional sizes', () => {
    expect(validLocalIdentity('0'.repeat(64), 100)).toBe(false);
    expect(validLocalIdentity(hash, 0)).toBe(false);
    expect(validLocalIdentity(hash, 0.5)).toBe(false);
    expect(validLocalIdentity(hash, 100)).toBe(true);
  });
  it('sanitizes old torrents and invalidates readiness', () => {
    const result = sanitizeLocalRoom(room());
    expect(result.magnetURI).toBeNull();
    expect(result.fileHash).toBeNull();
    expect(result.participants.get('a')?.status).toBe('disconnected');
    expect(result.playback.isPlaying).toBe(false);
  });
  it('preserves valid local identities on rejoin', () => {
    const r = room();
    r.magnetURI = null; r.fileHash = hash; r.fileSize = 100;
    Object.assign(r.participants.get('a')!, { fileHash: hash, fileSize: 100 });
    expect(sanitizeLocalRoom(r).participants.get('a')?.status).toBe('ready');
    clearRoomFile(r);
    expect(r.participants.get('a')?.fileHash).toBeNull();
  });
});

jest.mock('../rooms/RoomManager', () => ({
  getRoom: jest.fn(), setRoom: jest.fn(), deleteRoom: jest.fn(), redisClient: {}
}));
jest.mock('../firebase', () => ({ auth: null }));
import { setupSocketHandlers } from '../socket/handlers';
import { getRoom, setRoom } from '../rooms/RoomManager';
import { EVENTS, LOCAL_PROTOCOL } from '../../../shared/socketEvents';

describe('socket local-only integration (fake transports)', () => {
  it('rejects legacy joins, magnets, placeholder verification; matches a late guest and resets on replacement', async () => {
    const r = { ...room(), id: 'local-test-room', hasPassword: false, participants: new Map(),
      magnetURI: null, fileHash: null, fileSize: null, fileName: null, voiceParticipants: [], controllerIds: [], controlPolicy: 'host_only' } as unknown as RoomState;
    (getRoom as jest.Mock).mockResolvedValue(r);
    (setRoom as jest.Mock).mockResolvedValue(undefined);
    const broadcast = jest.fn();
    let connect!: (socket: any) => void;
    const io = { use: jest.fn(), on: (_event: string, fn: typeof connect) => { connect = fn; }, to: () => ({ emit: broadcast }) };
    setupSocketHandlers(io as any);
    const makeSocket = (id: string) => {
      const actions = new Map<string, (...args: any[]) => any>();
      const socket = { id, on: (event: string, fn: (...args: any[]) => any) => actions.set(event, fn), emit: jest.fn(),
        join: jest.fn(), to: () => ({ emit: broadcast }), request: {}, handshake: { address: 'test' } };
      connect(socket);
      return { socket, send: (event: string, data?: any) => actions.get(event)?.(data) };
    };
    const host = makeSocket('host-fake');
    await host.send(EVENTS.JOIN_ROOM, { roomId: r.id, nickname: 'Host' });
    expect(host.socket.emit).toHaveBeenCalledWith(EVENTS.CLIENT_UPDATE_REQUIRED);
    expect(r.participants.size).toBe(0);
    await host.send(EVENTS.JOIN_ROOM, { roomId: r.id, nickname: 'Host', localProtocol: LOCAL_PROTOCOL });
    await host.send(EVENTS.SET_MAGNET_LINK, { magnetURI: 'magnet:?xt=legacy' });
    expect(r.magnetURI).toBeNull();
    await host.send(EVENTS.FILE_VERIFIED, { hash: '0'.repeat(64), size: 0, name: 'legacy' });
    expect(r.fileHash).toBeNull();
    await host.send(EVENTS.FILE_VERIFIED, { hash, size: 100, name: 'owned.mp4' });
    expect(r.fileHash).toBe(hash);
    const guest = makeSocket('guest-fake');
    await guest.send(EVENTS.JOIN_ROOM, { roomId: r.id, nickname: 'Guest', localProtocol: LOCAL_PROTOCOL });
    await guest.send(EVENTS.FILE_VERIFIED, { hash, size: 100, name: 'copy.mp4' });
    expect(r.participants.get('guest-fake')?.status).toBe('ready');
    await host.send(EVENTS.FILE_SELECTION_STARTED);
    expect(r.participants.get('guest-fake')?.status).toBe('disconnected');
    expect(r.fileHash).toBeNull();
    await host.send(EVENTS.FILE_VERIFIED, { hash: 'b'.repeat(64), size: 100, name: 'replacement.mp4' });
    await guest.send(EVENTS.FILE_VERIFIED, { hash, size: 100, name: 'old.mp4', confirmHostHash: hash });
    expect(r.participants.get('guest-fake')?.status).toBe('disconnected');
    await guest.send(EVENTS.FILE_VERIFIED, { hash, size: 100, name: 'alternate.mp4', confirmHostHash: 'b'.repeat(64) });
    expect(r.participants.get('guest-fake')?.status).toBe('ready');
  });
});
