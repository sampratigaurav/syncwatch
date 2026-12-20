import { localFileIdentity } from '../localFileIdentity';
import { LOCAL_IDENTITY_ALGORITHM, type LocalMediaIdentity } from '../../../../shared/roomProtocol';
const hashCache=new WeakMap<Blob,string>();
/** A selected Blob is immutable; reuse its digest without re-reading movie-sized files. */
export async function cachedIdentity(file:Blob,current:()=>boolean):Promise<string|null> {
  if (!current()) return null;
  const cached=hashCache.get(file);
  if (cached) return cached;
  const digest=await localFileIdentity(file,current);
  if (digest && current()) hashCache.set(file,digest);
  return current()?digest:null;
}
function durationOf(file:Blob,signal:AbortSignal):Promise<number> {
  return new Promise((resolve,reject)=>{
    const video=document.createElement('video'),url=URL.createObjectURL(file);
    const finish=(duration?:number)=>{
      clearTimeout(timer);signal.removeEventListener('abort',abort);
      video.onloadedmetadata=null;video.onerror=null;
      video.removeAttribute('src');video.load();URL.revokeObjectURL(url);
      if (duration) resolve(duration);else reject(new Error('Could not read video metadata.'));
    };
    const abort=()=>finish();
    const timer=setTimeout(abort,15000);
    if (signal.aborted) {abort();return;}
    signal.addEventListener('abort',abort,{once:true});
    video.preload='metadata';
    video.onloadedmetadata=()=>finish(video.videoWidth>0&&Number.isFinite(video.duration)&&video.duration>0?video.duration:undefined);
    video.onerror=abort;video.src=url;
  });
}
export async function inspectLocalFile(file:File,signal:AbortSignal):Promise<{identity:LocalMediaIdentity;durationSeconds:number;title:string}> {
  if (!file.size || signal.aborted) throw new Error('No video selected.');
  const durationSeconds=await durationOf(file,signal);
  const digest=await cachedIdentity(file,()=>!signal.aborted);
  if (!digest) throw new Error('Video selection cancelled.');
  return {identity:{algorithm:LOCAL_IDENTITY_ALGORITHM,digest,byteLength:file.size},durationSeconds,title:file.name.trim().slice(0,255)||'Local video'};
}
