import { createClient } from 'redis';
import { LOCAL_IDENTITY_ALGORITHM, ROOM_SYNC_TIMING as T, type RoomCommandV2, type RoomCommandActionV2, type RoomJoinV2, type SourceReportV2, type RoomObservationV2 } from '../../../shared/roomProtocol';
import { isRoomSnapshotV2, isRoomJoinResultV2 } from '../../../shared/roomProtocolValidation';
import { createRoomRecord, makePinVerifier, joinRoom, applyRoomCommand, applySourceReport, applyObservation, applyRoomRecoveryTick, disconnectRoom, authorize, opaqueId, newToken, type RoomRecordV2, type RoomBinding } from '../rooms/roomV2';
import { RedisRoomV2Store } from '../rooms/roomV2Store';

const now = Date.now();
const identity = {algorithm: LOCAL_IDENTITY_ALGORITHM, digest: 'a'.repeat(64), byteLength: 123};
const otherIdentity = {...identity, digest: 'b'.repeat(64)};
const token = newToken(), guestToken = newToken();
const req = (roomId: string, extra: Partial<RoomJoinV2> = {}): RoomJoinV2 => ({protocolVersion: 2, roomId, requestId: 'req', nickname: 'Guest', ...extra});
function binding(r: RoomRecordV2, id: string): RoomBinding {
  return {roomId: r.snapshot.roomId, roomEpoch: r.snapshot.roomEpoch, participantId: id,
    connectionGeneration: r.snapshot.participants.find(p => p.participantId === id)!.connectionGeneration, socketId: r.members[id].socketId!};
}
function envelope(r: RoomRecordV2, b: RoomBinding) {
  return {protocolVersion: 2 as const, roomId: b.roomId, roomEpoch: b.roomEpoch, connectionGeneration: b.connectionGeneration, sourceRevision: r.snapshot.sourceRevision};
}
function command(r: RoomRecordV2, b: RoomBinding, action: RoomCommandActionV2, commandId = opaqueId()): RoomCommandV2 {
  return {...envelope(r, b), expectedTimelineSequence: r.snapshot.timeline.sequence, commandId, action};
}
function setup(roomId = 'v2-test', pin?: string) {
  let r = createRoomRecord(roomId, opaqueId(), 'host', 'Host', token, makePinVerifier(pin), now);
  const joined = joinRoom(r, req(roomId, {resumeToken: token}), 'hostSocket', 'unused', newToken(), now);
  expect(isRoomJoinResultV2(joined.result)).toBe(true);
  r = joined.next!;
  const guest = joinRoom(r, req(roomId, {pin}), 'guestSocket', 'guest', guestToken, now);
  expect(isRoomJoinResultV2(guest.result)).toBe(true);
  return guest.next!;
}
function select(r: RoomRecordV2) {
  const b = binding(r, 'host');
  return applyRoomCommand(r, b, command(r, b, {type: 'select-local-item', title: 'Owned clip', identity, durationSeconds: 100}), now, 'item').next!;
}
function report(r: RoomRecordV2, b: RoomBinding, id = identity, seq = 1): SourceReportV2 {
  return {...envelope(r, b), type: 'local-identity', reportSequence: seq, identity: id, durationSeconds: 100};
}
function observe(r: RoomRecordV2, b: RoomBinding, seq = 1): RoomObservationV2 {
  return {...envelope(r,b), observationSequence: seq, timelineSequence: r.snapshot.timeline.sequence, readyPosition: {status: 'ready', sourceRevision: r.snapshot.sourceRevision, timelineSequence: r.snapshot.timeline.sequence, positionSeconds: r.snapshot.timeline.positionSeconds},
    playPermission: 'granted', playback: {state:'paused', positionSeconds: r.snapshot.timeline.positionSeconds, observedAtClientMs: 100}};
}
test('PIN admission, reserved host, token rotation and stale socket rejection', () => {
  const r = createRoomRecord('v2-test', 'epoch', 'host', 'Host', token, makePinVerifier('ABCD'), now);
  expect(joinRoom(r, req('v2-test'), 'x', 'guest', guestToken, now).result).toMatchObject({reason: 'pin-required'});
  expect(joinRoom(r, req('v2-test', {pin:'0000'}), 'x', 'guest', guestToken, now).result).toMatchObject({reason: 'wrong-pin'});
  const viewer = joinRoom(r, req('v2-test', {pin:'ABCD'}), 'x', 'guest', guestToken, now).next!;
  expect(viewer.snapshot.hostParticipantId).toBe('host');
  const resumed = joinRoom(viewer, req('v2-test', {resumeToken: guestToken}), 'new', 'unused', newToken(), now).next!;
  expect(resumed.snapshot.participants.find(p => p.participantId === 'guest')?.connectionGeneration).toBe(2);
  expect(authorize(resumed, binding(viewer,'guest'), {...envelope(viewer,binding(viewer,'guest'))})).toBe('stale-connection');
  expect(joinRoom(resumed, req('v2-test', {resumeToken: guestToken}), 'x', 'other', newToken(), now).result).toMatchObject({reason: 'invalid-resume-token'});
  expect(JSON.stringify(resumed)).not.toContain(guestToken);
  expect(JSON.stringify(resumed.snapshot)).not.toMatch(/tokenVerifier|socketId|pinVerifier/);
  expect(disconnectRoom(resumed,binding(viewer,'guest'),now).next).toBeUndefined();
  expect(isRoomSnapshotV2(resumed.snapshot)).toBe(true);
});
test('commands are pure, authorize controllers, dedupe even after reconnect and reject conflicting IDs', () => {
  const r = setup(), host = binding(r,'host'), guest = binding(r,'guest');
  const c = command(r,host,{type:'select-local-item', title:'Clip', identity, durationSeconds:100}, 'select');
  const outcome = applyRoomCommand(r, host, c, now, 'item');
  const next = outcome.next!;
  expect(r.snapshot.item).toBeNull();
  expect(isRoomSnapshotV2(next.snapshot)).toBe(true);
  expect(applyRoomCommand(next,host,c,now,'another').result).toEqual(outcome.result);
  expect(applyRoomCommand(next,host,{...c,action:{type:'clear-item'}},now,'x').result).toMatchObject({reason:'command-id-conflict'});
  expect(applyRoomCommand(next,guest,command(next,guest,{type:'pause'}),now,'x').result).toMatchObject({reason:'forbidden'});
  expect(applyRoomCommand(next,host,command(next,host,{type:'seek',positionSeconds:101}),now,'x').result).toMatchObject({reason:'invalid-command'});
  expect(applyRoomCommand(next,host,{...command(next,host,{type:'pause'}),expectedTimelineSequence:0},now,'x').result).toMatchObject({reason:'stale-timeline'});
  const rejoined = joinRoom(next,req(next.snapshot.roomId,{resumeToken: guestToken}),'newguest','unused',newToken(),now).next!;
  expect(rejoined.snapshot.sourceRevision).toBe(1);
  const denied = command(next,guest,{type:'pause'},'denied');
  const withReceipt = applyRoomCommand(next,guest,denied,now,'x').next!;
  const recovered = joinRoom(withReceipt,req(next.snapshot.roomId,{resumeToken: guestToken}),'newguest','unused',newToken(),now).next!;
  expect(applyRoomCommand(recovered,binding(recovered,'guest'),{...denied,connectionGeneration:2},now,'x').result).toMatchObject({reason:'forbidden'});
});
test('matching does not imply readiness; confirmation, watermarks, play gate and disconnect hold', () => {
  let r = select(setup()); const host = binding(r,'host'), guest = binding(r,'guest');
  r = applySourceReport(r,host,report(r,host)).next!;
  r = applySourceReport(r,guest,report(r,guest,otherIdentity)).next!;
  expect(r.snapshot.participants[1].sourceMatch.status).toBe('uncertain');
  expect(applyObservation(r,guest,observe(r,guest),now).next).toBeUndefined();
  expect(applySourceReport(r,guest,report(r,guest)).next).toBeUndefined();
  const confirm: SourceReportV2 = {...envelope(r,guest), type:'confirm-same-edit', identity:otherIdentity, confirmedHostIdentity:identity, durationSeconds:100, reportSequence:2};
  r = applySourceReport(r,guest,confirm).next!;
  expect(r.snapshot.participants[1].sourceMatch.status).toBe('confirmed');
  r = applyRoomCommand(r,host,command(r,host,{type:'play'}),now,'x').next!;
  expect(r.snapshot.timeline.state).toBe('holding');
  const beforeSequence = r.snapshot.timeline.sequence;
  r = applyObservation(r,host,observe(r,host),now).next!;
  expect(r.snapshot.timeline.sequence).toBe(beforeSequence);
  expect(r.snapshot.timeline.hold?.waitingFor).toEqual(['guest']);
  r = applyObservation(r,guest,observe(r,guest),now).next!;
  expect(r.snapshot.timeline.state).toBe('playing');
  expect(r.snapshot.timeline.effectiveAtServerMs).toBe(now+T.startLeadMs);
  expect(r.snapshot.timeline.sequence).toBe(beforeSequence+1);
  expect(applyObservation(r,guest,observe(r,guest),now).next).toBeUndefined();
  expect(r.snapshot.participants.every(p=>p.readyPosition.status==='not-ready')).toBe(true);
  r = disconnectRoom(r,guest,now+T.startLeadMs+2000).next!;
  expect(r.snapshot.timeline).toMatchObject({state:'holding',positionSeconds:2,hold:{reason:'connection-lost'}});
  expect(r.snapshot.hostParticipantId).toBe('host');
  expect(isRoomSnapshotV2(r.snapshot)).toBe(true);
});
test('source replacement resets selected evidence and obsolete reports cannot mutate', () => {
  let r = select(setup()); const host = binding(r,'host');
  const old = report(r,host);
  r = applySourceReport(r,host,old).next!;
  r = applyRoomCommand(r,host,command(r,host,{type:'clear-item'}),now,'x').next!;
  expect(r.snapshot.item).toBeNull();
  expect(r.snapshot.sourceRevision).toBe(2);
  expect(applySourceReport(r,host,old).next).toBeUndefined();
  expect(isRoomSnapshotV2(r.snapshot)).toBe(true);
});

