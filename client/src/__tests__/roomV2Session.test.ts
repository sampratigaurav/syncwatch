import { afterEach, describe, expect, it, vi } from 'vitest';
import { ROOM_V2_EVENTS as E } from '../../../shared/socketEvents';
import type { RoomSnapshotV2,RoomCommandV2,RoomJoinV2 } from '../../../shared/roomProtocol';
import { RoomV2Session } from '../lib/roomV2/RoomV2Session';
import { RoomPlaybackController } from '../lib/player/RoomPlaybackController';
import { forgetCredential,readCredential } from '../lib/roomV2/credentials';

class FakeSocket {
  connected=false;active=true;
  io={on:vi.fn(),off:vi.fn()};
  listeners=new Map<string,(p?:unknown)=>void>();
  sent:{event:string;payload:unknown}[]=[];
  on(event:string,fn:(p?:unknown)=>void){this.listeners.set(event,fn);}
  off(event:string){this.listeners.delete(event);}
  connect(){this.connected=true;this.receive('connect');}
  disconnect(){this.connected=false;this.receive('disconnect');}
  emit(event:string,payload:unknown){this.sent.push({event,payload});}
  receive(event:string,payload?:unknown){this.listeners.get(event)?.(payload);}
  last<T>(event:string){return this.sent.filter(x=>x.event===event).at(-1)?.payload as T;}
}
const roomId='v2-abcdefghijklmnop';
const snapshot=(revision=1,generation=1):RoomSnapshotV2=>({
  protocolVersion:2,roomId,roomEpoch:'epoch',snapshotRevision:revision,sourceRevision:0,item:null,
  timeline:{state:'paused',hold:null,sequence:0,positionSeconds:0,effectiveAtServerMs:1000,rate:1},
  hostParticipantId:'host',controlPolicy:'host_only',controllerIds:[],
  participants:[{participantId:'host',nickname:'Host',role:'host',connection:'connected',connectionGeneration:generation,admission:'admitted',sourceMatch:{status:'unselected',sourceRevision:0},readyPosition:{status:'not-ready'},playPermission:'unknown',observedPlayback:null}],
});
const sessions:RoomV2Session[]=[];
function fixture(){
  forgetCredential(roomId);
  const socket=new FakeSocket();
  const session=new RoomV2Session(roomId,socket as unknown as NonNullable<ConstructorParameters<typeof RoomV2Session>[1]>,transport=>new RoomPlaybackController({transport,serverNow:()=>1000}));
  sessions.push(session);
  session.activate();session.join('Host','1234');
  const join=(revision=1,generation=1,requestId=socket.last<RoomJoinV2>(E.JOIN).requestId)=>socket.receive(E.JOIN_RESULT,{protocolVersion:2,status:'admitted',requestId,participantId:'host',connectionGeneration:generation,resumeToken:String(generation).repeat(43),snapshot:snapshot(revision,generation)});
  return {session,socket,join};
}
afterEach(()=>{sessions.splice(0).forEach(s=>s.deactivate());forgetCredential(roomId);vi.useRealTimers();});
describe('experimental room transport',()=>{
  it('correlates admission, saves only private token and waits for canonical snapshot after acknowledgement',()=>{
    const {session,socket,join}=fixture();
    join(1,1,'wrong');expect(session.getState().status).toBe('joining');
    join();expect(session.getState().status).toBe('admitted');
    expect(readCredential(roomId)?.resumeToken).toBe('1'.repeat(43));
    expect(session.command({type:'pause'})).toBe(true);
    expect(session.command({type:'seek',positionSeconds:5})).toBe(false);
    const cmd=socket.last<RoomCommandV2>(E.COMMAND);
    socket.receive(E.COMMAND_ACK,{protocolVersion:2,roomId,roomEpoch:'epoch',commandId:cmd.commandId,result:{status:'accepted',snapshotRevision:2,sourceRevision:0,timelineSequence:0}});
    expect(session.getState().pending).toBe(true);
    socket.receive(E.SNAPSHOT,snapshot(2));
    expect(session.getState().pending).toBe(false);
    expect(session.getState().snapshot?.snapshotRevision).toBe(2);
    expect(socket.sent.every(x=>x.event.startsWith('room:v2:'))).toBe(true);
  });
  it('retries the same command once, never sends queued commands on a lost connection, rotates credential on rejoin',async()=>{
    vi.useFakeTimers();
    const {session,socket,join}=fixture();join();
    session.command({type:'pause'});
    const cmd=socket.last<RoomCommandV2>(E.COMMAND);
    await vi.advanceTimersByTimeAsync(3001);
    expect(socket.last(E.COMMAND)).toEqual(cmd);
    expect(socket.sent.filter(x=>x.event===E.COMMAND)).toHaveLength(2);
    socket.disconnect();
    expect(session.getState().pending).toBe(false);
    expect(session.command({type:'pause'})).toBe(false);
    await vi.advanceTimersByTimeAsync(6000);
    expect(socket.sent.filter(x=>x.event===E.COMMAND)).toHaveLength(2);
    socket.connect();
    expect(socket.last<RoomJoinV2>(E.JOIN).resumeToken).toBe('1'.repeat(43));
    join(3,2);
    expect(readCredential(roomId)?.resumeToken).toBe('2'.repeat(43));
    socket.receive(E.SNAPSHOT,snapshot(2,1));
    expect(session.getState().snapshot?.snapshotRevision).toBe(3);
    expect(session.getState().status).toBe('admitted');
  });
});
