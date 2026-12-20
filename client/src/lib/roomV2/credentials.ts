import { SERVER_URL } from '../config';
import { isRoomV2Enabled } from '../../../../shared/roomV2Config';

export const ROOM_V2_ENABLED = isRoomV2Enabled(import.meta.env.VITE_SYNCWATCH_ROOM_V2_ENABLED);
export const V2_ROOM_PATH = '/experimental/watch';
export const validRoomId = (id:string) => /^v2-[A-Za-z0-9_-]{16,100}$/.test(id);
export const validNickname = (name:string) => name.trim().length>0 && name.length<=50;
export const validPin = (pin:string) => /^[A-Za-z0-9]{4,8}$/.test(pin);
const validToken = (token:unknown):token is string => typeof token==='string' && /^[A-Za-z0-9_-]{32,256}$/.test(token);
const validParticipant = (value:unknown):value is string => typeof value==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
export interface RoomCredential {nickname:string; participantId:string; resumeToken:string;}
const memory=new Map<string,RoomCredential>();
const key=(id:string)=>'syncwatch:v2:session:'+id;
export function readCredential(id:string):RoomCredential|null {
  if (!validRoomId(id)) return null;
  const cached=memory.get(id);
  if (cached) return cached;
  try {
    const raw=sessionStorage.getItem(key(id));
    if (!raw) return null;
    const value=JSON.parse(raw) as Partial<RoomCredential>;
    if (typeof value.nickname==='string' && validNickname(value.nickname) && validParticipant(value.participantId) && validToken(value.resumeToken)) {
      return {nickname:value.nickname,participantId:value.participantId,resumeToken:value.resumeToken};
    }
  } catch { /* private browsing may prevent storage; in-memory reconnect still works */ }
  return null;
}
export function writeCredential(id:string,credential:RoomCredential) {
  if (!validRoomId(id)) return;
  memory.set(id,credential);
  try {sessionStorage.setItem(key(id),JSON.stringify(credential));} catch { /* memory fallback */ }
}
export function forgetCredential(id:string) {
  memory.delete(id);
  try {sessionStorage.removeItem(key(id));} catch { /* memory fallback */ }
}
export async function createExperimentalRoom(nickname:string,pin:string,signal?:AbortSignal):Promise<string> {
  if (!validNickname(nickname) || (pin && !validPin(pin))) throw new Error('Check your nickname and PIN.');
  const response=await fetch(SERVER_URL+'/api/v2/rooms',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({nickname:nickname.trim(),...(pin?{pin}:{})}),signal,
  });
  if (!response.ok) throw new Error(response.status===429?'Too many requests. Try again later.':'Experimental rooms are unavailable on this server.');
  const data=await response.json() as {protocolVersion?:unknown;roomId?:unknown;participantId?:unknown;resumeToken?:unknown};
  if (data.protocolVersion!==2 || typeof data.roomId!=='string' || !validRoomId(data.roomId) ||
      !validParticipant(data.participantId) || !validToken(data.resumeToken)) throw new Error('Unexpected room creation response.');
  writeCredential(data.roomId,{nickname:nickname.trim(),participantId:data.participantId,resumeToken:data.resumeToken});
  return data.roomId;
}