const redisTest = process.env.TEST_REDIS_URL ? test : test.skip;
redisTest('real Redis CAS across clients preserves concurrent writes, receipts, TTL and restart state', async () => {
  const one = createClient({url:process.env.TEST_REDIS_URL}), two = one.duplicate();
  one.on('error', () => {}); two.on('error', () => {});
  await Promise.all([one.connect(),two.connect()]);
  const prefix = 'sw09-test:' + opaqueId() + ':', roomId = 'v2-' + opaqueId();
  const storeA = new RedisRoomV2Store(one,prefix), storeB = new RedisRoomV2Store(two,prefix);
  try {
    const r = select(setup(roomId)), host = binding(r,'host'), guest = binding(r,'guest');
    expect(await storeA.create(r)).toBe(true);
    expect(await storeA.create(r)).toBe(false);
    const play = command(r,host,{type:'seek',positionSeconds:12},'seek');
    const results = await Promise.all([
      storeA.mutate(roomId, rec=>applyRoomCommand(rec,host,play,Date.now(),'x')),
      storeB.mutate(roomId, rec=>applyRoomCommand(rec,host,play,Date.now(),'x')),
      storeB.mutate(roomId, rec=>applySourceReport(rec,guest,report(rec,guest))),
    ]);
    expect(results[0]?.result).toEqual(results[1]?.result);
    const restart = new RedisRoomV2Store(two,prefix);
    const recovered = (await restart.read(roomId))!;
    expect(recovered.snapshot.timeline.positionSeconds).toBe(12);
    expect(recovered.snapshot.timeline.sequence).toBe(r.snapshot.timeline.sequence+1);
    expect(recovered.snapshot.snapshotRevision).toBe(r.snapshot.snapshotRevision+2);
    expect(recovered.snapshot.participants[1].sourceMatch.status).toBe('exact');
    expect(isRoomSnapshotV2(recovered.snapshot)).toBe(true);
    expect(await one.ttl(prefix+'room:'+roomId)).toBeGreaterThan(0);
  } finally {
    await one.del(prefix+'room:'+roomId);
    await Promise.all([one.quit(),two.quit()]);
  }
}, 20000);

