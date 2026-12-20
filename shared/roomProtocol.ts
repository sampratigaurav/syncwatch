/** SW-08: additive room protocol. Version 1 remains the active production path. */
import type { ControlPolicy, ParticipantRole } from './types';

export const ROOM_PROTOCOL_V2 = 2 as const;
export const LOCAL_IDENTITY_ALGORITHM = 'syncwatch-local-v1' as const;
export const ROOM_V2_LIMITS = {
  idLength: 128, nicknameLength: 50, titleLength: 255, tokenLength: 256,
  pinLength: 8, participants: 5, minRate: 0.25, maxRate: 4,
} as const;

/** Stable, server-issued identity, scoped to a room instance; never socket.id. */
export type RoomParticipantId = string;
export const ROOM_SYNC_TIMING = {
  startLeadMs: 1500,
  observationIntervalMs: 1000,
  observationExpiryMs: 6000,
  startGraceMs: 1500,
  controlGraceMs: 3000,
  driftToleranceSeconds: 0.75,
} as const;
export type RoomScope = {
  protocolVersion: typeof ROOM_PROTOCOL_V2;
  roomId: string;
  roomEpoch: string;
};

/** Only metadata crosses the room channel. No file bytes, URLs or magnet strings. */
export interface LocalMediaIdentity {
  algorithm: typeof LOCAL_IDENTITY_ALGORITHM;
  digest: string;
  byteLength: number;
}

export interface LocalRoomItem {
  itemId: string;
  kind: 'local-file';
  title: string;
  durationSeconds: number;
  identity: LocalMediaIdentity;
}

// Future adapter variants are added deliberately when their admission/privacy
// contracts exist. A local file must not be interpreted as a URL or transfer.
export type RoomItem = LocalRoomItem;

export type HoldReason = 'source-not-ready' | 'buffering' | 'autoplay-blocked' | 'connection-lost' | 'source-changing' | 'drift' | 'clock-uncertain';
export interface RoomHold {
  reason: HoldReason;
  waitingFor: RoomParticipantId[];
}

interface TimelineAnchor {
  /** Increments for every authoritative timeline decision, never on a client event. */
  sequence: number;
  positionSeconds: number;
  rate: number;
  /** Epoch milliseconds on the authoritative server clock; may be in the future. */
  effectiveAtServerMs: number;
}
export type RoomTimeline = TimelineAnchor & (
  | { state: 'paused' | 'playing'; hold: null }
  | { state: 'holding'; hold: RoomHold }
);

export type SourceMatchStatus = 'unselected' | 'checking' | 'exact' | 'uncertain' | 'confirmed' | 'mismatch' | 'unsupported';
export interface SourceMatch {
  sourceRevision: number;
  status: SourceMatchStatus;
}
export type ReadyPosition =
  | { status: 'not-ready' }
  | { status: 'ready'; sourceRevision: number; timelineSequence: number; positionSeconds: number };
export type PlaybackPermission = 'unknown' | 'granted' | 'blocked';
export type ObservedPlaybackState = 'idle' | 'paused' | 'playing' | 'buffering' | 'ended' | 'error';
export interface PlaybackObservation {
  state: ObservedPlaybackState;
  positionSeconds: number;
  /** Client monotonic time (performance.now); never compared directly to epoch time. */
  observedAtClientMs: number;
  /** A local synchronization decision, separate from the actual media state. */
  syncIssue?: 'drift' | 'clock-uncertain';
}

/** Server receipt metadata for observations, scoped to the current connection and source. */
export interface RecordedPlaybackObservation extends PlaybackObservation {
  sourceRevision: number;
  timelineSequence: number;
  observationSequence: number;
  receivedAtServerMs: number;
}

export interface RoomParticipantV2 {
  participantId: RoomParticipantId;
  nickname: string;
  role: ParticipantRole;
  /** Changes on reattachment so late messages from previous sockets cannot win. */
  connectionGeneration: number;
  connection: 'connected' | 'reconnecting' | 'disconnected';
  admission: 'admitted';
  sourceMatch: SourceMatch;
  readyPosition: ReadyPosition;
  playPermission: PlaybackPermission;
  observedPlayback: RecordedPlaybackObservation | null;
}

/** JSON-safe public snapshot. No passwords, resume tokens or socket IDs. */
export interface RoomSnapshotV2 extends RoomScope {
  /** Every persisted mutation (including presence) advances this revision. */
  snapshotRevision: number;
  /** Advances on each item replacement or removal, even for the same file. */
  sourceRevision: number;
  item: RoomItem | null;
  timeline: RoomTimeline;
  hostParticipantId: RoomParticipantId | null;
  controlPolicy: ControlPolicy;
  controllerIds: RoomParticipantId[];
  participants: RoomParticipantV2[];
}

