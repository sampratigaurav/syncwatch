import { afterEach, describe, expect, it, vi } from 'vitest';
import { HtmlVideoAdapter } from '../lib/player/HtmlVideoAdapter';
import { RoomPlaybackController } from '../lib/player/RoomPlaybackController';
import type { PlayerAdapter, PlayerReading, PlayerResult } from '../lib/player/PlayerAdapter';
import { LOCAL_IDENTITY_ALGORITHM, type RoomSnapshotV2, type RoomObservationV2, type SourceReportV2, type RoomSnapshotRequestV2, type RoomClockPingV2 } from '../../../shared/roomProtocol';
import { isRoomObservationV2, isSourceReportV2 } from '../../../shared/roomProtocolValidation';

function videoFixture() {
  const video = document.createElement('video');
  Object.defineProperties(video, {
    duration:{value:100,writable:true,configurable:true},
    videoWidth:{value:640,writable:true,configurable:true},
    readyState:{value:1,writable:true,configurable:true},
    seeking:{value:false,writable:true,configurable:true},
    paused:{value:true,writable:true,configurable:true},
  });
  const pause = vi.spyOn(video,'pause').mockImplementation(()=>{Object.defineProperty(video,'paused',{value:true});});
  const play = vi.spyOn(video,'play').mockImplementation(async()=>{Object.defineProperty(video,'paused',{value:false});});
  const load = vi.spyOn(video,'load').mockImplementation(()=>{Object.defineProperty(video,'currentSrc',{value:video.getAttribute('src') ?? '',configurable:true});});
  return {video,pause,play,load,setReady:(value:number)=>Object.defineProperty(video,'readyState',{value})};
}
const good = {status:'ok'} as const;
function fakeAdapter() {
  const reading: PlayerReading = {state:'paused',positionSeconds:0,durationSeconds:100,rate:1,seeking:false,buffered:[{start:0,end:100}],seekable:[{start:0,end:100}],readyState:3,observedAtClientMs:10,lastFrame:null};
  const listeners = new Set<(r:PlayerReading)=>void>();
  const adapter = {
    capabilities:{seeking:true,rates:[1,2],frameTimestamps:false,bufferedRanges:true},
    load:vi.fn(async():Promise<PlayerResult>=>good),
    prepare:vi.fn(async(position:number):Promise<PlayerResult>=>{reading.positionSeconds=position; reading.state='paused';return good;}),
    observe:vi.fn(()=>({...reading})),
    subscribe:vi.fn((listener:(r:PlayerReading)=>void)=>{listeners.add(listener);return ()=>{listeners.delete(listener);};}),
    play:vi.fn(async():Promise<PlayerResult>=>{reading.state='playing';return good;}),
    pause:vi.fn(()=>{reading.state='paused';}),
    seek:vi.fn(async():Promise<PlayerResult>=>good),
    setRate:vi.fn((rate:number):PlayerResult=>{reading.rate=rate;return good;}),
    clear:vi.fn(()=>{reading.state='idle';reading.positionSeconds=0;}),
    dispose:vi.fn(),
  } satisfies PlayerAdapter;
  return {adapter,reading,emit:()=>listeners.forEach(fn=>fn(reading))};
}
const identity = {algorithm:LOCAL_IDENTITY_ALGORITHM,digest:'a'.repeat(64),byteLength:3};
const admission = {roomId:'room',roomEpoch:'epoch',participantId:'host',connectionGeneration:2};
function snapshot():RoomSnapshotV2 {
  return {protocolVersion:2,roomId:'room',roomEpoch:'epoch',sourceRevision:1,snapshotRevision:2,item:{itemId:'item',kind:'local-file',identity,title:'Test',durationSeconds:100},
    timeline:{state:'paused',hold:null,sequence:1,positionSeconds:12,rate:1,effectiveAtServerMs:1000},controlPolicy:'host_only',controllerIds:[],hostParticipantId:'host',
    participants:[{participantId:'host',nickname:'Host',role:'host',connectionGeneration:2,connection:'connected',admission:'admitted',sourceMatch:{status:'unselected',sourceRevision:1},readyPosition:{status:'not-ready'},playPermission:'unknown',observedPlayback:null}]};
}
function fixture(digest = identity.digest, serverNow=()=>1000, monotonic=()=>performance.now()) {
  const reports:SourceReportV2[] = [], observations:RoomObservationV2[] = [], requests:RoomSnapshotRequestV2[]=[];
  const {adapter,reading,emit} = fakeAdapter();
  const controller = new RoomPlaybackController({transport:{sourceReport:r=>reports.push(r),observation:o=>observations.push(o),snapshotRequest:r=>requests.push(r)},serverNow,monotonic,hashFile:async()=>digest});
  controller.attach(adapter);
  const s = snapshot(); expect(controller.admit(admission,s)).toBe(true);
  const match = (status:RoomSnapshotV2['participants'][number]['sourceMatch']['status'], revision = 3):RoomSnapshotV2 => ({...s,snapshotRevision:revision,participants:[{...s.participants[0],sourceMatch:{sourceRevision:1,status}}]});
  return {controller,adapter,reading,emit,reports,observations,requests,s,match};
}

afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();});
describe('HTML player boundary',()=>{
  it('observe-only mode never changes playback or revokes the externally owned source',async()=>{
    const {video,pause,play,load} = videoFixture();
    video.src='blob:legacy';
    const adapter = new HtmlVideoAdapter(video,'observe-only');
    expect(adapter.observe().durationSeconds).toBe(100);
    expect(await adapter.play()).toEqual({status:'unsupported'});
    expect(await adapter.seek(10)).toEqual({status:'unsupported'});
    expect(await adapter.prepare(10)).toEqual({status:'unsupported'});
    expect(await adapter.load({kind:'local-file',file:new Blob(['x'])})).toEqual({status:'unsupported'});
    adapter.pause(); adapter.clear(); adapter.dispose();
    expect(video.getAttribute('src')).toBe('blob:legacy');
    expect(pause).not.toHaveBeenCalled();expect(play).not.toHaveBeenCalled();expect(load).not.toHaveBeenCalled();
  });
  it('owns and revokes local URLs and requires playable data at the seek target',async()=>{
    const {video,setReady} = videoFixture();
    vi.spyOn(URL,'createObjectURL').mockReturnValueOnce('blob:one').mockReturnValueOnce('blob:two');
    const revoke = vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{});
    const adapter = new HtmlVideoAdapter(video,'authoritative',1000);
    expect(await adapter.load({kind:'local-file',file:new Blob(['x'])})).toEqual(good);
    let finished=false;
    const prepared=adapter.prepare(20).then(result=>{finished=true;return result;});
    await Promise.resolve();
    expect(finished).toBe(false);
    setReady(3);video.dispatchEvent(new Event('canplay'));
    expect(await prepared).toEqual(good);
    expect(video.currentTime).toBe(20);
    expect(await adapter.load({kind:'local-file',file:new Blob(['y'])})).toEqual(good);
    expect(revoke).toHaveBeenCalledWith('blob:one');
    adapter.dispose();expect(revoke).toHaveBeenCalledWith('blob:two');
    expect(video.getAttribute('src')).toBeNull();
  });
  it('cancels pending preparations on source change and times out on decode starvation',async()=>{
    vi.useFakeTimers();
    const {video} = videoFixture();const adapter=new HtmlVideoAdapter(video,'authoritative',50);
    const pending=adapter.prepare(20);adapter.clear();
    expect(await pending).toEqual({status:'cancelled'});
    const stalled=adapter.prepare(10);await vi.advanceTimersByTimeAsync(51);
    expect(await stalled).toEqual({status:'timeout'});
    adapter.dispose();
  });
  it('handles blocked autoplay and a late play settlement after pause',async()=>{
    const {video,play,pause} = videoFixture();const adapter=new HtmlVideoAdapter(video,'authoritative');
    play.mockRejectedValueOnce(new DOMException('Blocked','NotAllowedError'));
    expect(await adapter.play()).toEqual({status:'blocked'});
    let resolve!:()=>void;
    play.mockImplementationOnce(()=>new Promise<void>(r=>{resolve=r;}));
    const pending=adapter.play();adapter.pause();expect(await pending).toEqual({status:'cancelled'});
    resolve();await Promise.resolve();await Promise.resolve();
    expect(pause).toHaveBeenCalledTimes(2);
    adapter.dispose();
  });
});
describe('room-owned playback controller',()=>{
  it('attaches and replaces read-only players without issuing writes',()=>{
    const controller = new RoomPlaybackController(), first=fakeAdapter(), second=fakeAdapter();
    controller.attach(first.adapter);controller.attach(second.adapter);
    expect(first.adapter.dispose).toHaveBeenCalledOnce();
    expect(second.adapter.play).not.toHaveBeenCalled();
    expect(controller.observe()?.durationSeconds).toBe(100);
    controller.dispose();expect(second.adapter.dispose).toHaveBeenCalledOnce();
  });
  it('requires local evidence and preparation, separates autoplay, applies only canonical snapshots',async()=>{
    const {controller,adapter,reports,observations,s,match}=fixture();
    await controller.acceptSnapshot(match('exact'));
    expect(adapter.prepare).not.toHaveBeenCalled();
    expect(await controller.loadLocal(new Blob(['abc']))).toEqual(good);
    expect(reports.map(r=>r.type)).toEqual(['checking','local-identity']);
    expect(reports.every(isSourceReportV2)).toBe(true);
    expect(await controller.acceptSnapshot(match('exact',4))).toBe(true);
    expect(adapter.prepare).toHaveBeenCalledWith(12);
    expect(observations.at(-1)).toMatchObject({readyPosition:{status:'ready',positionSeconds:12},playPermission:'unknown'});
    expect(await controller.authorizePlayback()).toEqual(good);
    expect(observations.at(-1)?.playPermission).toBe('granted');
    const playing = {...match('exact',5),timeline:{...s.timeline,sequence:2,state:'playing' as const}};
    expect(await controller.acceptSnapshot(playing)).toBe(true);
    expect(adapter.play).toHaveBeenCalledTimes(2);
    expect(await controller.acceptSnapshot(match('exact',4))).toBe(false);
    const count=adapter.prepare.mock.calls.length;
    await controller.acceptSnapshot({...playing,snapshotRevision:6});
    expect(adapter.prepare.mock.calls.length).toBe(count);
    expect(observations.every(isRoomObservationV2)).toBe(true);
    controller.dispose();
  });
  it('does not interrupt an in-flight local load on a checking snapshot; replacement cancels old work',async()=>{
    const {controller,adapter,match,s,reports}=fixture();
    let resolve!: (r:PlayerResult)=>void;
    adapter.load.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
    const pending=controller.loadLocal(new Blob(['abc']));
    const pauses=adapter.pause.mock.calls.length;
    await controller.acceptSnapshot(match('checking'));
    expect(adapter.pause.mock.calls.length).toBe(pauses);
    await controller.acceptSnapshot({...s,sourceRevision:2,snapshotRevision:4,item:{...s.item!,itemId:'replacement'},timeline:{...s.timeline,sequence:2},participants:[{...s.participants[0],sourceMatch:{sourceRevision:2,status:'unselected'}}]});
    resolve(good);expect(await pending).toEqual({status:'cancelled'});
    expect(reports.map(r=>r.type)).toEqual(['checking']);
    controller.dispose();
  });
  it('requires explicit same-edit confirmation and rejects stale connection broadcasts',async()=>{
    const {controller,adapter,reports,match}=fixture('b'.repeat(64));
    await controller.loadLocal(new Blob(['abc']));
    await controller.acceptSnapshot(match('uncertain'));
    expect(adapter.prepare).not.toHaveBeenCalled();
    expect(controller.confirmSameEdit()).toBe(true);
    expect(reports.at(-1)).toMatchObject({type:'confirm-same-edit',confirmedHostIdentity:identity});
    await controller.acceptSnapshot(match('confirmed',4));
    expect(adapter.prepare).toHaveBeenCalledWith(12);
    const stale=match('confirmed',5);
    stale.participants[0].connectionGeneration++;
    expect(await controller.acceptSnapshot(stale)).toBe(false);
    expect(adapter.pause).toHaveBeenCalled();
    expect(controller.publishObservation()).toBe(false);
    controller.dispose();
  });
  it('ignores a late preparation from a superseded playing timeline',async()=>{
    const {controller,adapter,match,s}=fixture();
    await controller.loadLocal(new Blob(['abc']));
    await controller.acceptSnapshot(match('exact'));
    await controller.authorizePlayback();
    let resolve!: (r:PlayerResult)=>void;
    adapter.prepare.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
    const pending=controller.acceptSnapshot({...match('exact',4),timeline:{...s.timeline,state:'playing',sequence:2}});
    await controller.acceptSnapshot({...match('exact',5),timeline:{...s.timeline,state:'paused',sequence:3,positionSeconds:30}});
    resolve(good);await pending;
    expect(adapter.play).toHaveBeenCalledTimes(1);
    expect(adapter.prepare).toHaveBeenLastCalledWith(30);
    controller.dispose();
  });
  it('allows an explicit retry after preparation timeout without re-seeking on presence updates',async()=>{
    const {controller,adapter,match,observations}=fixture();
    await controller.loadLocal(new Blob(['abc']));
    adapter.prepare.mockResolvedValueOnce({status:'timeout'});
    await controller.acceptSnapshot(match('exact'));
    expect(observations.at(-1)?.readyPosition.status).toBe('not-ready');
    await controller.acceptSnapshot(match('exact',4));
    expect(adapter.prepare).toHaveBeenCalledTimes(1);
    expect(await controller.reconcileCurrent()).toBe(true);
    expect(observations.at(-1)?.readyPosition.status).toBe('ready');
    controller.dispose();
  });
  it('reports buffering and blocked permission without starting a future anchor',async()=>{
    const {controller,adapter,reading,emit,observations,match,s}=fixture();
    await controller.loadLocal(new Blob(['abc']));await controller.acceptSnapshot(match('exact'));
    adapter.play.mockResolvedValueOnce({status:'blocked'});
    expect(await controller.authorizePlayback()).toEqual({status:'blocked'});
    expect(observations.at(-1)?.playPermission).toBe('blocked');
    await controller.authorizePlayback();
    const future={...match('exact',4),timeline:{...s.timeline,state:'playing' as const,sequence:2,effectiveAtServerMs:2000}};
    await controller.acceptSnapshot(future);
    expect(adapter.play).toHaveBeenCalledTimes(2);
    reading.state='buffering';emit();
    expect(observations.at(-1)).toMatchObject({readyPosition:{status:'not-ready'},playback:{state:'buffering'}});
    controller.dispose();
  });
});