test('selected controllers and stale source/connection commands are enforced', () => {
  let r = select(setup());
  const host = binding(r,'host'), guest = binding(r,'guest');
  r = applyRoomCommand(r,host,command(r,host,{type:'set-control-policy',policy:'selected',controllerIds:['guest']}),now,'x').next!;
  expect(applyRoomCommand(r,guest,command(r,guest,{type:'seek',positionSeconds:5}),now,'x').result).toMatchObject({status:'accepted'});
  expect(applyRoomCommand(r,guest,command(r,guest,{type:'set-control-policy',policy:'everyone',controllerIds:[]}),now,'x').result).toMatchObject({reason:'forbidden'});
  expect(applyRoomCommand(r,host,{...command(r,host,{type:'pause'}),sourceRevision:0},now,'x').result).toMatchObject({reason:'stale-source'});
  expect(applyRoomCommand(r,host,{...command(r,host,{type:'pause'}),roomEpoch:'old'},now,'x').result).toMatchObject({reason:'stale-room',snapshotRevision:null});
  expect(applyRoomCommand(r,host,{...command(r,host,{type:'pause'}),connectionGeneration:1},now,'x').result).toMatchObject({reason:'stale-connection'});
});

test('accepted command retries across host reattachment do not advance the timeline', () => {
  const r = createRoomRecord('v2-retry','epoch','host','Host',token,null,now);
  const rotated = newToken();
  const joined = joinRoom(r,req(r.snapshot.roomId,{resumeToken:token}),'host1','unused',rotated,now).next!;
  const actor = binding(joined,'host');
  const c = command(joined,actor,{type:'select-local-item',title:'Clip',durationSeconds:100,identity},'same');
  const applied = applyRoomCommand(joined,actor,c,now,'item');
  const rejoined = joinRoom(applied.next!,req(r.snapshot.roomId,{resumeToken:rotated}),'host2','unused',newToken(),now).next!;
  const replay = applyRoomCommand(rejoined,binding(rejoined,'host'),{...c,connectionGeneration:3},now,'another');
  expect(replay.result).toEqual(applied.result);
  expect(replay.next).toBeUndefined();
  expect(rejoined.snapshot.timeline.sequence).toBe(1);
});

