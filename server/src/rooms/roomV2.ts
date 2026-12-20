import { createHash, randomBytes, timingSafeEqual, scryptSync } from 'node:crypto';
import {
  ROOM_PROTOCOL_V2, ROOM_V2_LIMITS, ROOM_SYNC_TIMING as T, timelinePositionAt,
  type RoomSnapshotV2, type RoomParticipantV2, type RoomCommandV2,
  type RoomCommandResultV2, type RoomJoinV2, type RoomJoinResultV2,
  type RoomSnapshotRequestV2, type SourceReportV2, type RoomObservationV2,
  type LocalMediaIdentity, type RoomTimeline, type HoldReason,
} from '../../../shared/roomProtocol';

export const ROOM_TTL_SECONDS = 86400;
export const MAX_RECEIPTS_PER_PARTICIPANT = 1024;
const READY_TOLERANCE = T.driftToleranceSeconds;
export const opaqueId = () => randomBytes(24).toString('base64url');
export const newToken = () => randomBytes(32).toString('base64url');
type Rejection = Extract<RoomCommandResultV2, {status: 'rejected'}>['reason'];
type JoinRejection = Extract<RoomJoinResultV2, {status: 'rejected'}>['reason'];
interface PrivateMember {
  tokenVerifier: string;
  socketId: string | null;
  reportSequence: number;
  observationSequence: number;
  evidence: { identity: LocalMediaIdentity; durationSeconds: number } | null;
  receipts: Record<string, { fingerprint: string; result: RoomCommandResultV2 }>;
}
export interface RoomRecordV2 {
  snapshot: RoomSnapshotV2;
  expiresAtMs: number;
  pinVerifier: { salt: string; hash: string } | null;
  members: Record<string, PrivateMember>;
  /** Only the immediately preceding automatically resumed hold can accept a racing pause. */
  autoResumeFrom?: number;
}
export interface RoomBinding {
  roomId: string; roomEpoch: string; participantId: string; connectionGeneration: number; socketId: string;
}
export interface Mutation<T> {
  next?: RoomRecordV2; result: T; broadcast?: boolean;
}
const cloneRecord = (record: RoomRecordV2): RoomRecordV2 => JSON.parse(JSON.stringify(record));
const digestToken = (room: RoomSnapshotV2, participantId: string, token: string) =>
  createHash('sha256').update(JSON.stringify([room.roomId, room.roomEpoch, participantId, token])).digest('hex');
const equalHash = (a: string, b: string) => timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const pinHash = (pin: string, salt: string) => scryptSync(pin, salt, 32).toString('hex');
export const makePinVerifier = (pin?: string): RoomRecordV2['pinVerifier'] => {
  if (!pin) return null;
  const salt = opaqueId();
  return {salt, hash: pinHash(pin, salt)};
};
const member = (tokenVerifier: string, socketId: string | null): PrivateMember =>
  ({tokenVerifier, socketId, reportSequence: 0, observationSequence: 0, evidence: null, receipts: {}});
