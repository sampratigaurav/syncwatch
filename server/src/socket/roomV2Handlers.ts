import { Router } from 'express';
import type { Server } from 'socket.io';
import { ROOM_V2_EVENTS as E } from '../../../shared/socketEvents';
import {
  isRoomJoinV2, isRoomCommandV2, isSourceReportV2, isRoomObservationV2,
  isRoomSnapshotRequestV2, isRoomClockPingV2,
} from '../../../shared/roomProtocolValidation';
import type { RoomJoinResultV2, RoomCommandResultV2 } from '../../../shared/roomProtocol';
import {
  createRoomRecord, makePinVerifier, opaqueId, newToken, joinRoom, authorize, disconnectRoom,
  applyRoomCommand, applySourceReport, applyObservation, applyRoomRecoveryTick, type RoomBinding, type RoomRecordV2,
} from '../rooms/roomV2';
import type { RoomV2Store } from '../rooms/roomV2Store';

export function createRoomV2Router(store: RoomV2Store) {
  const router = Router();
  router.post('/', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['nickname', 'pin'].includes(k)) ||
      !isRoomJoinV2({protocolVersion: 2, requestId: 'create', roomId: 'create', nickname: body.nickname, pin: body.pin})) {
      res.status(400).json({error: 'invalid-request'}); return;
    }
    try {
      if (!await store.limit('create:' + req.ip, 10, 60)) { res.status(429).json({error: 'rate-limited'}); return; }
      const roomId = 'v2-' + opaqueId(), hostId = opaqueId(), token = newToken();
      const record = createRoomRecord(roomId, opaqueId(), hostId, body.nickname, token, makePinVerifier(body.pin), Date.now());
      if (!await store.create(record)) { res.status(503).json({error: 'unavailable'}); return; }
      res.status(201).json({protocolVersion: 2, roomId, participantId: hostId, resumeToken: token});
    } catch { res.status(503).json({error: 'unavailable'}); }
  });
  return router;
}

