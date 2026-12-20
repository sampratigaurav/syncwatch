import type { RoomClockPingV2, RoomSnapshotRequestV2 } from '../../../../shared/roomProtocol';
import { isRoomClockPongV2 } from '../../../../shared/roomProtocolValidation';

const MAX_AGE_MS = 4000;
const MAX_RTT_MS = 2000;
const MAX_UNCERTAINTY_MS = 350;
type Sample = {offset:number; networkRtt:number; at:number};
export interface ClockEstimate { serverNowMs:number; uncertaintyMs:number; networkRttMs:number; samples:number }

/** NTP-style four timestamps, using monotonic client time (not Date.now).
 * Low-RTT samples reduce queueing bias; uncertainty is an estimate, not proof of symmetric paths.
 */
export class RoomClock {
  private pending = new Map<string,RoomClockPingV2>();
  private samples: Sample[] = [];
  private serial = 0;
  private readonly monotonic: () => number;
  constructor(monotonic = () => performance.now()) { this.monotonic = monotonic; }
  reset() { this.pending.clear(); this.samples=[]; }
  ping(scope:RoomSnapshotRequestV2):RoomClockPingV2 {
    const now = this.monotonic();
    for (const [key,ping] of this.pending) if (now-ping.sentAtClientMs>MAX_RTT_MS) this.pending.delete(key);
    const ping = {...scope,pingId:'clock-'+(++this.serial),sentAtClientMs:now};
    this.pending.set(ping.pingId,ping);
    return ping;
  }
  accept(payload:unknown):boolean {
    if (!isRoomClockPongV2(payload)) return false;
    const ping = this.pending.get(payload.pingId);
    if (!ping || payload.roomId!==ping.roomId || payload.roomEpoch!==ping.roomEpoch || payload.connectionGeneration!==ping.connectionGeneration ||
      payload.sentAtClientMs!==ping.sentAtClientMs) return false;
    this.pending.delete(payload.pingId);
    const now=this.monotonic();
    const elapsed=now-ping.sentAtClientMs, serverWork=payload.sentAtServerMs-payload.receivedAtServerMs;
    const networkRtt=elapsed-serverWork;
    if (elapsed<0 || elapsed>MAX_RTT_MS || networkRtt< -2) return false;
    const offset=(payload.receivedAtServerMs-ping.sentAtClientMs+payload.sentAtServerMs-now)/2;
    const previous=this.estimate();
    // A substantial offset change may mean server clock/node change, or sleep.
    if (previous && Math.abs(previous.serverNowMs-now-offset)>500) this.samples=[];
    this.samples.push({offset,networkRtt:Math.max(0,networkRtt),at:now});
    this.samples=this.samples.filter(s=>now-s.at<=MAX_AGE_MS).slice(-12);
    return true;
  }
  estimate():ClockEstimate|null {
    const now=this.monotonic();
    const best=this.samples.filter(s=>now>=s.at&&now-s.at<=MAX_AGE_MS).sort((a,b)=>a.networkRtt-b.networkRtt).slice(0,5);
    if (best.length<3) return null;
    const offsets=best.map(s=>s.offset).sort((a,b)=>a-b);
    const offset=offsets[Math.floor(offsets.length/2)];
    const uncertainty=Math.max(...best.map(s=>s.networkRtt/2+Math.abs(s.offset-offset)));
    if (uncertainty>MAX_UNCERTAINTY_MS) return null;
    return {serverNowMs:now+offset,uncertaintyMs:uncertainty,networkRttMs:best[0].networkRtt,samples:best.length};
  }
}
