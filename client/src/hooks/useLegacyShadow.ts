import { useEffect, useState } from 'react';
import { EVENTS } from '../../../shared/socketEvents';
import type { PlaybackEvent } from '../../../shared/types';
import { useRoomStore } from '../store/roomStore';
import { socket } from './useSocket';
import { LegacyShadow } from '../lib/player/legacyShadow';
import type { RoomPlaybackController } from '../lib/player/RoomPlaybackController';

const enabled=import.meta.env.VITE_SYNCWATCH_ROOM_V2_SHADOW==='true';
export function useLegacyShadow(controller:RoomPlaybackController,roomId:string|null,source:string|null){
  const [summary,setSummary]=useState<ReturnType<LegacyShadow['summary']>|null>(null);
  useEffect(()=>{
    if(!enabled)return;
    const shadow=new LegacyShadow();
    const receive=(event:PlaybackEvent)=>{
      const state=useRoomStore.getState();
      if(event.action!=='sync_check'){shadow.resetAnchor();return;}
      if(state.role==='viewer'&&Date.now()-state.lastActionAt>=8000)shadow.anchorAt(event.currentTime,state.latencyMs,performance.now());
    };
    socket.on(EVENTS.PLAYBACK_BROADCAST,receive);
    const timer=setInterval(()=>{
      const state=useRoomStore.getState();
      if(state.role==='viewer'&&Date.now()-state.lastActionAt>=8000)shadow.sample(controller.observe(),state.playback?.playbackRate||1,performance.now());
      else shadow.resetAnchor();
      setSummary(shadow.summary());
    },1000);
    return()=>{clearInterval(timer);socket.off(EVENTS.PLAYBACK_BROADCAST,receive);};
  },[controller,roomId,source]);
  return enabled?summary:null;
}
