import { ROOM_SYNC_TIMING } from '../../../../shared/roomProtocol';
import type { PlayerReading } from './PlayerAdapter';

/** Local diagnostic only: compare the v1 host estimate with strict-rate v2's drift threshold.
 * No media methods, socket writes, storage or telemetry. Not a server-clock measurement. */
export class LegacyShadow {
  private anchor:{position:number;received:number}|null=null;
  private errors:number[]=[];
  private adjusted=0;
  private consecutive=0;
  private holds=0;
  resetAnchor(){this.anchor=null;this.consecutive=0;}
  anchorAt(position:number,latencyMs:number,now:number){
    if(Number.isFinite(position)&&Number.isFinite(latencyMs))this.anchor={position:position+Math.max(0,latencyMs)/2000,received:now};
  }
  sample(reading:PlayerReading|null,targetRate:number,now:number){
    const a=this.anchor;
    if(!a||!reading||reading.state!=='playing'||reading.seeking||now<a.received||now-a.received>10000){this.consecutive=0;return;}
    const error=Math.abs(a.position+(now-a.received)/1000*targetRate-reading.positionSeconds);
    if(!Number.isFinite(error))return;
    if(this.errors.length>=300){this.errors=[];this.adjusted=0;this.holds=0;this.consecutive=0;}
    this.errors.push(error);
    if(Math.abs(reading.rate-targetRate)>0.005)this.adjusted++;
    this.consecutive=error>ROOM_SYNC_TIMING.driftToleranceSeconds?this.consecutive+1:0;
    if(this.consecutive===2)this.holds++;
  }
  summary(){
    const sorted=[...this.errors].sort((a,b)=>a-b);
    const percentile=(p:number)=>sorted.length?sorted[Math.ceil(sorted.length*p)-1]:null;
    return {samples:sorted.length,p50:percentile(.5),p95:percentile(.95),adjusted:this.adjusted,wouldHold:this.holds};
  }
}