describe('SW-11 coordinated playback',()=>{
  it('starts on the future anchor, and a newer pause cancels a pending start',async()=>{
    vi.useFakeTimers();let time=1000;
    const {controller,adapter,s,match}=fixture(identity.digest,()=>time,()=>time);
    await controller.loadLocal(new Blob(['abc']));await controller.acceptSnapshot(match('exact'));await controller.authorizePlayback();
    const future={...match('exact',4),timeline:{...s.timeline,state:'playing' as const,sequence:2,effectiveAtServerMs:2500}};
    await controller.acceptSnapshot(future);
    expect(adapter.play).toHaveBeenCalledTimes(1);
    time=2499;await vi.advanceTimersByTimeAsync(1499);
    expect(adapter.play).toHaveBeenCalledTimes(1);
    time=2500;await vi.advanceTimersByTimeAsync(1);
    expect(adapter.play).toHaveBeenCalledTimes(2);
    await controller.acceptSnapshot({...future,snapshotRevision:5,timeline:{...s.timeline,sequence:3}});
    await controller.acceptSnapshot({...future,snapshotRevision:6,timeline:{...future.timeline,sequence:4,effectiveAtServerMs:4000}});
    await controller.acceptSnapshot({...future,snapshotRevision:7,timeline:{...s.timeline,sequence:5}});
    time=5000;await vi.advanceTimersByTimeAsync(2500);
    expect(adapter.play).toHaveBeenCalledTimes(2);
    controller.dispose();
  });
  it('detects sustained drift at 1x and reports realignment without changing speed',async()=>{
    let time=1000;
    const {controller,adapter,reading,s,match,observations}=fixture(identity.digest,()=>time,()=>time);
    await controller.loadLocal(new Blob(['abc']));await controller.acceptSnapshot(match('exact'));await controller.authorizePlayback();
    await controller.acceptSnapshot({...match('exact',4),timeline:{...s.timeline,state:'playing',sequence:2}});
    time=3000;reading.positionSeconds=12;controller.tick();
    expect(observations.at(-1)?.playback.syncIssue).toBeUndefined();
    time=4000;controller.tick();
    expect(observations.at(-1)?.playback.syncIssue).toBe('drift');
    expect(adapter.setRate.mock.calls.every(([rate])=>rate===1)).toBe(true);
    controller.dispose();
  });
  it('holds after control loss grace and requires a correlated current snapshot before reapplying',async()=>{
    let time=1000;
    const {controller,adapter,s,match,requests}=fixture(identity.digest,()=>time,()=>time);
    await controller.loadLocal(new Blob(['abc']));await controller.acceptSnapshot(match('exact'));await controller.authorizePlayback();
    const playing={...match('exact',4),timeline:{...s.timeline,state:'playing' as const,sequence:2}};
    await controller.acceptSnapshot(playing);
    const count=adapter.pause.mock.calls.length;
    controller.controlLost();time=3999;controller.tick();
    expect(controller.synchronizationStatus().status).toBe('uncertain');
    expect(adapter.pause.mock.calls.length).toBe(count);
    time=4000;controller.tick();
    expect(controller.synchronizationStatus().status).toBe('held');
    expect(adapter.pause.mock.calls.length).toBeGreaterThan(count);
    controller.controlRestored();
    expect(requests).toHaveLength(1);
    const paused={...playing,snapshotRevision:5,timeline:{...s.timeline,sequence:3}};
    await controller.acceptSnapshot(paused); // broadcast may update state but cannot clear recovery.
    expect(controller.synchronizationStatus().status).toBe('held');
    expect(await controller.acceptSnapshotResponse({protocolVersion:2,requestId:'wrong',snapshot:paused})).toBe(false);
    expect(await controller.acceptSnapshotResponse({protocolVersion:2,requestId:requests[0].requestId,snapshot:paused})).toBe(true);
    expect(controller.synchronizationStatus().status).toBe('healthy');
    expect(adapter.play).toHaveBeenCalledTimes(2);
    controller.dispose();
  });
  it('retains a locally verified source on a higher-generation rejoin, but re-reports evidence',async()=>{
    const {controller,adapter,s,match,reports}=fixture();
    await controller.loadLocal(new Blob(['abc']));await controller.acceptSnapshot(match('exact'));await controller.authorizePlayback();
    const reconnect={...s,snapshotRevision:4,participants:[{...s.participants[0],connectionGeneration:3}]};
    expect(controller.admit({...admission,connectionGeneration:3},reconnect)).toBe(true);
    expect(adapter.load).toHaveBeenCalledOnce();
    expect(reports.at(-1)).toMatchObject({type:'local-identity',connectionGeneration:3,reportSequence:1});
    controller.dispose();
  });
});

