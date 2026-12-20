import { useCallback,useEffect,useState,useSyncExternalStore } from 'react';
import { Link,useNavigate,useParams } from 'react-router-dom';
import { ArrowLeft,Check,Copy,Film,LoaderCircle,Pause,Play,ShieldCheck,Users,Volume2,WifiOff } from 'lucide-react';
import { HtmlVideoAdapter } from '../lib/player/HtmlVideoAdapter';
import { createExperimentalRoom,validRoomId,validNickname,validPin,V2_ROOM_PATH } from '../lib/roomV2/credentials';
import { RoomV2Session,mayControl } from '../lib/roomV2/RoomV2Session';

const panel='rounded-2xl bg-zinc-900 border border-zinc-800 p-5';
const primary='rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-40 disabled:cursor-not-allowed px-4 py-3 font-semibold text-white transition-colors';
const secondary='rounded-xl bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 disabled:cursor-not-allowed px-4 py-2.5 text-sm font-medium text-zinc-100 transition-colors';
const field='w-full rounded-xl bg-zinc-950 border border-zinc-700 text-white px-4 py-3 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent';
const formatTime=(seconds:number)=>{
  const total=Math.max(0,Math.floor(seconds||0));
  const h=Math.floor(total/3600),m=Math.floor(total/60)%60,s=total%60;
  return (h?h+':':'')+(h?String(m).padStart(2,'0'):m)+':'+String(s).padStart(2,'0');
};
const holdText:Record<string,string>={
  'source-not-ready':'Preparing the requested position','buffering':'Waiting for playable video','autoplay-blocked':'Waiting for playback permission',
  'connection-lost':'Waiting for a connection','source-changing':'Changing video','drift':'Realigning playback','clock-uncertain':'Synchronizing clocks',
};
function BetaHeader(){
  return <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4 mb-6">
    <Link to="/" className="flex items-center gap-2 text-zinc-300 hover:text-white"><ArrowLeft size={18}/> SyncWatch</Link>
    <span className="rounded-full border border-teal-500/30 bg-teal-500/10 px-3 py-1 text-xs font-medium text-teal-300">Experimental · Local video</span>
  </header>;
}
export function ExperimentalLobby(){
  const navigate=useNavigate();
  const [nickname,setNickname]=useState(''),[pin,setPin]=useState(''),[room,setRoom]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const create=async()=>{
    if(busy)return;
    setBusy(true);setMessage('');
    try{navigate(V2_ROOM_PATH+'/'+await createExperimentalRoom(nickname,pin));}
    catch(error){setMessage(error instanceof Error?error.message:'Could not create room.');}
    finally{setBusy(false);}
  };
  const join=()=>{
    const trimmed=room.trim();
    let code=trimmed;
    try{const url=new URL(trimmed);code=url.pathname.split('/').filter(Boolean).at(-1)??'';}catch{/* room ID */}
    if(!validRoomId(code)){setMessage('Enter a valid experimental room ID or invite link.');return;}
    navigate(V2_ROOM_PATH+'/'+code);
  };
  return <main className="min-h-screen bg-zinc-950 text-white px-5 py-8"><div className="max-w-4xl mx-auto"><BetaHeader/>
    <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">Try synchronized playback</h1>
    <p className="text-zinc-400 mt-3 max-w-2xl">Test the new room engine with a friend. Each person needs a playable local copy of the same video. Voice chat and subtitles are still available in regular rooms, not this experiment.</p>
    <div className="grid md:grid-cols-2 gap-4 mt-8">
      <form className={panel+' space-y-4'} onSubmit={e=>{e.preventDefault();void create();}}>
        <h2 className="font-semibold text-xl flex items-center gap-2"><Film size={20}/> Create room</h2>
        <label className="block text-sm text-zinc-300">Nickname<input className={field+' mt-2'} maxLength={50} value={nickname} onChange={e=>setNickname(e.target.value)} required/></label>
        <label className="block text-sm text-zinc-300">Optional PIN (4–8 letters or numbers)<input className={field+' mt-2'} type="password" autoComplete="off" maxLength={8} value={pin} onChange={e=>setPin(e.target.value)}/></label>
        <button className={primary+' w-full'} disabled={busy||!validNickname(nickname)||(!!pin&&!validPin(pin))}>{busy?'Creating…':'Create experimental room'}</button>
      </form>
      <form className={panel+' space-y-4'} onSubmit={e=>{e.preventDefault();join();}}>
        <h2 className="font-semibold text-xl flex items-center gap-2"><Users size={20}/> Join friends</h2>
        <label className="block text-sm text-zinc-300">Room ID or invite link<input className={field+' mt-2'} value={room} onChange={e=>setRoom(e.target.value)} required/></label>
        <button className={secondary+' w-full'} disabled={!room.trim()}>Join experimental room</button>
      </form>
    </div>
    {message&&<p role="alert" className="mt-4 text-amber-300">{message}</p>}
  </div></main>;
}

