import { describe, expect, it } from 'vitest';
import { ROOM_PROTOCOL_V2, timelinePositionAt } from '../../../shared/roomProtocol';
import { ROOM_V2_EVENTS, LOCAL_PROTOCOL } from '../../../shared/socketEvents';
import { isRoomJoinV2, isRoomCommandV2 } from '../../../shared/roomProtocolValidation';

describe('cross-platform v2 wire contract', () => {
  it('can be consumed by the browser without Node globals or changing legacy negotiation', () => {
    expect(LOCAL_PROTOCOL).toBe(1);
    expect(ROOM_V2_EVENTS.COMMAND).toBe('room:v2:command');
    expect(isRoomJoinV2({ protocolVersion: ROOM_PROTOCOL_V2, requestId: 'join-1', roomId: 'movie-night', nickname: 'Guest' })).toBe(true);
    expect(isRoomCommandV2(JSON.parse(JSON.stringify({
      protocolVersion: 2, roomId: 'movie-night', roomEpoch: 'epoch-1', connectionGeneration: 1,
      sourceRevision: 1, expectedTimelineSequence: 2, commandId: 'pause-1', action: { type: 'pause' },
    })))).toBe(true);
    expect(timelinePositionAt({ state: 'playing', hold: null, sequence: 2, effectiveAtServerMs: 2000, positionSeconds: 10, rate: 1 }, 2250)).toBe(10.25);
  });
});