export interface RoomJoinV2 {
  protocolVersion: typeof ROOM_PROTOCOL_V2;
  requestId: string;
  roomId: string;
  nickname: string;
  pin?: string;
  resumeToken?: string;
}
export type RoomJoinResultV2 =
  | { protocolVersion: typeof ROOM_PROTOCOL_V2; requestId: string; status: 'admitted'; participantId: RoomParticipantId; connectionGeneration: number; resumeToken: string; snapshot: RoomSnapshotV2 }
  | { protocolVersion: typeof ROOM_PROTOCOL_V2; requestId: string; status: 'rejected'; reason: 'room-not-found' | 'wrong-pin' | 'pin-required' | 'room-full' | 'incompatible-protocol' | 'invalid-resume-token' | 'invalid-request' };

/** The server binds actor identity to the admitted socket; no actor claim is accepted. */
export interface RoomClientEnvelopeV2 extends RoomScope {
  connectionGeneration: number;
  sourceRevision: number;
}
export type RoomCommandActionV2 =
  | { type: 'select-local-item'; title: string; durationSeconds: number; identity: LocalMediaIdentity }
  | { type: 'clear-item' }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'seek'; positionSeconds: number }
  | { type: 'set-rate'; rate: number }
  | { type: 'set-control-policy'; policy: ControlPolicy; controllerIds: RoomParticipantId[] }
  | { type: 'transfer-host'; participantId: RoomParticipantId };

export interface RoomCommandV2 extends RoomClientEnvelopeV2 {
  commandId: string;
  expectedTimelineSequence: number;
  action: RoomCommandActionV2;
}
export type RoomCommandResultV2 =
  | { status: 'accepted'; snapshotRevision: number; sourceRevision: number; timelineSequence: number }
  | { status: 'rejected'; reason: 'invalid-command' | 'not-admitted' | 'forbidden' | 'stale-connection' | 'stale-room' | 'stale-source' | 'stale-timeline' | 'not-ready' | 'unsupported-source' | 'command-id-conflict' | 'command-limit'; snapshotRevision: number | null };
export type RoomCommandAckV2 = RoomScope & { commandId: string; result: RoomCommandResultV2 };

/** A file identity is evidence of matching, not readiness or successful decoding. */
export type SourceReportV2 = RoomClientEnvelopeV2 & { reportSequence: number } & (
  | { type: 'cleared' }
  | { type: 'checking' }
  | { type: 'unsupported' }
  | { type: 'local-identity'; identity: LocalMediaIdentity; durationSeconds: number }
  | { type: 'confirm-same-edit'; identity: LocalMediaIdentity; confirmedHostIdentity: LocalMediaIdentity; durationSeconds: number }
);

/** A new observation cannot modify the authoritative timeline. */
export interface RoomObservationV2 extends RoomClientEnvelopeV2 {
  observationSequence: number;
  timelineSequence: number;
  readyPosition: ReadyPosition;
  playPermission: PlaybackPermission;
  playback: PlaybackObservation;
}

export interface RoomSnapshotRequestV2 extends RoomScope {
  connectionGeneration: number;
  /** SW-11 recovery probes correlate a private response; older probes omit it. */
  requestId?: string;
}
export interface RoomSnapshotResponseV2 {
  protocolVersion: typeof ROOM_PROTOCOL_V2;
  requestId: string;
  snapshot: RoomSnapshotV2;
}
export interface RoomClockPingV2 extends RoomSnapshotRequestV2 {
  pingId: string;
  sentAtClientMs: number;
}
export interface RoomClockPongV2 extends RoomClockPingV2 {
  receivedAtServerMs: number;
  sentAtServerMs: number;
}

/** Project the current target from a server-clock estimate; client decides when to apply a scheduled anchor. */
export function timelinePositionAt(timeline: RoomTimeline, serverNowMs: number, durationSeconds?: number): number {
  if (!Number.isFinite(serverNowMs)) throw new RangeError('Invalid server clock estimate');
  if (durationSeconds !== undefined && (!Number.isFinite(durationSeconds) || durationSeconds < 0)) throw new RangeError('Invalid duration');
  const elapsed = timeline.state === 'playing' ? Math.max(0, serverNowMs - timeline.effectiveAtServerMs) / 1000 : 0;
  return Math.min(durationSeconds ?? Infinity, timeline.positionSeconds + elapsed * timeline.rate);
}

/** Accept only a newer snapshot of the same admitted room instance. A different epoch
 * requires a fresh authoritative join, never implicit adoption of a broadcast.
 */
export function isNewerRoomSnapshot(current: RoomSnapshotV2, incoming: RoomSnapshotV2): boolean {
  return incoming.protocolVersion === current.protocolVersion &&
    incoming.roomId === current.roomId && incoming.roomEpoch === current.roomEpoch &&
    incoming.snapshotRevision > current.snapshotRevision &&
    incoming.sourceRevision >= current.sourceRevision &&
    incoming.timeline.sequence >= current.timeline.sequence;
}
