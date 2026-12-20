import { io, type Socket } from 'socket.io-client';
import { SERVER_URL } from '../config';
import { ROOM_V2_EVENTS as E, type RoomV2ClientEvents, type RoomV2ServerEvents } from '../../../../shared/socketEvents';
import { isNewerRoomSnapshot, type RoomSnapshotV2, type RoomCommandActionV2, type RoomCommandV2, type RoomJoinV2, type RoomSnapshotRequestV2 } from '../../../../shared/roomProtocol';
import { isRoomJoinResultV2, isRoomSnapshotV2, isRoomCommandAckV2, isRoomSnapshotResponseV2 } from '../../../../shared/roomProtocolValidation';
import { RoomPlaybackController, type PlaybackTransport } from '../player/RoomPlaybackController';
import { cachedIdentity, inspectLocalFile } from './inspectLocalFile';
import { readCredential, writeCredential, validRoomId, validNickname, validPin, type RoomCredential } from './credentials';
type RoomSocket = Socket<RoomV2ServerEvents,RoomV2ClientEvents>;
type SessionStatus = 'idle'|'joining'|'admitted'|'reconnecting'|'failed';
export interface SessionState {
  status:SessionStatus; snapshot:RoomSnapshotV2|null; participantId:string|null;
  pending:boolean; fileBusy:boolean; message:string|null;
}
interface PendingCommand {command:RoomCommandV2; retry:number; ackRevision:number|null; ackSource:number|null; file?:File}
const id=()=>crypto.randomUUID();
const initial:SessionState={status:'idle',snapshot:null,participantId:null,pending:false,fileBusy:false,message:null};
export const mayControl=(s:RoomSnapshotV2,pid:string|null)=>!!pid &&
  s.participants.some(p=>p.participantId===pid&&p.connection==='connected') &&
  (s.hostParticipantId===pid||s.controlPolicy==='everyone'||(s.controlPolicy==='selected'&&s.controllerIds.includes(pid)));

/** Socket.IO is only a transport. The controller is the single v2 media writer.
 * No legacy socket, Zustand room store, or optimistic HTML media controls.
 */
export class RoomV2Session {
  readonly controller:RoomPlaybackController;
  private readonly socket:RoomSocket;
  private readonly roomId:string;
  private state:SessionState=initial;
  private listeners=new Set<()=>void>();
  private active=false;
  private credential:RoomCredential|null;
  private nickname='';
  private pin='';
  private joinRequest:RoomJoinV2|null=null;
  private joinTimer:ReturnType<typeof setTimeout>|null=null;
  private commandTimer:ReturnType<typeof setTimeout>|null=null;
  private pending:PendingCommand|null=null;
  private inspection:AbortController|null=null;
  private generation:number|null=null;
  private epoch:string|null=null;

  constructor(roomId:string,socket?:RoomSocket,controllerFactory=(transport:PlaybackTransport)=>new RoomPlaybackController({transport,hashFile:cachedIdentity})) {
    if(!validRoomId(roomId)) throw new Error('Invalid experimental room ID');
    this.roomId=roomId;
    this.credential=readCredential(roomId);
    this.socket=socket??io(SERVER_URL+'/room-v2',{autoConnect:false,forceNew:true,reconnectionAttempts:5,timeout:10000});
    this.controller=controllerFactory({
      sourceReport:report=>{if(this.canEmit(report))this.socket.emit(E.SOURCE_REPORT,report);},
      observation:report=>{if(this.canEmit(report))this.socket.emit(E.OBSERVATION,report);},
      clockPing:ping=>{if(this.canEmit(ping))this.socket.emit(E.CLOCK_PING,ping);},
      snapshotRequest:request=>{if(this.canEmit(request))this.socket.emit(E.SNAPSHOT_REQUEST,request);},
    });
  }

