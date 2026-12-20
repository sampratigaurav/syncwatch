import {describe,it,expect} from 'vitest';
import {RoomClock} from '../lib/player/RoomClock';
import type {RoomSnapshotRequestV2} from '../../../shared/roomProtocol';
const scope:RoomSnapshotRequestV2={protocolVersion:2,roomId:'room',roomEpoch:'epoch',connectionGeneration:3};
describe('monotonic server clock',()=>{
  it('requires multiple round trips, subtracts server work, estimates epoch without local wall clock',()=>{
    let now=100;
    const clock=new RoomClock(()=>now),offset=1700000000000;
    for(let i=0;i<3;i++){
      const ping=clock.ping(scope);
      const receivedAtServerMs=offset+now+20;
      now+=60;
      expect(clock.accept({...ping,receivedAtServerMs,sentAtServerMs:receivedAtServerMs+20})).toBe(true);
      if(i<2) expect(clock.estimate()).toBeNull();
      now+=100;
    }
    expect(clock.estimate()).toMatchObject({serverNowMs:offset+now,networkRttMs:40,uncertaintyMs:20,samples:3});
    now+=5000;expect(clock.estimate()).toBeNull();
  });
  it('rejects wrong room, replay, mismatched echo, impossible RTT and stale generation',()=>{
    let now=100;const clock=new RoomClock(()=>now);
    const ping=clock.ping(scope);now+=50;
    const pong={...ping,receivedAtServerMs:1000,sentAtServerMs:1010};
    expect(clock.accept({...pong,connectionGeneration:2})).toBe(false);
    expect(clock.accept({...pong,roomEpoch:'wrong'})).toBe(false);
    expect(clock.accept({...pong,sentAtClientMs:1})).toBe(false);
    expect(clock.accept(pong)).toBe(true);expect(clock.accept(pong)).toBe(false);
    const impossible=clock.ping(scope);now+=20;
    expect(clock.accept({...impossible,receivedAtServerMs:1000,sentAtServerMs:1050})).toBe(false);
    clock.reset();expect(clock.estimate()).toBeNull();
  });
  it('rejects highly uncertain samples and re-calibrates after a clock jump',()=>{
    let now=100;const clock=new RoomClock(()=>now);
    const probe=(offset:number,rtt:number)=>{
      const ping=clock.ping(scope);const receivedAtServerMs=offset+now+rtt/2;
      now+=rtt;clock.accept({...ping,receivedAtServerMs,sentAtServerMs:receivedAtServerMs});
    };
    for(let i=0;i<3;i++) probe(1000000,800);
    expect(clock.estimate()).toBeNull();
    clock.reset();for(let i=0;i<3;i++) probe(1000000,40);
    expect(clock.estimate()?.uncertaintyMs).toBe(20);
    probe(1002000,40);expect(clock.estimate()).toBeNull();
  });
});