export function setupRoomV2Handlers(io: Server, store: RoomV2Store, allowedOrigins: ReadonlySet<string>) {
  const namespace = io.of('/room-v2');
  namespace.use((socket, next) => {
    const origin = socket.handshake.headers.origin;
    if ((!origin && process.env.NODE_ENV === 'production') || (origin && !allowedOrigins.has(origin))) return next(new Error('Origin not allowed'));
    next();
  });
  const broadcast = (record: RoomRecordV2) => {
    const sockets = Object.values(record.members).flatMap(m => m.socketId ? [m.socketId] : []);
    if (sockets.length) namespace.to(sockets).emit(E.SNAPSHOT, record.snapshot);
  };
  namespace.on('connection', socket => {
    let binding: RoomBinding | undefined;
    let joining = false;
    let windowStart = Date.now(), count = 0;
    const rateAllowed = () => {
      const now = Date.now();
      if (now - windowStart >= 1000) { windowStart = now; count = 0; }
      if (++count > 40) { socket.disconnect(); return false; }
      return true;
    };
    // Serialize one socket's operations (including disconnect); inter-node concurrency
    // is still handled by the Redis CAS. Bound queued work by disconnecting floods.
    let chain = Promise.resolve(), pending = 0;
    const enqueue = (fn: () => Promise<void>, force = false) => {
      if (!force && (!rateAllowed() || pending >= 40)) { socket.disconnect(); return; }
      pending++;
      chain = chain.then(fn).catch(() => { socket.disconnect(); }).finally(() => { pending--; });
    };
    // A watchdog is scoped to an admitted socket. Multiple server nodes may
    // tick the same room; only the winning Redis CAS advances its timeline.
    const watchdog = setInterval(() => {
      if (!binding || pending || !socket.connected) return;
      enqueue(async () => {
        const actor = binding;
        if (!actor) return;
        const outcome = await store.mutate(actor.roomId, r =>
          authorize(r, actor, {protocolVersion:2,...actor}) ? {result:false} : applyRoomRecoveryTick(r, Date.now()));
        if (outcome?.broadcast && outcome.next) broadcast(outcome.next);
      }, true);
    }, 1500);
    watchdog.unref();
    socket.on(E.JOIN, (payload: unknown) => {
      if (joining || binding) return;
      if (!isRoomJoinV2(payload)) {
        // Wrong protocol is rejected without exposing room state.
        if (payload && typeof payload === 'object' && 'requestId' in payload && typeof payload.requestId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(payload.requestId)) {
          socket.emit(E.JOIN_RESULT, {protocolVersion: 2, requestId: payload.requestId, status: 'rejected',
            reason: 'protocolVersion' in payload && payload.protocolVersion !== 2 ? 'incompatible-protocol' : 'invalid-request'});
        }
        rateAllowed(); return;
      }
      joining = true;
      enqueue(async () => {
        const reject = (reason: Extract<RoomJoinResultV2, {status: 'rejected'}>['reason']) => socket.emit(E.JOIN_RESULT, {protocolVersion: 2, requestId: payload.requestId, status: 'rejected', reason});
        try {
          const ip = (socket.request as import('express').Request).ip || socket.handshake.address;
          if (!await store.limit('join:' + ip, 20, 60)) { reject('invalid-request'); return; }
          const participantId = opaqueId(), token = newToken();
          const outcome = await store.mutate(payload.roomId, r => joinRoom(r, payload, socket.id, participantId, token, Date.now()));
          if (!outcome) { reject('room-not-found'); return; }
          const result = outcome.result;
          if (result.status === 'admitted') {
            binding = {roomId: payload.roomId, roomEpoch: result.snapshot.roomEpoch, participantId: result.participantId, connectionGeneration: result.connectionGeneration, socketId: socket.id};
          }
          socket.emit(E.JOIN_RESULT, result);
          if (outcome.broadcast && outcome.next) broadcast(outcome.next);
        } finally { joining = false; }
      });
    });
    socket.on(E.COMMAND, (payload: unknown) => enqueue(async () => {
      if (!isRoomCommandV2(payload)) return;
      let result: RoomCommandResultV2 = {status: 'rejected', reason: 'not-admitted', snapshotRevision: null};
      if (binding) {
        const actor = binding;
        const itemId = opaqueId();
        const outcome = await store.mutate(actor.roomId, r => applyRoomCommand(r, actor, payload, Date.now(), itemId));
        result = outcome?.result ?? {status: 'rejected', reason: 'stale-room', snapshotRevision: null};
        socket.emit(E.COMMAND_ACK, {protocolVersion: 2, roomId: payload.roomId, roomEpoch: payload.roomEpoch, commandId: payload.commandId, result});
        if (outcome?.broadcast && outcome.next) broadcast(outcome.next);
      } else socket.emit(E.COMMAND_ACK, {protocolVersion: 2, roomId: payload.roomId, roomEpoch: payload.roomEpoch, commandId: payload.commandId, result});
    }));
    socket.on(E.SOURCE_REPORT, (payload: unknown) => enqueue(async () => {
      if (!binding || !isSourceReportV2(payload)) return;
      const actor = binding;
      const outcome = await store.mutate(actor.roomId, r => applySourceReport(r, actor, payload));
      if (outcome?.broadcast && outcome.next) broadcast(outcome.next);
    }));
    socket.on(E.OBSERVATION, (payload: unknown) => enqueue(async () => {
      if (!binding || !isRoomObservationV2(payload)) return;
      const actor = binding;
      const outcome = await store.mutate(actor.roomId, r => applyObservation(r, actor, payload, Date.now()));
      if (outcome?.broadcast && outcome.next) broadcast(outcome.next);
    }));
    socket.on(E.SNAPSHOT_REQUEST, (payload: unknown) => enqueue(async () => {
      if (!binding || !isRoomSnapshotRequestV2(payload)) return;
      const record = await store.read(binding.roomId);
      if (record && !authorize(record, binding, payload)) {
        if (payload.requestId) socket.emit(E.SNAPSHOT_RESPONSE,{protocolVersion:2,requestId:payload.requestId,snapshot:record.snapshot});
        else socket.emit(E.SNAPSHOT,record.snapshot);
      }
    }));
    socket.on(E.CLOCK_PING, (payload: unknown) => {
      const receivedAtServerMs = Date.now();
      enqueue(async () => {
        if (!binding || !isRoomClockPingV2(payload)) return;
        const record = await store.read(binding.roomId);
        if (record && !authorize(record, binding, payload)) socket.emit(E.CLOCK_PONG, {...payload, receivedAtServerMs, sentAtServerMs: Math.max(receivedAtServerMs, Date.now())});
      });
    });
    socket.on('disconnect', () => {
      clearInterval(watchdog);
      enqueue(async () => {
      if (!binding) return;
      const actor = binding;
      const outcome = await store.mutate(actor.roomId, r => disconnectRoom(r, actor, Date.now()));
      if (outcome?.broadcast && outcome.next) broadcast(outcome.next);
      }, true);
    });
  });
}