function participant(id: string, nickname: string, role: RoomParticipantV2['role'], revision: number, connected: boolean): RoomParticipantV2 {
  return {participantId: id, nickname, role, connectionGeneration: 1, connection: connected ? 'connected' : 'disconnected',
    admission: 'admitted', sourceMatch: {sourceRevision: revision, status: 'unselected'}, readyPosition: {status: 'not-ready'},
    playPermission: 'unknown', observedPlayback: null};
}
export function createRoomRecord(roomId: string, epoch: string, hostId: string, nickname: string, token: string, pinVerifier: RoomRecordV2['pinVerifier'], now: number): RoomRecordV2 {
  const snapshot: RoomSnapshotV2 = {protocolVersion: ROOM_PROTOCOL_V2, roomId, roomEpoch: epoch,
    snapshotRevision: 0, sourceRevision: 0, item: null, timeline: {sequence: 0, state: 'paused', hold: null, positionSeconds: 0, rate: 1, effectiveAtServerMs: now},
    hostParticipantId: hostId, controlPolicy: 'host_only', controllerIds: [], participants: [participant(hostId, nickname, 'host', 0, false)]};
  return {snapshot, expiresAtMs: now + ROOM_TTL_SECONDS * 1000, pinVerifier, members: {[hostId]: member(digestToken(snapshot, hostId, token), null)}};
}
const matched = (p: RoomParticipantV2) => p.sourceMatch.status === 'exact' || p.sourceMatch.status === 'confirmed';
function clearReadiness(p: RoomParticipantV2) { p.readyPosition = {status: 'not-ready'}; }
function resetLocal(p: RoomParticipantV2, revision: number) {
  p.sourceMatch = {sourceRevision: revision, status: 'unselected'};
  clearReadiness(p); p.playPermission = 'unknown'; p.observedPlayback = null;
}
function anchor(s: RoomSnapshotV2, now: number, positionSeconds: number, rate: number, state: Pick<RoomTimeline, 'state' | 'hold'>): void {
  s.timeline = {sequence: s.timeline.sequence + 1, positionSeconds, rate, effectiveAtServerMs: now, ...state} as RoomTimeline;
  s.participants.forEach(clearReadiness);
}
function readyAt(p: RoomParticipantV2, s: RoomSnapshotV2, now: number, position: number) {
  const observed = p.observedPlayback;
  return p.connection === 'connected' && matched(p) && p.playPermission === 'granted' &&
    p.readyPosition.status === 'ready' && p.readyPosition.sourceRevision === s.sourceRevision &&
    p.readyPosition.timelineSequence === s.timeline.sequence && Math.abs(p.readyPosition.positionSeconds - position) <= READY_TOLERANCE &&
    observed !== null && observed.timelineSequence === s.timeline.sequence && now - observed.receivedAtServerMs <= T.observationExpiryMs &&
    !observed.syncIssue && observed.state === 'paused' && Math.abs(observed.positionSeconds-position)<=READY_TOLERANCE;
}
function waitingAt(s: RoomSnapshotV2, now: number, position: number) {
  return s.participants.filter(p => !readyAt(p, s, now, position)).map(p => p.participantId);
}
function schedule(s: RoomSnapshotV2, now: number, position: number) {
  anchor(s, now + T.startLeadMs, position, s.timeline.rate, {state: 'playing', hold: null});
}
function hold(s: RoomSnapshotV2, now: number, position: number, reason: HoldReason, waitingFor: string[], rate = s.timeline.rate) {
  anchor(s, now, position, rate, {state:'holding',hold:{reason,waitingFor}});
}
function holdForConnection(s: RoomSnapshotV2, now: number, id: string) {
  if (s.timeline.state === 'playing' && s.item && timelinePositionAt(s.timeline, now, s.item.durationSeconds) < s.item.durationSeconds) hold(s, now, timelinePositionAt(s.timeline, now, s.item.durationSeconds), 'connection-lost', [id]);
  else if (s.timeline.state === 'holding' && !s.timeline.hold.waitingFor.includes(id)) {
    s.timeline.hold.waitingFor.push(id);
  }
}
function waitingReason(s: RoomSnapshotV2, ids: string[], fallback: HoldReason): HoldReason {
  const waiting = s.participants.filter(p => ids.includes(p.participantId));
  if (waiting.some(p => p.connection !== 'connected')) return 'connection-lost';
  if (waiting.some(p => p.observedPlayback?.syncIssue === 'clock-uncertain')) return 'clock-uncertain';
  if (waiting.some(p => p.playPermission === 'blocked')) return 'autoplay-blocked';
  if (waiting.some(p => !matched(p))) return 'source-not-ready';
  return fallback;
}
/** A hold represents an active play intent. Only the current hold can auto-resume.
 * Changing the waiting list is a snapshot mutation, not a new timeline sequence.
 */