redisTest('v2 namespace isolates unauthorized clients and routes private join results, ACKs and snapshots', async () => {
  const { createServer } = await import('node:http');
  const { Server } = await import('socket.io');
  const { io: connect } = await import('socket.io-client');
  const { setupRoomV2Handlers } = await import('../socket/roomV2Handlers');
  const { ROOM_V2_EVENTS: E } = await import('../../../shared/socketEvents');
  const redis = createClient({url: process.env.TEST_REDIS_URL});
  redis.on('error',()=>{});
  await redis.connect();
  const prefix = 'sw09-socket:' + opaqueId() + ':', roomId = 'v2-' + opaqueId();
  const store = new RedisRoomV2Store(redis,prefix);
  const http = createServer(), io = new Server(http);
  setupRoomV2Handlers(io,store,new Set(['http://localhost']));
  const sockets: ReturnType<typeof connect>[] = [];
  const once = <T>(socket: ReturnType<typeof connect>, event: string): Promise<T> =>
    new Promise((resolve,reject)=>{
      const timer = setTimeout(()=>{socket.off(event,listener);reject(new Error('Timeout: '+event));},3000);
      const listener = (value:T)=>{clearTimeout(timer);resolve(value);};
      socket.once(event,listener);
    });
  try {
    await new Promise<void>(resolve=>http.listen(0,'127.0.0.1',resolve));
    const address = http.address() as import('node:net').AddressInfo;
    const url = 'http://127.0.0.1:'+address.port;
    const open = async (namespace:string) => {
      const socket = connect(url+namespace,{autoConnect:false,forceNew:true,transports:['websocket'],extraHeaders:{origin:'http://localhost'}});
      sockets.push(socket);
      const connected = once(socket,'connect'); socket.connect(); await connected; return socket;
    };
    await store.create(createRoomRecord(roomId,'epoch','host','Host',token,makePinVerifier('1234'),Date.now()));
    const [host,guest,stranger,legacy] = await Promise.all([open('/room-v2'),open('/room-v2'),open('/room-v2'),open('/')]);
    let leaks = 0;
    stranger.on(E.SNAPSHOT,()=>leaks++); stranger.on(E.JOIN_RESULT,()=>leaks++);
    legacy.on(E.SNAPSHOT,()=>leaks++);
    const hostJoin = once<import('../../../shared/roomProtocol').RoomJoinResultV2>(host,E.JOIN_RESULT);
    host.emit(E.JOIN,req(roomId,{resumeToken:token}));
    const admitted = await hostJoin;
    expect(admitted.status).toBe('admitted');
    if (admitted.status !== 'admitted') throw new Error('Host not admitted');
    const guestJoin = once<import('../../../shared/roomProtocol').RoomJoinResultV2>(guest,E.JOIN_RESULT);
    guest.emit(E.JOIN,req(roomId,{pin:'1234'}));
    const joined = await guestJoin;
    expect(joined.status).toBe('admitted');
    const current = (await store.read(roomId))!, actor = binding(current,'host');
    const c = command(current,actor,{type:'select-local-item',title:'Clip',durationSeconds:100,identity},'socket-select');
    const denied = once<import('../../../shared/roomProtocol').RoomCommandAckV2>(stranger,E.COMMAND_ACK);
    stranger.emit(E.COMMAND,c);
    expect((await denied).result).toMatchObject({reason:'not-admitted'});
    const ack = once<import('../../../shared/roomProtocol').RoomCommandAckV2>(host,E.COMMAND_ACK);
    const snapshot = new Promise<import('../../../shared/roomProtocol').RoomSnapshotV2>((resolve,reject)=>{
      const listener = (value: import('../../../shared/roomProtocol').RoomSnapshotV2) => { if (value.sourceRevision === 1) { clearTimeout(timer); guest.off(E.SNAPSHOT,listener); resolve(value); } };
      const timer = setTimeout(()=>{guest.off(E.SNAPSHOT,listener);reject(new Error('Snapshot timeout'));},3000);
      guest.on(E.SNAPSHOT,listener);
    });
    host.emit(E.COMMAND,c);
    expect((await ack).result).toMatchObject({status:'accepted'});
    expect((await snapshot).item?.title).toBe('Clip');
    const scope={protocolVersion:2,roomId,roomEpoch:actor.roomEpoch,connectionGeneration:actor.connectionGeneration};
    const pong=once<import('../../../shared/roomProtocol').RoomClockPongV2>(host,E.CLOCK_PONG);
    host.emit(E.CLOCK_PING,{...scope,pingId:'clock-test',sentAtClientMs:12});
    expect(await pong).toMatchObject({pingId:'clock-test',sentAtClientMs:12});
    const response=once<import('../../../shared/roomProtocol').RoomSnapshotResponseV2>(host,E.SNAPSHOT_RESPONSE);
    host.emit(E.SNAPSHOT_REQUEST,{...scope,requestId:'recovery-test'});
    expect(await response).toMatchObject({requestId:'recovery-test',snapshot:{sourceRevision:1}});
    expect(leaks).toBe(0);
  } finally {
    sockets.forEach(s=>s.disconnect());
    await new Promise<void>(resolve=>io.close(()=>resolve()));
    await redis.del(prefix+'room:'+roomId);
    await redis.quit();
  }
},20000);

