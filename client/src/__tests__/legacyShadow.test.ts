import { describe,it,expect } from 'vitest';
import { LegacyShadow } from '../lib/player/legacyShadow';
import type { PlayerReading } from '../lib/player/PlayerAdapter';
const reading:PlayerReading={state:'playing',positionSeconds:10,durationSeconds:100,rate:1.05,seeking:false,readyState:4,buffered:[],seekable:[],lastFrame:null,observedAtClientMs:0};
describe('read-only legacy shadow',()=>{
  it('counts strict drift and legacy rate deviations but ignores stale anchors',()=>{
    const shadow=new LegacyShadow();
    shadow.anchorAt(11,0,1000);
    shadow.sample(reading,1,1000);
    shadow.sample(reading,1,2000);
    shadow.sample(reading,1,12000);
    expect(shadow.summary()).toEqual({samples:2,p50:1,p95:2,adjusted:2,wouldHold:1});
    shadow.resetAnchor();shadow.sample(reading,1,3000);
    expect(shadow.summary().samples).toBe(2);
    expect(reading.rate).toBe(1.05);
  });
});
