import { EVENTS, LOCAL_PROTOCOL, ROOM_V2_EVENTS } from '../../../shared/socketEvents';
import { ROOM_PROTOCOL_V2, LOCAL_IDENTITY_ALGORITHM, isNewerRoomSnapshot, timelinePositionAt } from '../../../shared/roomProtocol';
import type { RoomSnapshotV2, RoomCommandV2, RoomObservationV2, SourceReportV2, RoomJoinResultV2, RoomCommandAckV2 } from '../../../shared/types';
import {
  isLocalMediaIdentity, isRoomJoinV2, isRoomJoinResultV2, isRoomCommandV2, isRoomCommandAckV2,
  isSourceReportV2, isRoomObservationV2, isRoomSnapshotV2, isRoomSnapshotRequestV2, isRoomClockPingV2, isRoomClockPongV2,
} from '../../../shared/roomProtocolValidation';

const scope = { protocolVersion: ROOM_PROTOCOL_V2, roomId: 'room-1', roomEpoch: 'epoch-A' };
const envelope = { ...scope, connectionGeneration: 2, sourceRevision: 3 };
const identity = { algorithm: LOCAL_IDENTITY_ALGORITHM, digest: 'a'.repeat(64), byteLength: 15000000 };
const snapshot = (): RoomSnapshotV2 => ({
  ...scope, snapshotRevision: 12, sourceRevision: 3,
  item: { kind: 'local-file', itemId: 'item-1', title: 'Owned fixture', durationSeconds: 600, identity },
  timeline: { sequence: 5, state: 'paused', positionSeconds: 40, rate: 1, effectiveAtServerMs: 1000, hold: null },
  hostParticipantId: 'person-host', controlPolicy: 'host_only', controllerIds: [],
  participants: [{
    participantId: 'person-host', nickname: 'Host', role: 'host', connectionGeneration: 2,
    connection: 'connected', admission: 'admitted',
    sourceMatch: { sourceRevision: 3, status: 'exact' }, readyPosition: { status: 'not-ready' },
    playPermission: 'unknown', observedPlayback: null,
  }, {
    participantId: 'person-guest', nickname: 'Guest', role: 'viewer', connectionGeneration: 1,
    connection: 'connected', admission: 'admitted',
    sourceMatch: { sourceRevision: 3, status: 'uncertain' }, readyPosition: { status: 'not-ready' },
    playPermission: 'blocked', observedPlayback: null,
  }],
});
const command: RoomCommandV2 = { ...envelope, commandId: 'cmd-1', expectedTimelineSequence: 5, action: { type: 'seek', positionSeconds: 65 } };
const observation: RoomObservationV2 = {
  ...envelope, observationSequence: 7, timelineSequence: 5, readyPosition: { status: 'ready', sourceRevision: 3, timelineSequence: 5, positionSeconds: 40 },
  playPermission: 'blocked', playback: { state: 'paused', positionSeconds: 40, observedAtClientMs: 150.3 },
};