function playingRoom(roomId?:string) {
  let r=select(setup(roomId));
  const host=binding(r,'host'),guest=binding(r,'guest');
  r=applySourceReport(r,host,report(r,host),now).next!;
  r=applySourceReport(r,guest,report(r,guest),now).next!;
  r=applyObservation(r,host,observe(r,host),now).next!;
  r=applyObservation(r,guest,observe(r,guest),now).next!;
  r=applyRoomCommand(r,host,command(r,host,{type:'play'}),now,'x').next!;
  return {r,host,guest};
}

test('buffering and drift hold at canonical position, reprepare both, schedule a single recovery',()=>{
  let {r,host,guest}=playingRoom();
  const at=now+T.startLeadMs+2000;
  const waiting={...observe(r,guest,2),readyPosition:{status:'not-ready' as const},playback:{state:'buffering' as const,positionSeconds:1,observedAtClientMs:200}};
  r=applyObservation(r,guest,waiting,at).next!;
  expect(r.snapshot.timeline).toMatchObject({state:'holding',positionSeconds:2,hold:{reason:'buffering'}});
  const held=r.snapshot.timeline.sequence;
  r=applyObservation(r,host,observe(r,host,2),at+10).next!;
  expect(r.snapshot.timeline.sequence).toBe(held);
  r=applyObservation(r,guest,observe(r,guest,3),at+20).next!;
  expect(r.snapshot.timeline).toMatchObject({state:'playing',sequence:held+1,effectiveAtServerMs:at+20+T.startLeadMs,positionSeconds:2,rate:1});
  expect(applyRoomRecoveryTick(r,at+20).next).toBeUndefined();
  const drift={...observe(r,guest,4),readyPosition:{status:'not-ready' as const},playback:{state:'paused' as const,positionSeconds:2,observedAtClientMs:300,syncIssue:'drift' as const}};
  r=applyObservation(r,guest,drift,at+20+T.startLeadMs+1000).next!;
  expect(r.snapshot.timeline.hold?.reason).toBe('drift');
  expect(isRoomSnapshotV2(r.snapshot)).toBe(true);
});

