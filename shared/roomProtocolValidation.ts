/** Strict runtime guards at the wire boundary. Prevent extra fields (including media bytes, secrets and spoofed actors). */
import { LOCAL_IDENTITY_ALGORITHM, ROOM_PROTOCOL_V2, ROOM_V2_LIMITS as L } from './roomProtocol';
import type {
  LocalMediaIdentity, RoomClockPingV2, RoomCommandV2, RoomJoinV2,
  RoomObservationV2, RoomSnapshotRequestV2, RoomSnapshotResponseV2, SourceReportV2, RoomSnapshotV2,
  RoomCommandAckV2, RoomJoinResultV2, RoomClockPongV2,
} from './roomProtocol';

type RecordValue = Record<string, unknown>;
const object = (v: unknown): v is RecordValue => v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const keys = (v: RecordValue, required: readonly string[], optional: readonly string[] = []): boolean =>
  required.every(k => Object.prototype.hasOwnProperty.call(v, k)) && Object.keys(v).every(k => required.includes(k) || optional.includes(k));
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= L.idLength && /^[a-zA-Z0-9_-]+$/.test(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const integer = (v: unknown, min = 0): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
const nonnegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const positive = (v: unknown): v is number => nonnegative(v) && v > 0;
const rate = (v: unknown): v is number => nonnegative(v) && v >= L.minRate && v <= L.maxRate;
const oneOf = (v: unknown, values: readonly string[]): boolean => typeof v === 'string' && values.includes(v);
const uniqueIds = (v: unknown): v is string[] => Array.isArray(v) && v.length <= L.participants && v.every(id) && new Set(v).size === v.length;
const token = (v: unknown): v is string => typeof v === 'string' && v.length >= 32 && v.length <= L.tokenLength && /^[a-zA-Z0-9_-]+$/.test(v);
const scopeKeys = ['protocolVersion', 'roomId', 'roomEpoch'] as const;
const sessionKeys = [...scopeKeys, 'connectionGeneration'] as const;
const sourceKeys = [...sessionKeys, 'sourceRevision'] as const;
const policy = (v: unknown) => oneOf(v, ['host_only', 'everyone', 'selected']);
function scope(v: RecordValue) { return v.protocolVersion === ROOM_PROTOCOL_V2 && id(v.roomId) && id(v.roomEpoch); }
function session(v: RecordValue) { return scope(v) && integer(v.connectionGeneration, 1); }
function source(v: RecordValue) { return session(v) && integer(v.sourceRevision); }

export function isLocalMediaIdentity(v: unknown): v is LocalMediaIdentity {
  return object(v) && keys(v, ['algorithm', 'digest', 'byteLength']) && v.algorithm === LOCAL_IDENTITY_ALGORITHM &&
    typeof v.digest === 'string' && /^[a-f0-9]{64}$/.test(v.digest) && !/^0+$/.test(v.digest) && integer(v.byteLength, 1);
}
export function isRoomJoinV2(v: unknown): v is RoomJoinV2 {
  return object(v) && keys(v, ['protocolVersion', 'requestId', 'roomId', 'nickname'], ['pin', 'resumeToken']) &&
    v.protocolVersion === ROOM_PROTOCOL_V2 && id(v.requestId) && id(v.roomId) && text(v.nickname, L.nicknameLength) &&
    (v.pin === undefined || (typeof v.pin === 'string' && v.pin.length >= 4 && v.pin.length <= L.pinLength && /^[a-zA-Z0-9]+$/.test(v.pin))) &&
    (v.resumeToken === undefined || token(v.resumeToken));
}
function commandAction(v: unknown): boolean {
  if (!object(v)) return false;
  switch (v.type) {
    case 'select-local-item': return keys(v, ['type', 'title', 'durationSeconds', 'identity']) && text(v.title, L.titleLength) && positive(v.durationSeconds) && isLocalMediaIdentity(v.identity);
    case 'clear-item': case 'play': case 'pause': return keys(v, ['type']);
    case 'seek': return keys(v, ['type', 'positionSeconds']) && nonnegative(v.positionSeconds);
    case 'set-rate': return keys(v, ['type', 'rate']) && rate(v.rate);
    case 'transfer-host': return keys(v, ['type','participantId']) && id(v.participantId);
    case 'set-control-policy': return keys(v, ['type', 'policy', 'controllerIds']) && policy(v.policy) && uniqueIds(v.controllerIds) && (v.policy === 'selected' || v.controllerIds.length === 0);
    default: return false;
  }
}
export function isRoomCommandV2(v: unknown): v is RoomCommandV2 {
  return object(v) && keys(v, [...sourceKeys, 'commandId', 'expectedTimelineSequence', 'action']) && source(v) &&
    id(v.commandId) && integer(v.expectedTimelineSequence) && commandAction(v.action);
}
export function isSourceReportV2(v: unknown): v is SourceReportV2 {
  if (!object(v) || !source(v) || !integer(v.reportSequence, 1)) return false;
  const common = [...sourceKeys, 'reportSequence', 'type'];
  switch (v.type) {
    case 'cleared': case 'checking': case 'unsupported': return keys(v, common);
    case 'local-identity': return keys(v, [...common, 'identity', 'durationSeconds']) && isLocalMediaIdentity(v.identity) && positive(v.durationSeconds);
    case 'confirm-same-edit': return keys(v, [...common, 'identity', 'durationSeconds', 'confirmedHostIdentity']) && isLocalMediaIdentity(v.identity) && isLocalMediaIdentity(v.confirmedHostIdentity) && positive(v.durationSeconds);
    default: return false;
  }
}
function readiness(v: unknown, revision: unknown, sequence: unknown): boolean {
  if (!object(v)) return false;
  if (v.status === 'not-ready') return keys(v, ['status']);
  return v.status === 'ready' && keys(v, ['status', 'sourceRevision', 'timelineSequence', 'positionSeconds']) &&
    integer(v.sourceRevision) && v.sourceRevision === revision && integer(v.timelineSequence) && v.timelineSequence === sequence && nonnegative(v.positionSeconds);
}
const permission = (v: unknown) => oneOf(v, ['unknown', 'granted', 'blocked']);
const observationKeys = ['state', 'positionSeconds', 'observedAtClientMs'] as const;
function observedFields(v: RecordValue) {
  return oneOf(v.state, ['idle', 'paused', 'playing', 'buffering', 'ended', 'error']) && nonnegative(v.positionSeconds) && nonnegative(v.observedAtClientMs) && (v.syncIssue === undefined || oneOf(v.syncIssue, ['drift', 'clock-uncertain']));
}
function observed(v: unknown) {
  return object(v) && keys(v, observationKeys, ['syncIssue']) && observedFields(v);
}
function recordedObservation(v: unknown, revision: number, sequence: number) {
  return object(v) && keys(v, [...observationKeys, 'sourceRevision', 'timelineSequence', 'observationSequence', 'receivedAtServerMs'], ['syncIssue']) &&
    observedFields(v) && v.sourceRevision === revision && integer(v.timelineSequence) && v.timelineSequence <= sequence &&
    integer(v.observationSequence, 1) && integer(v.receivedAtServerMs);
}
export function isRoomObservationV2(v: unknown): v is RoomObservationV2 {
  return object(v) && keys(v, [...sourceKeys, 'observationSequence', 'timelineSequence', 'readyPosition', 'playPermission', 'playback']) && source(v) &&
    integer(v.observationSequence, 1) && integer(v.timelineSequence) && readiness(v.readyPosition, v.sourceRevision, v.timelineSequence) && permission(v.playPermission) && observed(v.playback);
}
export function isRoomSnapshotRequestV2(v: unknown): v is RoomSnapshotRequestV2 {
  return object(v) && keys(v, sessionKeys, ['requestId']) && session(v) && (v.requestId === undefined || id(v.requestId));
}
export function isRoomClockPingV2(v: unknown): v is RoomClockPingV2 {
  return object(v) && keys(v, [...sessionKeys, 'pingId', 'sentAtClientMs']) && session(v) && id(v.pingId) && nonnegative(v.sentAtClientMs);
}
export function isRoomClockPongV2(v: unknown): v is RoomClockPongV2 {
  return object(v) && keys(v, [...sessionKeys, 'pingId', 'sentAtClientMs', 'receivedAtServerMs', 'sentAtServerMs']) && session(v) && id(v.pingId) && nonnegative(v.sentAtClientMs) && integer(v.receivedAtServerMs) && integer(v.sentAtServerMs) && v.sentAtServerMs >= v.receivedAtServerMs;
}
function item(v: unknown): boolean {
  return object(v) && keys(v, ['itemId', 'kind', 'title', 'durationSeconds', 'identity']) && id(v.itemId) && v.kind === 'local-file' && text(v.title, L.titleLength) && positive(v.durationSeconds) && isLocalMediaIdentity(v.identity);
}
function timeline(v: unknown): boolean {
  if (!object(v) || !keys(v, ['sequence', 'positionSeconds', 'rate', 'effectiveAtServerMs', 'state', 'hold']) || !integer(v.sequence) || !nonnegative(v.positionSeconds) || !rate(v.rate) || !integer(v.effectiveAtServerMs)) return false;
  if (v.state === 'playing' || v.state === 'paused') return v.hold === null;
  return v.state === 'holding' && object(v.hold) && keys(v.hold, ['reason', 'waitingFor']) && oneOf(v.hold.reason, ['source-not-ready', 'buffering', 'autoplay-blocked', 'connection-lost', 'source-changing', 'drift', 'clock-uncertain']) && uniqueIds(v.hold.waitingFor);
}
function participant(v: unknown, revision: number, sequence: number): boolean {
  if (!object(v) || !keys(v, ['participantId', 'nickname', 'role', 'connectionGeneration', 'connection', 'admission', 'sourceMatch', 'readyPosition', 'playPermission', 'observedPlayback'])) return false;
  if (!id(v.participantId) || !text(v.nickname, L.nicknameLength) || !oneOf(v.role, ['host', 'viewer']) || !integer(v.connectionGeneration, 1) || !oneOf(v.connection, ['connected', 'reconnecting', 'disconnected']) || v.admission !== 'admitted') return false;
  if (!object(v.sourceMatch) || !keys(v.sourceMatch, ['sourceRevision', 'status']) || v.sourceMatch.sourceRevision !== revision || !oneOf(v.sourceMatch.status, ['unselected', 'checking', 'exact', 'uncertain', 'confirmed', 'mismatch', 'unsupported'])) return false;
  if (!readiness(v.readyPosition, revision, sequence) || !permission(v.playPermission) || !(v.observedPlayback === null || recordedObservation(v.observedPlayback, revision, sequence))) return false;
  // Source matching never implies ready. Conversely, only a matched source can be ready.
  return !object(v.readyPosition) || v.readyPosition.status !== 'ready' || (oneOf(v.sourceMatch.status, ['exact', 'confirmed']) && v.connection === 'connected');
}
export function isRoomSnapshotV2(v: unknown): v is RoomSnapshotV2 {
  if (!object(v) || !keys(v, [...scopeKeys, 'snapshotRevision', 'sourceRevision', 'item', 'timeline', 'hostParticipantId', 'controlPolicy', 'controllerIds', 'participants']) || !scope(v) || !integer(v.snapshotRevision) || !integer(v.sourceRevision) || !timeline(v.timeline) || !object(v.timeline) || !integer(v.timeline.sequence) || !policy(v.controlPolicy) || !uniqueIds(v.controllerIds) || !Array.isArray(v.participants) || v.participants.length > L.participants) return false;
  if (v.snapshotRevision < v.sourceRevision || v.snapshotRevision < v.timeline.sequence) return false;
  if (v.item !== null && (!item(v.item) || v.sourceRevision === 0)) return false;
  if (v.item === null && (v.timeline.state !== 'paused' || v.timeline.positionSeconds !== 0)) return false;
  if (object(v.item) && nonnegative(v.timeline.positionSeconds) && positive(v.item.durationSeconds) && v.timeline.positionSeconds > v.item.durationSeconds) return false;
  const revision = v.sourceRevision, sequence = v.timeline.sequence;
  if (!v.participants.every(p => participant(p, revision, sequence))) return false;
  // At this point the elements have been structurally checked.
  const participants = v.participants as RoomSnapshotV2['participants'];
  const ids = new Set(participants.map(p => p.participantId));
  const hosts = participants.filter(p => p.role === 'host');
  if (ids.size !== participants.length || hosts.length > 1 || v.hostParticipantId !== (hosts[0]?.participantId ?? null)) return false;
  if ((v.controlPolicy !== 'selected' && v.controllerIds.length > 0) || !v.controllerIds.every(p => ids.has(p))) return false;
  if (object(v.timeline.hold) && uniqueIds(v.timeline.hold.waitingFor) && !v.timeline.hold.waitingFor.every(p => ids.has(p))) return false;
  if (v.item === null && participants.some(p => p.readyPosition.status === 'ready' || ['exact', 'confirmed'].includes(p.sourceMatch.status))) return false;
  return true;
}
export function isRoomCommandAckV2(v: unknown): v is RoomCommandAckV2 {
  if (!object(v) || !keys(v, [...scopeKeys, 'commandId', 'result']) || !scope(v) || !id(v.commandId) || !object(v.result)) return false;
  const r = v.result;
  if (r.status === 'accepted') return keys(r, ['status', 'snapshotRevision', 'sourceRevision', 'timelineSequence']) && integer(r.snapshotRevision) && integer(r.sourceRevision) && integer(r.timelineSequence) && r.snapshotRevision >= r.sourceRevision && r.snapshotRevision >= r.timelineSequence;
  return r.status === 'rejected' && keys(r, ['status', 'reason', 'snapshotRevision']) && oneOf(r.reason, ['invalid-command', 'not-admitted', 'forbidden', 'stale-connection', 'stale-room', 'stale-source', 'stale-timeline', 'not-ready', 'unsupported-source', 'command-id-conflict', 'command-limit']) && (r.snapshotRevision === null || integer(r.snapshotRevision));
}
export function isRoomJoinResultV2(v: unknown): v is RoomJoinResultV2 {
  if (!object(v) || v.protocolVersion !== ROOM_PROTOCOL_V2 || !id(v.requestId)) return false;
  if (v.status === 'rejected') return keys(v, ['protocolVersion', 'requestId', 'status', 'reason']) && oneOf(v.reason, ['room-not-found', 'wrong-pin', 'pin-required', 'room-full', 'incompatible-protocol', 'invalid-resume-token', 'invalid-request']);
  return v.status === 'admitted' && keys(v, ['protocolVersion', 'requestId', 'status', 'participantId', 'connectionGeneration', 'resumeToken', 'snapshot']) && id(v.participantId) && integer(v.connectionGeneration, 1) && token(v.resumeToken) && isRoomSnapshotV2(v.snapshot) && v.snapshot.participants.some(p => p.participantId === v.participantId && p.connectionGeneration === v.connectionGeneration && p.connection === 'connected');
}

export function isRoomSnapshotResponseV2(v: unknown): v is RoomSnapshotResponseV2 {
  return object(v) && keys(v, ['protocolVersion','requestId','snapshot']) && v.protocolVersion === ROOM_PROTOCOL_V2 && id(v.requestId) && isRoomSnapshotV2(v.snapshot);
}