describe('SW-08 isolated versioned protocol', () => {
  test('legacy protocol and event names remain unchanged and disjoint', () => {
    expect(LOCAL_PROTOCOL).toBe(1);
    expect(ROOM_PROTOCOL_V2).toBe(2);
    expect(EVENTS.PLAYBACK_EVENT).toBe('playback_event');
    expect(new Set(Object.values(ROOM_V2_EVENTS)).size).toBe(Object.keys(ROOM_V2_EVENTS).length);
    expect(Object.values(ROOM_V2_EVENTS).some(event => (Object.values(EVENTS) as string[]).includes(event))).toBe(false);
  });
  test('join and reconnect use a stable private participant identity, no socket ID', () => {
    const resumeToken = 'r'.repeat(64);
    expect(isRoomJoinV2({ protocolVersion: 2, requestId: 'join-1', roomId: 'room-1', nickname: 'Guest', pin: 'a123', resumeToken })).toBe(true);
    const accepted: RoomJoinResultV2 = { protocolVersion: 2, requestId: 'join-1', status: 'admitted', participantId: 'person-host', connectionGeneration: 2, resumeToken, snapshot: snapshot() };
    expect(isRoomJoinResultV2(JSON.parse(JSON.stringify(accepted)))).toBe(true);
    const next = snapshot(); next.participants[0].connectionGeneration = 3; next.snapshotRevision++;
    expect(isRoomJoinResultV2({ ...accepted, connectionGeneration: 3, snapshot: next })).toBe(true);
    expect(isRoomJoinResultV2({ ...accepted, snapshot: next })).toBe(false);
    expect(isRoomJoinV2({ protocolVersion: 1, requestId: 'join-1', roomId: 'room-1', nickname: 'Guest' })).toBe(false);
    expect(isRoomJoinV2({ protocolVersion: 2, requestId: 'join-1', roomId: 'room-1', nickname: 'Guest', participantId: 'person-host' })).toBe(false);
    expect(isRoomJoinResultV2({ protocolVersion: 2, requestId: 'join-1', status: 'rejected', reason: 'pin-required' })).toBe(true);
    expect(isRoomJoinResultV2({ protocolVersion: 2, requestId: 'join-1', status: 'rejected', reason: 'wrong-pin', snapshot: snapshot() })).toBe(false);
  });
  test('accepts metadata-only local identities, never placeholder or malformed files', () => {
    expect(isLocalMediaIdentity(identity)).toBe(true);
    for (const invalid of [
      { ...identity, digest: '0'.repeat(64) }, { ...identity, digest: 'not-a-hash' },
      { ...identity, algorithm: 'sha256' }, { ...identity, byteLength: 0 }, { ...identity, byteLength: Infinity },
      { ...identity, byteLength: 1.5 }, { ...identity, bytes: [1, 2, 3] }, { ...identity, url: 'blob:private' },
    ]) expect(isLocalMediaIdentity(invalid)).toBe(false);
  });
  test.each<RoomCommandV2['action']>([
    { type: 'play' }, { type: 'pause' }, { type: 'seek', positionSeconds: 71.25 },
    { type: 'set-rate', rate: 1.25 }, { type: 'clear-item' },
    { type: 'select-local-item', identity, title: 'Owned fixture', durationSeconds: 600 },
    { type: 'set-control-policy', policy: 'selected', controllerIds: ['person-guest'] },
  ])('valid command: %j', action => {
    expect(isRoomCommandV2({ ...command, action })).toBe(true);
  });
  test.each([
    { ...command, protocolVersion: 1 }, { ...command, roomEpoch: '' }, { ...command, connectionGeneration: 0 },
    { ...command, sourceRevision: -1 }, { ...command, expectedTimelineSequence: Number.MAX_SAFE_INTEGER + 1 },
    { ...command, commandId: 'a'.repeat(129) }, { ...command, participantId: 'person-host' },
    { ...command, action: { type: 'seek', positionSeconds: NaN } }, { ...command, action: { type: 'seek', positionSeconds: -1 } },
    { ...command, action: { type: 'set-rate', rate: 0 } }, { ...command, action: { type: 'set-rate', rate: 5 } },
    { ...command, action: { type: 'play', executeAtServerMs: 1000 } },
    { ...command, action: { type: 'set-control-policy', policy: 'selected', controllerIds: ['same', 'same'] } },
    { ...command, action: { type: 'set-control-policy', policy: 'everyone', controllerIds: ['person-host'] } },
    { ...command, action: { type: 'select-local-item', title: 'x', durationSeconds: Infinity, identity } },
    { ...command, action: { type: 'select-local-item', title: 'x', durationSeconds: 60, identity, url: 'https://example.com/video' } },
    { ...command, action: { type: 'set-magnet', magnetURI: 'magnet:?xt=legacy' } },
    null, [], 'seek',
  ])('rejects malformed/spoofed commands: %#', invalid => expect(isRoomCommandV2(invalid)).toBe(false));
  test('source report supports explicit same-edit confirmation, not automatic readiness', () => {
    const report: SourceReportV2 = { ...envelope, reportSequence: 1, type: 'local-identity', identity, durationSeconds: 600 };
    expect(isSourceReportV2(report)).toBe(true);
    expect(isSourceReportV2({ ...report, type: 'confirm-same-edit', confirmedHostIdentity: identity })).toBe(true);
    expect(isSourceReportV2({ ...report, type: 'confirm-same-edit' })).toBe(false);
    expect(isSourceReportV2({ ...report, ready: true })).toBe(false);
    expect(isSourceReportV2({ ...report, reportSequence: 0 })).toBe(false);
    expect(isSourceReportV2({ ...envelope, reportSequence: 2, type: 'cleared' })).toBe(true);
  });
  test('observations separate readiness, autoplay permission and actual playback', () => {
    expect(isRoomObservationV2(observation)).toBe(true);
    expect(isRoomObservationV2({ ...observation, readyPosition: { ...observation.readyPosition, sourceRevision: 2 } })).toBe(false);
    expect(isRoomObservationV2({ ...observation, timelineSequence: 6 })).toBe(false);
    expect(isRoomObservationV2({ ...observation, playback: { ...observation.playback, positionSeconds: Infinity } })).toBe(false);
    expect(isRoomObservationV2({ ...observation, observationSequence: 0 })).toBe(false);
  });
  test('snapshot is JSON-safe, source and admission independent, no credentials', () => {
    const current = snapshot();
    expect(isRoomSnapshotV2(JSON.parse(JSON.stringify(current)))).toBe(true);
    expect(isRoomSnapshotV2({ ...current, password: '1234' })).toBe(false);
    expect(isRoomSnapshotV2({ ...current, resumeToken: 'r'.repeat(64) })).toBe(false);
    expect(isRoomSnapshotV2({ ...current, participants: [...current.participants, current.participants[1]] })).toBe(false);
    expect(isRoomSnapshotV2({ ...current, hostParticipantId: 'missing' })).toBe(false);
    expect(isRoomSnapshotV2({ ...current, controllerIds: ['missing'], controlPolicy: 'selected' })).toBe(false);
    expect(isRoomSnapshotV2({ ...current, snapshotRevision: 2 })).toBe(false);
    expect(isRoomSnapshotV2({ ...current, item: null })).toBe(false);
    expect(isRoomSnapshotV2({ ...current, timeline: { ...current.timeline, state: 'holding', hold: { reason: 'buffering', waitingFor: ['missing'] } } })).toBe(false);
    expect(isRoomSnapshotV2({ ...current, timeline: { ...current.timeline, state: 'holding', hold: { reason: 'buffering', waitingFor: ['person-guest'] } } })).toBe(true);
    current.participants[1].readyPosition = observation.readyPosition;
    expect(isRoomSnapshotV2(current)).toBe(false); // uncertain != ready
    current.participants[1].sourceMatch.status = 'confirmed';
    expect(isRoomSnapshotV2(current)).toBe(true); // ready does not imply autoplay permission
  });
  test('snapshot revision ordering rejects duplicate, late source/timeline and different epoch', () => {
    const current = snapshot();
    expect(isNewerRoomSnapshot(current, { ...current, snapshotRevision: 13 })).toBe(true);
    expect(isNewerRoomSnapshot(current, current)).toBe(false);
    expect(isNewerRoomSnapshot(current, { ...current, snapshotRevision: 13, sourceRevision: 2 })).toBe(false);
    expect(isNewerRoomSnapshot(current, { ...current, snapshotRevision: 13, timeline: { ...current.timeline, sequence: 4 } })).toBe(false);
    expect(isNewerRoomSnapshot(current, { ...current, roomEpoch: 'epoch-B', snapshotRevision: 100 })).toBe(false);
  });
  test('acknowledgments correlate by command ID and committed revisions', () => {
    const ack: RoomCommandAckV2 = { ...scope, commandId: 'cmd-1', result: { status: 'accepted', snapshotRevision: 13, sourceRevision: 3, timelineSequence: 6 } };
    expect(isRoomCommandAckV2(ack)).toBe(true);
    expect(isRoomCommandAckV2({ ...ack, result: { status: 'rejected', reason: 'stale-source', snapshotRevision: 13 } })).toBe(true);
    expect(isRoomCommandAckV2({ ...ack, result: { status: 'accepted', snapshotRevision: 1, sourceRevision: 3, timelineSequence: 6 } })).toBe(false);
  });
  test('clock probes preserve distinct client monotonic and server epoch times', () => {
    const request = { ...scope, connectionGeneration: 2 };
    const ping = { ...request, pingId: 'ping-1', sentAtClientMs: 23.54 };
    expect(isRoomSnapshotRequestV2(request)).toBe(true);
    expect(isRoomClockPingV2(ping)).toBe(true);
    expect(isRoomClockPongV2({ ...ping, receivedAtServerMs: 1000000, sentAtServerMs: 1000002 })).toBe(true);
    expect(isRoomClockPongV2({ ...ping, receivedAtServerMs: 1000002, sentAtServerMs: 1000000 })).toBe(false);
  });
  test('timeline projection holds before scheduled start, clamps at end and never advances paused/holding', () => {
    const paused = snapshot().timeline;
    const playing = { ...paused, state: 'playing' as const, hold: null, rate: 1.25 };
    expect(timelinePositionAt(playing, 500)).toBe(40);
    expect(timelinePositionAt(playing, 3000)).toBe(42.5);
    expect(timelinePositionAt(playing, 3000, 41)).toBe(41);
    expect(timelinePositionAt(paused, 3000)).toBe(40);
    expect(timelinePositionAt({ ...paused, state: 'holding', hold: { reason: 'buffering', waitingFor: ['person-guest'] } }, 3000)).toBe(40);
    expect(() => timelinePositionAt(playing, NaN)).toThrow(RangeError);
  });
});