it('managed clock gates preparation until three correlated samples are available',async()=>{
  vi.useFakeTimers();
  let now=100;
  const {adapter}=fakeAdapter(),pings:RoomClockPingV2[]=[];
  const controller=new RoomPlaybackController({transport:{sourceReport:()=>{},observation:()=>{},clockPing:p=>pings.push(p)},monotonic:()=>now,hashFile:async()=>identity.digest});
  try {
    controller.attach(adapter);
    const s=snapshot();
    controller.admit(admission,s);
    await controller.loadLocal(new Blob(['abc']));
    await controller.acceptSnapshot({...s,snapshotRevision:3,participants:[{...s.participants[0],sourceMatch:{sourceRevision:1,status:'exact'}}]});
    expect(adapter.prepare).not.toHaveBeenCalled();
    const offset=100000;
    for(let i=0;i<3;i++){
      const ping=pings.at(-1)!;
      now=ping.sentAtClientMs+40;
      expect(controller.acceptClockPong({...ping,receivedAtServerMs:offset+ping.sentAtClientMs+20,sentAtServerMs:offset+ping.sentAtClientMs+20})).toBe(true);
      if(i<2) {now=ping.sentAtClientMs+1000;controller.tick();expect(adapter.prepare).not.toHaveBeenCalled();}
    }
    await Promise.resolve();await Promise.resolve();
    expect(adapter.prepare).toHaveBeenCalledWith(12);
    expect(controller.synchronizationStatus().status).toBe('healthy');
    const pauses=adapter.pause.mock.calls.length;
    now+=5000;controller.tick(); // Simulate browser suspension, without network reconnect.
    expect(controller.synchronizationStatus().status).toBe('held');
    expect(adapter.pause.mock.calls.length).toBeGreaterThan(pauses);
  } finally {controller.dispose();}
});