  getState=()=>this.state;
  subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
  private update(patch:Partial<SessionState>){this.state={...this.state,...patch};this.listeners.forEach(fn=>fn());}
  private canEmit(scope:RoomSnapshotRequestV2) {
    return this.active&&this.socket.connected&&this.generation!==null&&scope.roomId===this.roomId&&scope.roomEpoch===this.epoch&&scope.connectionGeneration===this.generation;
  }
  activate(){
    if(this.active)return;
    this.active=true;
    this.socket.on('connect',this.onConnect);
    this.socket.on('disconnect',this.onDisconnect);
    this.socket.on('connect_error',this.onConnectError);
    this.socket.io.on('reconnect_failed',this.onReconnectFailed);
    this.socket.on(E.JOIN_RESULT,this.onJoin);
    this.socket.on(E.SNAPSHOT,this.onSnapshot);
    this.socket.on(E.SNAPSHOT_RESPONSE,this.onSnapshotResponse);
    this.socket.on(E.CLOCK_PONG,this.onPong);
    this.socket.on(E.COMMAND_ACK,this.onAck);
    if(this.credential)this.join(this.credential.nickname,'');
  }
  deactivate(){
    if(!this.active)return;
    this.active=false;this.clearJoin();this.clearPending();this.cancelInspection();
    this.generation=null;this.epoch=null;this.pin='';
    this.controller.disconnect();
    this.socket.off('connect',this.onConnect);
    this.socket.off('disconnect',this.onDisconnect);
    this.socket.off('connect_error',this.onConnectError);
    this.socket.io.off('reconnect_failed',this.onReconnectFailed);
    this.socket.off(E.JOIN_RESULT,this.onJoin);
    this.socket.off(E.SNAPSHOT,this.onSnapshot);
    this.socket.off(E.SNAPSHOT_RESPONSE,this.onSnapshotResponse);
    this.socket.off(E.CLOCK_PONG,this.onPong);
    this.socket.off(E.COMMAND_ACK,this.onAck);
    this.socket.disconnect();
    this.update({...initial});
  }
  join(nickname:string,pin:string){
    if(!this.active||this.joinRequest||this.generation!==null||!validNickname(nickname)||(pin&&!validPin(pin)))return false;
    this.nickname=this.credential?.nickname??nickname.trim();this.pin=this.credential?'':pin;
    this.update({status:'joining',message:null});
    if(this.socket.connected)this.sendJoin();else this.socket.connect();
    return true;
  }
  retry(){return this.join(this.nickname||this.credential?.nickname||'',this.pin);}
  private onConnect=()=>{if(this.active&&this.nickname)this.sendJoin();};
  private clearJoin(){if(this.joinTimer!==null)clearTimeout(this.joinTimer);this.joinTimer=null;this.joinRequest=null;}
  private sendJoin(){
    if(!this.active||!this.socket.connected||this.joinRequest)return;
    const request:RoomJoinV2={protocolVersion:2,requestId:id(),roomId:this.roomId,nickname:this.nickname,
      ...(this.credential?{resumeToken:this.credential.resumeToken}:this.pin?{pin:this.pin}:{})};
    this.joinRequest=request;
    this.update({status:this.state.snapshot?'reconnecting':'joining',message:null});
    this.joinTimer=setTimeout(()=>{
      this.clearJoin();this.socket.disconnect();
      this.update({status:'failed',message:'Admission was not confirmed. Retry; a lost rotating-token response may require a new room.'});
    },10000);
    this.socket.emit(E.JOIN,request);
  }
  private onDisconnect=()=>{
    if(!this.active)return;
    this.clearJoin();this.clearPending();this.cancelInspection();
    this.generation=null;this.controller.controlLost();
    this.update({status:this.socket.active?'reconnecting':'failed',message:'Connection lost. Waiting to rejoin.'});
  };
  private onConnectError=()=>{
    if(this.active)this.update({status:!this.socket.active?'failed':this.state.snapshot?'reconnecting':'joining',message:'Unable to connect to the experimental server.'});
  };
  private onReconnectFailed=()=>{
    if(this.active)this.update({status:'failed',message:'Reconnect failed. Retry when the connection returns.'});
  };
  private onJoin=(payload:unknown)=>{
    if(!this.active||!this.socket.connected||!this.joinRequest||!isRoomJoinResultV2(payload)||payload.requestId!==this.joinRequest.requestId)return;
    this.clearJoin();
    if(payload.status==='rejected'){
      this.update({status:'failed',message:payload.reason==='invalid-resume-token'?'Your private resume token is no longer valid. Create a new room or explicitly join from another tab.':payload.reason.replaceAll('-',' ')});
      this.generation=null;
      this.controller.controlLost();
      return;
    }
    const s=payload.snapshot;
    if(s.roomId!==this.roomId||(this.credential&&payload.participantId!==this.credential.participantId)||
        (this.epoch&&s.roomEpoch!==this.epoch)) {
      this.socket.disconnect();this.update({status:'failed',message:'Room identity changed. Rejoin was refused.'});return;
    }
    this.generation=payload.connectionGeneration;this.epoch=s.roomEpoch;
    if(!this.controller.admit({roomId:this.roomId,roomEpoch:s.roomEpoch,participantId:payload.participantId,connectionGeneration:payload.connectionGeneration},s)){
      this.generation=null;this.socket.disconnect();this.update({status:'failed',message:'Admission failed validation.'});return;
    }
    this.credential={nickname:this.nickname,participantId:payload.participantId,resumeToken:payload.resumeToken};
    writeCredential(this.roomId,this.credential);
    this.pin='';
    this.update({status:'admitted',snapshot:s,participantId:payload.participantId,message:null});
  };
  private validSnapshot(value:unknown):value is RoomSnapshotV2 {
    if(!isRoomSnapshotV2(value)||!this.active||this.generation===null||value.roomId!==this.roomId||value.roomEpoch!==this.epoch)return false;
    const self=value.participants.find(p=>p.participantId===this.credential?.participantId);
    if(!self||self.connectionGeneration!==this.generation||self.connection!=='connected'){
      if(this.state.snapshot&&isNewerRoomSnapshot(this.state.snapshot,value)){
        this.controller.disconnect();this.generation=null;this.socket.disconnect();
        this.update({status:'failed',message:'This connection was replaced by a newer session.'});
      }
      return false;
    }
    return true;
  }
  private onSnapshot=(value:unknown)=>{
    if(!this.validSnapshot(value)||!this.state.snapshot||!isNewerRoomSnapshot(this.state.snapshot,value))return;
    // acceptSnapshot updates canonical state synchronously before waiting for decode.
    void this.controller.acceptSnapshot(value);
    this.update({snapshot:value});
    this.completeCommand();
  };
  private onSnapshotResponse=(payload:unknown)=>{
    if(!isRoomSnapshotResponseV2(payload)||!this.validSnapshot(payload.snapshot))return;
    const accepted=this.controller.acceptSnapshotResponse(payload);
    const update=()=>{
      if(this.controller.currentSnapshot()!==payload.snapshot||!this.validSnapshot(payload.snapshot))return;
      if(this.state.snapshot&&isNewerRoomSnapshot(this.state.snapshot,payload.snapshot)){
        this.update({snapshot:payload.snapshot});this.completeCommand();
      }
    };
    update();void accepted.then(ok=>{if(ok)update();});
  };
  private onPong=(payload:unknown)=>{if(this.active&&this.generation!==null)this.controller.acceptClockPong(payload);};
  private scope():RoomSnapshotRequestV2|null{
    return this.generation!==null&&this.epoch?{protocolVersion:2,roomId:this.roomId,roomEpoch:this.epoch,connectionGeneration:this.generation}:null;
  }
  command(action:RoomCommandActionV2,file?:File):boolean {
    const s=this.state.snapshot,scope=this.scope();
    if(!s||!scope||!this.canEmit(scope)||this.pending||!mayControl(s,this.state.participantId))return false;
    const command:RoomCommandV2={...scope,commandId:id(),sourceRevision:s.sourceRevision,expectedTimelineSequence:s.timeline.sequence,action};
    this.pending={command,retry:0,ackRevision:null,ackSource:null,file};
    this.update({pending:true,message:null});
    this.socket.emit(E.COMMAND,command);this.armCommandTimer();return true;
  }
  private armCommandTimer(){
    if(this.commandTimer!==null)clearTimeout(this.commandTimer);
    this.commandTimer=setTimeout(()=>{
      const pending=this.pending;
      if(!pending)return;
      if(!this.canEmit(pending.command)){this.clearPending();return;}
      if(pending.retry===0&&pending.ackRevision===null){
        pending.retry++;this.socket.emit(E.COMMAND,pending.command);this.armCommandTimer();return;
      }
      this.clearPending();this.update({message:'Command confirmation timed out. Checking current room state.'});
      const scope=this.scope();if(scope&&this.canEmit(scope))this.socket.emit(E.SNAPSHOT_REQUEST,scope);
    },3000);
  }
  private clearPending(){
    if(this.commandTimer!==null)clearTimeout(this.commandTimer);
    this.commandTimer=null;this.pending=null;if(this.state.pending)this.update({pending:false});
  }
  private onAck=(payload:unknown)=>{
    const p=this.pending;
    if(!p||!this.canEmit(p.command)||!isRoomCommandAckV2(payload)||payload.roomId!==this.roomId||payload.roomEpoch!==this.epoch||payload.commandId!==p.command.commandId)return;
    if(payload.result.status==='rejected'){
      this.clearPending();this.update({message:'Command rejected: '+payload.result.reason.replaceAll('-',' ')});
      const scope=this.scope();if(scope&&this.canEmit(scope))this.socket.emit(E.SNAPSHOT_REQUEST,scope);
      return;
    }
    p.ackRevision=payload.result.snapshotRevision;p.ackSource=payload.result.sourceRevision;
    this.completeCommand();
  };
  private completeCommand(){
    const p=this.pending,s=this.state.snapshot;
    if(!p||!s||p.ackRevision===null||s.snapshotRevision<p.ackRevision)return;
    const file=p.file,action=p.command.action;
    this.clearPending();
    if(file&&action.type==='select-local-item'){
      if(s.sourceRevision===p.ackSource&&s.item?.identity.digest===action.identity.digest&&s.item.identity.byteLength===action.identity.byteLength)void this.loadLocal(file);
      else this.update({message:'The room source changed before your file could be loaded.'});
    }
  }
  private cancelInspection(){this.inspection?.abort();this.inspection=null;if(this.state.fileBusy)this.update({fileBusy:false});}
  async selectForRoom(file:File){
    if(this.state.fileBusy||this.pending||this.state.status!=='admitted'||!this.state.snapshot||!mayControl(this.state.snapshot,this.state.participantId))return;
    const original=this.state.snapshot.sourceRevision,scope=this.scope(),abort=new AbortController();
    this.inspection=abort;this.update({fileBusy:true,message:'Checking local video…'});
    try{
      const item=await inspectLocalFile(file,abort.signal);
      if(abort.signal.aborted||!scope||!this.canEmit(scope))return;
      if(this.state.snapshot?.sourceRevision!==original){this.update({message:'Room source changed. Choose the file again.'});return;}
      this.inspection=null;this.update({fileBusy:false});
      if(!this.command({type:'select-local-item',...item},file))this.update({message:'Room changed while checking your video. Try again.'});
    }catch{if(!abort.signal.aborted)this.update({message:'This video could not be inspected. Try a supported local MP4.'});}
    finally{if(this.inspection===abort){this.inspection=null;this.update({fileBusy:false});}}
  }
  async loadLocal(file:File){
    if(this.state.fileBusy||this.state.status!=='admitted'||!this.state.snapshot?.item)return;
    const scope=this.scope();
    this.update({fileBusy:true,message:'Checking local video…'});
    const result=await this.controller.loadLocal(file);
    if(!scope||!this.canEmit(scope))return;
    this.update({fileBusy:false,message:result.status==='ok'?null:result.status==='cancelled'?'Video selection was superseded.':'Video could not be loaded.'});
  }
  async enablePlayback(){
    if(this.state.status!=='admitted')return;
    const result=await this.controller.authorizePlayback();
    if(this.state.status==='admitted')this.update({message:result.status==='ok'?null:result.status==='blocked'?'Browser blocked playback. Tap again to enable.':'Video is not prepared yet. Try again.'});
  }
  confirmSameEdit(){if(this.state.status==='admitted')return this.controller.confirmSameEdit();return false;}
}