test('playing seek enters a hold; manual pause cancels automatic resume and stale observation',()=>{
  let {r,host,guest}=playingRoom();
  const at=now+T.startLeadMs+100;
  r=applyRoomCommand(r,host,command(r,host,{type:'seek',positionSeconds:42}),at,'x').next!;
  expect(r.snapshot.timeline).toMatchObject({state:'holding',positionSeconds:42});
  const stale=observe(r,guest,2);
  r=applyRoomCommand(r,host,command(r,host,{type:'pause'}),at+1,'x').next!;
  expect(applyObservation(r,guest,stale,at+2).next).toBeUndefined();
  r=applyObservation(r,host,observe(r,host,2),at+3).next!;
  r=applyObservation(r,guest,observe(r,guest,2),at+4).next!;
  expect(r.snapshot.timeline.state).toBe('paused');
  expect(applyRoomRecoveryTick(r,at+10).next).toBeUndefined();
});

test('watchdog holds on missing observations and never advances after room end',()=>{
  const {r}=playingRoom();
  expect(applyRoomRecoveryTick(r,now+T.startLeadMs+T.observationExpiryMs-1).next).toBeUndefined();
  const held=applyRoomRecoveryTick(r,now+T.startLeadMs+T.observationExpiryMs).next!;
  expect(held.snapshot.timeline).toMatchObject({state:'holding',hold:{reason:'connection-lost'}});
  const ended=applyRoomRecoveryTick(r,now+T.startLeadMs+100000).next!;
  expect(ended.snapshot.timeline).toMatchObject({state:'paused',positionSeconds:100});
  expect(applyRoomRecoveryTick(ended,now+200000).next).toBeUndefined();
});

test('stale readiness cannot schedule immediate play; ready on the new hold advances once',()=>{
  let {r,host,guest}=playingRoom();
  r=applyRoomCommand(r,host,command(r,host,{type:'pause'}),now,'x').next!;
  r=applyObservation(r,host,observe(r,host,2),now).next!;
  r=applyObservation(r,guest,observe(r,guest,2),now).next!;
  r=applyRoomCommand(r,host,command(r,host,{type:'play'}),now+T.observationExpiryMs+1,'x').next!;
  expect(r.snapshot.timeline.state).toBe('holding');
  expect(r.snapshot.timeline.hold?.waitingFor).toEqual(['host','guest']);
});