export default function ExperimentalWatch(){
  const {roomId=''}=useParams();
  if(!validRoomId(roomId))return <main className="min-h-screen bg-zinc-950 text-white p-8"><BetaHeader/><p>Invalid experimental room ID.</p><Link to={V2_ROOM_PATH} className="text-teal-400">Back to experimental rooms</Link></main>;
  return <ExperimentalRoom key={roomId} roomId={roomId}/>;
}

function ExperimentalRoom({roomId}:{roomId:string}){
  const [session]=useState(()=>new RoomV2Session(roomId));
  const state=useSyncExternalStore(session.subscribe,session.getState,session.getState);
  const [nickname,setNickname]=useState(''),[pin,setPin]=useState(''),[copied,setCopied]=useState(false);
  const [reading,setReading]=useState(()=>session.controller.observe()),[sync,setSync]=useState(()=>session.controller.synchronizationStatus());
  const [seekDraft,setSeekDraft]=useState<{value:string;revision:number;sequence:number}|null>(null),[volume,setVolume]=useState(1);
  const videoRef=useCallback((element:HTMLVideoElement|null)=>{
    session.controller.attach(element?new HtmlVideoAdapter(element,'authoritative'):null);
  },[session]);
  useEffect(()=>{
    session.activate();
    const timer=setInterval(()=>{setReading(session.controller.observe());setSync(session.controller.synchronizationStatus());},250);
    return()=>{clearInterval(timer);session.deactivate();};
  },[session]);
  const snapshot=state.snapshot,self=snapshot?.participants.find(p=>p.participantId===state.participantId);
  const connected=state.status==='admitted',canControl=!!snapshot&&connected&&mayControl(snapshot,state.participantId);
  const isHost=snapshot?.hostParticipantId===state.participantId&&!!self;
  const matching=self?.sourceMatch.status==='exact'||self?.sourceMatch.status==='confirmed';
  const playing=snapshot?.timeline.state==='playing',holding=snapshot?.timeline.state==='holding';
  const busy=state.pending||state.fileBusy;
  const seek=seekDraft&&seekDraft.revision===snapshot?.sourceRevision&&seekDraft.sequence===snapshot?.timeline.sequence?seekDraft.value:'';
  const position=reading?.positionSeconds??snapshot?.timeline.positionSeconds??0,duration=snapshot?.item?.durationSeconds??0;
  const copy=async()=>{
    try{await navigator.clipboard.writeText(window.location.origin+V2_ROOM_PATH+'/'+roomId);setCopied(true);}
    catch{setCopied(false);}
  };
  // Volume is a local preference, not a timeline write.
  const changeVolume=(value:number)=>{setVolume(value);const video=document.getElementById('v2-video');if(video instanceof HTMLVideoElement)video.volume=value;};
  const isWaiting=sync.status!=='healthy'||holding;
  return <main className="min-h-screen bg-zinc-950 text-white px-4 py-6 sm:px-8"><div className="max-w-7xl mx-auto"><BetaHeader/>
    {!snapshot&&<section className={panel+' max-w-md mx-auto mt-12 space-y-4'}>
      <h1 className="text-2xl font-bold">Join watch room</h1>
      <p className="text-sm text-zinc-400 break-all">{roomId}</p>
      <form className="space-y-4" onSubmit={e=>{e.preventDefault();session.join(nickname,pin);}}>
        <label className="block text-sm text-zinc-300">Nickname<input required className={field+' mt-2'} value={nickname} maxLength={50} onChange={e=>setNickname(e.target.value)}/></label>
        <label className="block text-sm text-zinc-300">PIN (if required)<input type="password" className={field+' mt-2'} value={pin} maxLength={8} onChange={e=>setPin(e.target.value)}/></label>
        <button className={primary+' w-full'} disabled={state.status==='joining'||!validNickname(nickname)||(!!pin&&!validPin(pin))}>{state.status==='joining'?'Connecting…':'Join room'}</button>
        {state.status==='failed'&&<button type="button" className={secondary+' w-full'} onClick={()=>session.retry()}>Retry saved session</button>}
      </form>
      {state.message&&<p role="alert" className="text-sm text-amber-300">{state.message}</p>}
    </section>}
    {/* Always keep the same element mounted, including through admission and source changes. */}
    <div className={snapshot?'grid lg:grid-cols-[minmax(0,1fr)_320px] gap-5':'hidden'}>
      <section className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0"><h1 className="text-xl font-bold truncate">{snapshot?.item?.title??'Choose a video'}</h1><p className="text-sm text-zinc-400">Local media · No video upload</p></div>
          <button className={secondary+' flex items-center gap-2'} onClick={()=>void copy()}>{copied?<Check size={16}/>:<Copy size={16}/>} {copied?'Copied':'Copy invite'}</button>
        </div>
        <div className="aspect-video bg-black rounded-xl overflow-hidden relative border border-zinc-800">
          <video id="v2-video" ref={videoRef} playsInline preload="auto" controls={false} disablePictureInPicture className="w-full h-full object-contain"/>
          {!snapshot?.item&&<div className="absolute inset-0 flex flex-col items-center justify-center text-zinc-500"><Film size={44}/><p className="mt-3">Waiting for a room video</p></div>}
          {snapshot?.item&&!matching&&<div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 text-center px-4"><Film size={35} className="text-teal-400"/><p className="mt-3 font-medium">Choose your local copy</p><p className="text-sm text-zinc-400 mt-1">Your file stays on this device.</p></div>}
        </div>
        <div className={panel+' space-y-4'}>
          <div className="flex items-center gap-3 flex-wrap">
            <button className={primary+' flex items-center gap-2'} disabled={!canControl||busy||!snapshot?.item} onClick={()=>session.command({type:playing||holding?'pause':'play'})}>
              {playing||holding?<Pause size={19}/>:<Play size={19}/>} {playing||holding?'Pause':'Play together'}
            </button>
            <button className={secondary} disabled={!connected||!matching||self?.readyPosition.status!=='ready'||playing||busy} onClick={()=>void session.enablePlayback()}>{self?.playPermission==='granted'?'Playback enabled':'Enable playback'}</button>
            <div className="text-sm text-zinc-400 ml-auto tabular-nums">{formatTime(position)} / {formatTime(duration)}</div>
          </div>
          <div className="flex gap-2 items-center">
            <input aria-label="Seek position in seconds" type="range" min={0} max={duration||1} step={0.1} value={seek||Math.min(position,duration)} disabled={!canControl||busy||!duration}
              onChange={e=>{if(snapshot)setSeekDraft({value:e.target.value,revision:snapshot.sourceRevision,sequence:snapshot.timeline.sequence});}} className="w-full accent-teal-500"/>
            <button className={secondary} disabled={!canControl||busy||seek===''} onClick={()=>{if(session.command({type:'seek',positionSeconds:Number(seek)}))setSeekDraft(null);}}>Seek</button>
          </div>
          <div className="flex items-center flex-wrap gap-3 text-sm">
            <label className="flex items-center gap-2 text-zinc-400"><Volume2 size={18}/><input aria-label="Local volume" type="range" min="0" max="1" step=".05" value={volume} onChange={e=>changeVolume(Number(e.target.value))} className="w-24 accent-teal-500"/></label>
            <label className="flex items-center gap-2 text-zinc-300">Speed<select className="bg-zinc-800 rounded-lg p-2" value={snapshot?.timeline.rate??1} disabled={!canControl||busy||!snapshot?.item} onChange={e=>session.command({type:'set-rate',rate:Number(e.target.value)})}>{[.5,.75,1,1.25,1.5,2].map(r=><option key={r} value={r}>{r}×</option>)}</select></label>
          </div>
        </div>
        <div role="status" className={panel+' flex items-start gap-3 '+(isWaiting?'border-amber-500/40':'border-teal-500/30')}>
          {isWaiting?<LoaderCircle className="animate-spin text-amber-400 shrink-0" size={21}/>:<ShieldCheck className="text-teal-400 shrink-0" size={21}/>}
          <div><p className="font-medium">{!connected?'Connection interrupted':sync.status==='uncertain'?'Synchronizing room clock':sync.reason?holdText[sync.reason]??'Waiting for synchronization':'Room synchronized'}</p>
            <p className="text-sm text-zinc-400">{sync.waitingParticipants.length?'Waiting for '+sync.waitingParticipants.map(p=>p.nickname).join(', '):sync.uncertaintyMs!==null?'Estimated clock uncertainty: '+Math.round(sync.uncertaintyMs)+' ms':'Preparing synchronization'}</p>
          </div>
          {state.status==='failed'&&<button className={secondary+' ml-auto'} onClick={()=>session.retry()}><WifiOff size={17}/> Retry</button>}
        </div>
        {state.message&&<p role="status" className="text-sm text-amber-300">{state.message}</p>}
      </section>
      <aside className="space-y-4">
        <section className={panel+' space-y-3'}>
          <h2 className="font-semibold">Video source</h2>
          {canControl&&<label className={primary+' block text-center cursor-pointer'+(busy?' opacity-40':'')}> {snapshot?.item?'Change room video':'Select room video'}<input aria-label="Select room video" className="sr-only" type="file" accept="video/*,.mkv" disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void session.selectForRoom(file);}}/></label>}
          {snapshot?.item&&<label className={secondary+' block text-center cursor-pointer'+(busy?' opacity-40':'')}>Choose my local copy<input aria-label="Choose my local copy" type="file" className="sr-only" accept="video/*,.mkv" disabled={!connected||busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void session.loadLocal(file);}}/></label>}
          {self?.sourceMatch.status==='uncertain'&&<div className="text-sm text-amber-300 space-y-2"><p>Different file identity, similar duration. Only confirm if you have verified this is the same edit.</p><button className={secondary+' w-full'} onClick={()=>session.confirmSameEdit()}>Confirm same edit</button></div>}
          {canControl&&snapshot?.item&&<button className={secondary+' w-full'} disabled={busy} onClick={()=>session.command({type:'clear-item'})}>Clear room video</button>}
          <p className="text-xs text-zinc-400">{state.fileBusy?'Checking local media…':self?.sourceMatch.status?.replaceAll('-',' ')??'No video selected'}</p>
        </section>
        <section className={panel+' space-y-4'}>
          <h2 className="font-semibold flex gap-2 items-center"><Users size={19}/> People ({snapshot?.participants.length??0})</h2>
          {snapshot?.participants.map(p=><div key={p.participantId} className="flex items-center gap-2">
            <span className={'h-2.5 w-2.5 rounded-full shrink-0 '+(p.connection==='connected'?'bg-teal-400':'bg-zinc-600')}/>
            <div className="flex-1 min-w-0"><p className="truncate text-sm">{p.nickname}{p.participantId===state.participantId?' (you)':''}</p>
            <p className="text-xs text-zinc-400">{p.role} · {p.connection!=='connected'?p.connection:p.readyPosition.status==='ready'&&p.playPermission==='granted'?'ready':p.sourceMatch.status}</p></div>
            {isHost&&p.role!=='host'&&p.connection==='connected'&&<button className="text-xs text-teal-300 hover:underline disabled:opacity-40" disabled={!connected||busy} onClick={()=>session.command({type:'transfer-host',participantId:p.participantId})}>Make host</button>}
          </div>)}
          {isHost&&<label className="block text-sm text-zinc-400">Playback control<select className={field+' mt-2'} value={snapshot?.controlPolicy==='everyone'?'everyone':'host_only'} disabled={!connected||busy} onChange={e=>session.command({type:'set-control-policy',policy:e.target.value==='everyone'?'everyone':'host_only',controllerIds:[]})}><option value="host_only">Host only</option><option value="everyone">Everyone</option></select></label>}
        </section>
        <p className="text-xs text-zinc-500 leading-relaxed">Experimental playback only. Chat, voice, subtitles and other regular-room features have not been migrated. Leaving keeps your private resume session in this tab until the room expires.</p>
        <Link to={V2_ROOM_PATH} className={secondary+' block text-center'}>Leave room</Link>
      </aside>
    </div>
  </div></main>;
}
