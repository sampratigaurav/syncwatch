import { afterEach, describe, expect, it, vi } from 'vitest';
import { isRoomV2Enabled } from '../../../shared/roomV2Config';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('experimental room activation', () => {
  it.each([undefined, '', 'true'])('enables the shared client/server policy for %s', value => {
    expect(isRoomV2Enabled(value)).toBe(true);
  });

  it('respects an explicit deployment opt-out', () => {
    expect(isRoomV2Enabled('false')).toBe(false);
  });

  it.each([[undefined, true], ['false', false]] as const)('sets client routes for %s', async (value, expected) => {
    vi.stubEnv('VITE_SYNCWATCH_ROOM_V2_ENABLED', value);
    vi.resetModules();
    const { ROOM_V2_ENABLED } = await import('../lib/roomV2/credentials');
    expect(ROOM_V2_ENABLED).toBe(expected);
  });
});