test('manual pause racing the automatic resume wins even if the resume committed first',()=>{
  let {r,host,guest}=playingRoom();
  const at=now+T.startLeadMs+100;
  r=applyRoomCommand(r,host,command(r,host,{type:'seek',positionSeconds:42}),at,'x').next!;
  const pause=command(r,host,{type:'pause'});
  r=applyObservation(r,host,observe(r,host,2),at+1).next!;
  r=applyObservation(r,guest,observe(r,guest,2),at+2).next!;
  expect(r.snapshot.timeline.state).toBe('playing');
  const stopped=applyRoomCommand(r,host,pause,at+3,'x');
  expect(stopped.result).toMatchObject({status:'accepted'});
  expect(stopped.next?.snapshot.timeline.state).toBe('paused');
  expect(applyRoomRecoveryTick(stopped.next!,at+10000).next).toBeUndefined();
  expect(applyRoomCommand(stopped.next!,host,{...pause,commandId:'new-old-pause'},at+4,'x').result).toMatchObject({reason:'stale-timeline'});
});

redisTest('concurrent ready recovery and manual pause across Redis clients always end paused',async()=>{
  const one=createClient({url:process.env.TEST_REDIS_URL}),two=one.duplicate();
  one.on('error',()=>{});two.on('error',()=>{});
  await Promise.all([one.connect(),two.connect()]);
  const prefix='sw11-race:'+opaqueId()+':',roomId='v2-'+opaqueId();
  const a=new RedisRoomV2Store(one,prefix),b=new RedisRoomV2Store(two,prefix);
  try {
    let {r,host,guest}=playingRoom(roomId);
    const at=now+T.startLeadMs+100;
    r=applyRoomCommand(r,host,command(r,host,{type:'seek',positionSeconds:42}),at,'x').next!;
    r=applyObservation(r,host,observe(r,host,2),at+1).next!;
    const pause=command(r,host,{type:'pause'}),ready=observe(r,guest,2);
    expect(await a.create(r)).toBe(true);
    const [,stopped]=await Promise.all([
      a.mutate(roomId,rec=>applyObservation(rec,guest,ready,at+2)),
      b.mutate(roomId,rec=>applyRoomCommand(rec,host,pause,at+3,'x')),
    ]);
    expect(stopped?.result).toMatchObject({status:'accepted'});
    const current=await b.read(roomId);
    expect(current?.snapshot.timeline).toMatchObject({state:'paused',positionSeconds:42});
    expect(applyRoomRecoveryTick(current!,at+10000).next).toBeUndefined();
  } finally {
    await one.del(prefix+'room:'+roomId);
    await Promise.all([one.quit(),two.quit()]);
  }
},20000);

test('explicit host handover preserves timeline and revokes old host control', () => {
  let r=select(setup());
  const host=binding(r,'host'),guest=binding(r,'guest');
  expect(applyRoomCommand(r,guest,command(r,guest,{type:'transfer-host',participantId:'host'}),now,'x').result).toMatchObject({reason:'forbidden'});
  const before=r.snapshot.timeline;
  r=applyRoomCommand(r,host,command(r,host,{type:'transfer-host',participantId:'guest'}),now,'x').next!;
  expect(r.snapshot.hostParticipantId).toBe('guest');
  expect(r.snapshot.timeline).toEqual(before);
  expect(r.snapshot.controlPolicy).toBe('host_only');
  expect(isRoomSnapshotV2(r.snapshot)).toBe(true);
  expect(applyRoomCommand(r,host,command(r,host,{type:'pause'}),now,'x').result).toMatchObject({reason:'forbidden'});
  expect(applyRoomCommand(r,guest,command(r,guest,{type:'pause'}),now,'x').result).toMatchObject({status:'accepted'});
});