function recover(s: RoomSnapshotV2, now: number): boolean {
  if (!s.item || s.timeline.state === 'paused') return false;
  const position = timelinePositionAt(s.timeline, now, s.item.durationSeconds);
  if (position >= s.item.durationSeconds) {
    anchor(s, now, s.item.durationSeconds, s.timeline.rate, {state:'paused',hold:null});
    return true;
  }
  if (s.timeline.state === 'holding') {
    const waiting = waitingAt(s, now, position);
    if (!waiting.length) { schedule(s, now, position); return true; }
    const reason = waitingReason(s, waiting, s.timeline.hold.reason);
    if (reason !== s.timeline.hold.reason || waiting.join(',') !== s.timeline.hold.waitingFor.join(',')) {
      s.timeline.hold = {reason,waitingFor:waiting};
      return true;
    }
    return false;
  }
  const afterGrace = now >= s.timeline.effectiveAtServerMs + T.startGraceMs;
  const blockers: {id:string;reason:HoldReason}[] = [];
  for (const p of s.participants) {
    const observation = p.observedPlayback;
    const current = observation?.timelineSequence === s.timeline.sequence;
    let reason: HoldReason | undefined;
    if (p.connection !== 'connected') reason = 'connection-lost';
    else if (!matched(p)) reason = 'source-not-ready';
    else if (p.playPermission === 'blocked') reason = 'autoplay-blocked';
    else if (current && observation?.syncIssue === 'clock-uncertain') reason = 'clock-uncertain';
    else if (current && observation?.syncIssue === 'drift') reason = 'drift';
    else if (current && (observation?.state === 'buffering' || observation?.state === 'error')) reason = 'buffering';
    else if (now >= s.timeline.effectiveAtServerMs + T.observationExpiryMs && (!current || !observation || now - observation.receivedAtServerMs > T.observationExpiryMs)) reason = 'connection-lost';
    else if (afterGrace && current && (observation?.state !== 'playing' || p.playPermission !== 'granted')) reason = 'buffering';
    if (reason) blockers.push({id:p.participantId,reason});
  }
  if (!blockers.length) return false;
  const priority: HoldReason[] = ['connection-lost','clock-uncertain','autoplay-blocked','source-not-ready','drift','buffering'];
  const reason = priority.find(r => blockers.some(b => b.reason === r)) ?? 'buffering';
  hold(s, now, position, reason, blockers.map(b=>b.id));
  return true;
}
function recoverRecord(record:RoomRecordV2,now:number):boolean {
  const before=record.snapshot.timeline;
  const sequence=before.sequence;
  const wasHolding=before.state==='holding';
  if (!recover(record.snapshot,now)) return false;
  const after=record.snapshot.timeline;
  if (after.sequence!==sequence) {
    if (wasHolding && after.state==='playing') record.autoResumeFrom=sequence;
    else delete record.autoResumeFrom;
  }
  return true;
}
export function applyRoomRecoveryTick(record: RoomRecordV2, now: number): Mutation<boolean> {
  const next = cloneRecord(record);
  if (!recoverRecord(next, now)) return {result:false};
  next.snapshot.snapshotRevision++;
  return {next,result:true,broadcast:true};
}
export function authorize(record: RoomRecordV2, binding: RoomBinding, scope: RoomSnapshotRequestV2): Rejection | null {
  const s = record.snapshot;
  if (scope.roomId !== s.roomId || scope.roomEpoch !== s.roomEpoch || binding.roomEpoch !== s.roomEpoch || binding.roomId !== s.roomId) return 'stale-room';
  const p = s.participants.find(p => p.participantId === binding.participantId);
  if (!p) return 'not-admitted';
  if (p.connection !== 'connected' || p.connectionGeneration !== binding.connectionGeneration || scope.connectionGeneration !== binding.connectionGeneration ||
      record.members[p.participantId]?.socketId !== binding.socketId) return 'stale-connection';
  return null;
}
export function joinRoom(record: RoomRecordV2, request: RoomJoinV2, socketId: string, participantId: string, token: string, now: number): Mutation<RoomJoinResultV2> {
  const reject = (reason: JoinRejection): Mutation<RoomJoinResultV2> => ({result: {protocolVersion: 2, requestId: request.requestId, status: 'rejected', reason}});
  if (now >= record.expiresAtMs || request.roomId !== record.snapshot.roomId) return reject('room-not-found');
  const next = cloneRecord(record), s = next.snapshot;
  let p: RoomParticipantV2;
  if (request.resumeToken) {
    const resumeToken = request.resumeToken;
    const found = s.participants.find(candidate => equalHash(next.members[candidate.participantId].tokenVerifier, digestToken(s, candidate.participantId, resumeToken)));
    if (!found) return reject('invalid-resume-token');
    p = found;
    p.connectionGeneration++;
    resetLocal(p, s.sourceRevision);
    const previous = next.members[p.participantId];
    next.members[p.participantId] = {...member(digestToken(s, p.participantId, token), socketId), receipts: previous.receipts};
  } else {
    if (next.pinVerifier && !request.pin) return reject('pin-required');
    if (next.pinVerifier && !equalHash(next.pinVerifier.hash, pinHash(request.pin!, next.pinVerifier.salt))) return reject('wrong-pin');
    if (s.participants.length >= ROOM_V2_LIMITS.participants) return reject('room-full');
    p = participant(participantId, request.nickname, 'viewer', s.sourceRevision, true);
    s.participants.push(p);
    next.members[participantId] = member(digestToken(s, participantId, token), socketId);
  }
  p.connection = 'connected';
  holdForConnection(s, now, p.participantId);
  if (s.timeline.state!=='playing') delete next.autoResumeFrom;
  recoverRecord(next, now);
  s.snapshotRevision++;
  return {next, broadcast: true, result: {protocolVersion: 2, requestId: request.requestId, status: 'admitted', participantId: p.participantId,
    connectionGeneration: p.connectionGeneration, resumeToken: token, snapshot: s}};
}
export function disconnectRoom(record: RoomRecordV2, binding: RoomBinding, now: number): Mutation<boolean> {
  if (authorize(record, binding, {protocolVersion: 2, ...binding})) return {result: false};
  const next = cloneRecord(record), s = next.snapshot;
  const p = s.participants.find(p => p.participantId === binding.participantId)!;
  p.connection = 'disconnected'; resetLocal(p, s.sourceRevision);
  next.members[p.participantId].socketId = null;
  next.members[p.participantId].evidence = null;
  holdForConnection(s, now, p.participantId);
  if (s.timeline.state!=='playing') delete next.autoResumeFrom;
  recoverRecord(next, now);
  s.snapshotRevision++;
  return {next, result: true, broadcast: true};
}
const sameIdentity = (a: LocalMediaIdentity, b: LocalMediaIdentity) => a.algorithm === b.algorithm && a.digest === b.digest && a.byteLength === b.byteLength;
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return '{' + Object.keys(obj).sort().map(k => JSON.stringify(k) + ':' + canonical(obj[k])).join(',') + '}';
  }
  return JSON.stringify(value);
};
const rejected = (reason: Rejection, snapshotRevision: number | null): RoomCommandResultV2 => ({status: 'rejected', reason, snapshotRevision});
function decide(next: RoomRecordV2, binding: RoomBinding, command: RoomCommandV2, now: number, itemId: string): Rejection | null {
  const s = next.snapshot, a = command.action;
  if (command.sourceRevision !== s.sourceRevision) return 'stale-source';
  const racingManualPause = a.type==='pause' && s.timeline.state==='playing' &&
    next.autoResumeFrom===command.expectedTimelineSequence && s.timeline.sequence===command.expectedTimelineSequence+1;
  if (command.expectedTimelineSequence !== s.timeline.sequence && !racingManualPause) return 'stale-timeline';
  const host = binding.participantId === s.hostParticipantId;
  if (!host && (a.type === 'set-control-policy' || a.type === 'transfer-host' || !(s.controlPolicy === 'everyone' || (s.controlPolicy === 'selected' && s.controllerIds.includes(binding.participantId))))) return 'forbidden';
  if (a.type === 'transfer-host') {
    const target=s.participants.find(p=>p.participantId===a.participantId && p.connection==='connected');
    if (!target || target.participantId===s.hostParticipantId) return 'invalid-command';
    for (const p of s.participants) p.role=p.participantId===target.participantId ? 'host' : 'viewer';
    s.hostParticipantId=target.participantId;
    s.controlPolicy='host_only'; s.controllerIds=[];
    return null;
  }
  if (a.type === 'set-control-policy') {
    if (!a.controllerIds.every(id => s.participants.some(p => p.participantId === id))) return 'invalid-command';
    s.controlPolicy = a.policy; s.controllerIds = [...a.controllerIds]; return null;
  }
  if (a.type === 'select-local-item' || a.type === 'clear-item') {
    if (a.type === 'clear-item' && !s.item) return 'unsupported-source';
    s.item = a.type === 'select-local-item' ? {kind: 'local-file', itemId, title: a.title, durationSeconds: a.durationSeconds, identity: a.identity} : null;
    s.sourceRevision++;
    for (const p of s.participants) { resetLocal(p, s.sourceRevision); next.members[p.participantId].evidence = null; }
    anchor(s, now, 0, 1, {state: 'paused', hold: null}); return null;
  }
  if (!s.item) return 'unsupported-source';
  const current = timelinePositionAt(s.timeline, now, s.item.durationSeconds);
  if (a.type === 'play') {
    if (current >= s.item.durationSeconds) return 'not-ready';
    if (s.timeline.state === 'playing') return 'invalid-command';
    const waiting = waitingAt(s, now, current);
    if (waiting.length) hold(s, now, current, waitingReason(s, waiting, 'buffering'), waiting);
    else schedule(s, now, current);
  } else if (a.type === 'pause') {
    anchor(s, now, current, s.timeline.rate, {state: 'paused', hold: null});
  } else {
    if (a.type === 'seek' && a.positionSeconds > s.item.durationSeconds) return 'invalid-command';
    const target = a.type === 'seek' ? a.positionSeconds : current;
    const rate = a.type === 'set-rate' ? a.rate : s.timeline.rate;
    if (s.timeline.state !== 'paused' && target < s.item.durationSeconds) {
      // All participants must prepare the new position; old readiness cannot be reused.
      hold(s, now, target, 'source-not-ready', s.participants.map(p=>p.participantId), rate);
    } else anchor(s, now, target, rate, {state:'paused',hold:null});
  }
  return null;
}
export function applyRoomCommand(record: RoomRecordV2, binding: RoomBinding, command: RoomCommandV2, now: number, itemId: string): Mutation<RoomCommandResultV2> {
  const s = record.snapshot;
  const denied = authorize(record, binding, command);
  if (denied) return {result: rejected(denied, null)};
  const receipts = record.members[binding.participantId].receipts;
  const key = 'id:' + command.commandId;
  const fingerprint = canonical([command.sourceRevision, command.expectedTimelineSequence, command.action]);
  const prior = receipts[key];
  if (prior) return {result: prior.fingerprint === fingerprint ? prior.result : rejected('command-id-conflict', s.snapshotRevision)};
  if (Object.keys(receipts).length >= MAX_RECEIPTS_PER_PARTICIPANT) return {result: rejected('command-limit', s.snapshotRevision)};
  const next = cloneRecord(record);
  const reason = decide(next, binding, command, now, itemId);
  if (!reason) {
    if (next.snapshot.timeline.sequence!==s.timeline.sequence) delete next.autoResumeFrom;
    next.snapshot.snapshotRevision++;
  }
  const result: RoomCommandResultV2 = reason ? rejected(reason, s.snapshotRevision) : {status: 'accepted', snapshotRevision: next.snapshot.snapshotRevision,
    sourceRevision: next.snapshot.sourceRevision, timelineSequence: next.snapshot.timeline.sequence};
  next.members[binding.participantId].receipts[key] = {fingerprint, result};
  return {next, result, broadcast: !reason};
}
export function applySourceReport(record: RoomRecordV2, binding: RoomBinding, report: SourceReportV2, now = Date.now()): Mutation<boolean> {
  const s = record.snapshot;
  if (authorize(record, binding, report) || report.sourceRevision !== s.sourceRevision || !s.item ||
    report.reportSequence <= record.members[binding.participantId].reportSequence) return {result: false};
  const next = cloneRecord(record), p = next.snapshot.participants.find(p => p.participantId === binding.participantId)!;
  const m = next.members[p.participantId];
  if (report.type === 'confirm-same-edit') {
    if (p.sourceMatch.status !== 'uncertain' || !m.evidence || !sameIdentity(m.evidence.identity, report.identity) ||
        m.evidence.durationSeconds !== report.durationSeconds || !sameIdentity(report.confirmedHostIdentity, s.item.identity)) return {result: false};
    p.sourceMatch.status = 'confirmed';
  } else {
    resetLocal(p, s.sourceRevision); m.evidence = null;
    if (report.type === 'local-identity') {
      const durationClose = Math.abs(report.durationSeconds - s.item.durationSeconds) <= Math.max(0.25, Math.min(2, s.item.durationSeconds * 0.002));
      p.sourceMatch.status = !durationClose ? 'mismatch' : sameIdentity(report.identity, s.item.identity) ? 'exact' : 'uncertain';
      m.evidence = {identity: report.identity, durationSeconds: report.durationSeconds};
    } else p.sourceMatch.status = report.type === 'cleared' ? 'unselected' : report.type;
  }
  m.reportSequence = report.reportSequence;
  recoverRecord(next, now);
  next.snapshot.snapshotRevision++;
  return {next, result: true, broadcast: true};
}
export function applyObservation(record: RoomRecordV2, binding: RoomBinding, observation: RoomObservationV2, now: number): Mutation<boolean> {
  const s = record.snapshot;
  if (authorize(record, binding, observation) || observation.sourceRevision !== s.sourceRevision || observation.timelineSequence !== s.timeline.sequence ||
    observation.observationSequence <= record.members[binding.participantId].observationSequence) return {result: false};
  const p = s.participants.find(p => p.participantId === binding.participantId)!;
  const ready = observation.readyPosition, duration = s.item?.durationSeconds ?? 0;
  if (observation.playback.positionSeconds > duration || (ready.status === 'ready' && (!s.item || !matched(p) || ready.positionSeconds > duration ||
    ready.sourceRevision !== s.sourceRevision || ready.timelineSequence !== s.timeline.sequence ||
    (s.timeline.state !== 'playing' && Math.abs(ready.positionSeconds - timelinePositionAt(s.timeline, now, duration)) > READY_TOLERANCE)))) return {result: false};
  const next = cloneRecord(record), updated = next.snapshot.participants.find(p => p.participantId === binding.participantId)!;
  updated.readyPosition = ready.status === 'ready' &&
    (observation.playback.syncIssue || observation.playback.state === 'buffering' || observation.playback.state === 'error' ||
      Math.abs(ready.positionSeconds - timelinePositionAt(s.timeline, now, duration)) > READY_TOLERANCE)
    ? {status:'not-ready'} : ready;
  updated.playPermission = observation.playPermission;
  updated.observedPlayback = {...observation.playback, sourceRevision: s.sourceRevision, timelineSequence: s.timeline.sequence, observationSequence: observation.observationSequence, receivedAtServerMs: now};
  next.members[p.participantId].observationSequence = observation.observationSequence;
  recoverRecord(next, now);
  next.snapshot.snapshotRevision++;
  return {next, result: true, broadcast: true};
}
