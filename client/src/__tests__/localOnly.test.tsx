import { act, renderHook, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EVENTS } from '../../../shared/socketEvents';
const { transport, handlers, identity } = vi.hoisted(() => {
  const handlers = new Map<string, (...args: any[]) => void>();
  return {
    handlers,
    transport: {
      id: 'host', connected: true, emit: vi.fn(), connect: vi.fn(),
      on: vi.fn((event: string, fn: (...args: any[]) => void) => handlers.set(event, fn)),
      off: vi.fn((event: string) => handlers.delete(event)),
    },
    identity: vi.fn(),
  };
});
vi.mock('socket.io-client', () => ({ io: () => transport }));
vi.mock('../hooks/useSoundEffects', () => { const effects = { playMessageSound: vi.fn(), playJoinSound: vi.fn(), playLeaveSound: vi.fn() }; return { useSoundEffects: () => effects }; });
vi.mock('../lib/probeLocalVideo', () => ({ probeLocalVideo: async () => {} }));
vi.mock('../lib/localFileIdentity', () => ({ localFileIdentity: identity }));
import { useFileVerify } from '../hooks/useFileVerify';
import { useSocket } from '../hooks/useSocket';
import { useRoomStore } from '../store/roomStore';

const fixture = (name: string) => new File(['owned fixture'], name, { type: 'video/mp4' });
const A = 'a'.repeat(64), B = 'b'.repeat(64);
let nextUrl = 0;
beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:fixture-' + ++nextUrl);
  URL.revokeObjectURL = vi.fn();
  useRoomStore.getState().clearRoomState();
  useRoomStore.setState({ roomId: 'room', role: 'host', nickname: 'Test' });
  transport.emit.mockClear();
  identity.mockReset();
  handlers.clear();
});
afterEach(cleanup);

describe('local-only selection', () => {
  it('publishes only file identity and no magnet or video bytes', async () => {
    identity.mockResolvedValue(A);
    const { result } = renderHook(useFileVerify);
    const file = fixture('owned.mp4');
    await act(async () => result.current.verifyFile(file));
    expect(transport.emit.mock.calls).toEqual([
      [EVENTS.FILE_SELECTION_STARTED],
      [EVENTS.FILE_VERIFIED, { hash: A, size: file.size, name: file.name }],
    ]);
    expect(useRoomStore.getState().fileVerifyStatus).toBe('computing');
  });
  it('replacement revokes old URL and ignores delayed file A', async () => {
    let finish!: (hash: string) => void;
    identity.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(B);
    const { result } = renderHook(useFileVerify);
    let first!: Promise<void>;
    await act(async () => { first = result.current.verifyFile(fixture('a.mp4')); });
    const old = useRoomStore.getState().localFileUrl;
    await act(async () => result.current.verifyFile(fixture('b.mp4')));
    await act(async () => { finish(A); await first; });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(old);
    expect(useRoomStore.getState().fileHash).toBe(B);
    expect(transport.emit.mock.calls.filter(c => c[0] === EVENTS.FILE_VERIFIED)).toHaveLength(1);
  });
  it('leave revokes URL and prevents pending publish', async () => {
    let finish!: (hash: string) => void;
    identity.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { result } = renderHook(useFileVerify);
    let first!: Promise<void>;
    await act(async () => { first = result.current.verifyFile(fixture('folder-episode.mp4')); });
    const old = useRoomStore.getState().localFileUrl;
    act(() => useRoomStore.getState().clearRoomState());
    await act(async () => { finish(A); await first; });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(old);
    expect(transport.emit.mock.calls.some(c => c[0] === EVENTS.FILE_VERIFIED)).toBe(false);
  });
  it('legacy snapshot never makes a guest ready or publishes a placeholder', () => {
    useRoomStore.setState({ role: 'viewer' });
    renderHook(() => useSocket());
    act(() => handlers.get(EVENTS.ROOM_STATE)?.({ id: 'room',
      magnetURI: 'magnet:?xt=legacy', fileHash: '0'.repeat(64), fileSize: 0,
      playback: { isPlaying: true }, participants: [{ id: 'host', role: 'viewer', status: 'ready' }], controllerIds: [] }));
    expect(useRoomStore.getState().fileVerifyStatus).toBe('idle');
    expect(useRoomStore.getState().playback?.isPlaying).toBe(false);
    expect(transport.emit.mock.calls.some(c => c[0] === EVENTS.FILE_VERIFIED || c[0] === EVENTS.SET_MAGNET_LINK)).toBe(false);
  });
  it('re-submits the local identity on reconnect when server readiness was lost', async () => {
    identity.mockResolvedValue(A);
    const { result } = renderHook(useFileVerify);
    const file = fixture('reconnect.mp4');
    await act(async () => result.current.verifyFile(file));
    transport.emit.mockClear();
    renderHook(() => useSocket());
    act(() => handlers.get(EVENTS.ROOM_STATE)?.({ id: 'room', magnetURI: null,
      fileHash: A, fileSize: file.size, playback: { isPlaying: false },
      participants: [{ id: 'host', role: 'host', status: 'disconnected', fileHash: null }], controllerIds: [] }));
    expect(transport.emit).toHaveBeenCalledWith(EVENTS.FILE_VERIFIED, { hash: A, size: file.size, name: file.name });
    act(() => handlers.get(EVENTS.FILE_MATCH)?.({ hash: B, size: file.size }));
    expect(useRoomStore.getState().fileVerifyStatus).toBe('computing');
    act(() => handlers.get(EVENTS.FILE_MATCH)?.({ hash: A, size: file.size }));
    expect(useRoomStore.getState().fileVerifyStatus).toBe('verified');
  });

});
