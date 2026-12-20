import { isNewerRoomSnapshot, LOCAL_IDENTITY_ALGORITHM, ROOM_SYNC_TIMING as T, timelinePositionAt } from '../../../../shared/roomProtocol';
import type { LocalMediaIdentity, PlaybackPermission, RoomObservationV2, RoomSnapshotV2, SourceReportV2, RoomClockPingV2, RoomSnapshotRequestV2 } from '../../../../shared/roomProtocol';
import { isRoomSnapshotV2, isRoomSnapshotResponseV2 } from '../../../../shared/roomProtocolValidation';
import { RoomClock } from './RoomClock';
import { localFileIdentity } from '../localFileIdentity';
import type { PlayerAdapter, PlayerReading, PlayerResult } from './PlayerAdapter';

type Admission = {roomId:string; roomEpoch:string; participantId:string; connectionGeneration:number};
export interface PlaybackTransport {
  sourceReport(report: SourceReportV2): void;
  observation(observation: RoomObservationV2): void;
  clockPing?(ping:RoomClockPingV2):void;
  snapshotRequest?(request:RoomSnapshotRequestV2):void;
}
type SourceEvidence = {identity:LocalMediaIdentity; durationSeconds:number};
type Report = SourceReportV2 extends infer R ? R extends SourceReportV2 ? Omit<R,'protocolVersion'|'roomId'|'roomEpoch'|'connectionGeneration'|'sourceRevision'|'reportSequence'> : never : never;
const sameIdentity = (a: LocalMediaIdentity,b: LocalMediaIdentity) =>
  a.algorithm === b.algorithm && a.digest === b.digest && a.byteLength === b.byteLength;
const cancelled = (): PlayerResult => ({status:'cancelled'});

/**
 * One controller per room, independent of the lifetime of a video element.
 * No legacy event or socket writes. Without an explicit v2 transport it is
 * strictly observation-only. The room lifecycle owns the voice/chat session.
 */
export class RoomPlaybackController {
  private adapter: PlayerAdapter | null = null;
  private unsubscribe: (() => void) | null = null;
  private reading: PlayerReading | null = null;
  private transport: PlaybackTransport | undefined;
  private admission: Admission | null = null;
  private snapshot: RoomSnapshotV2 | null = null;
  private sourceOperation = 0;
  private timelineOperation = 0;
  private evidence: SourceEvidence | null = null;
  private confirmationRevision: number | null = null;
  private permission: PlaybackPermission = 'unknown';
  private loading = false;
  private authorizing = false;
  private reconciling = false;
  private prepared: {sourceRevision:number; timelineSequence:number; positionSeconds:number} | null = null;
  private reportSequence = 0;
  private observationSequence = 0;
  private lastObservationKey = '';
  private lastTimelineKey = '';
  private readonly serverNow: () => number;
  private readonly clock:RoomClock;
  private readonly monotonic:()=>number;
  private readonly managedClock:boolean;
  private sampler:ReturnType<typeof setInterval>|null=null;
  private startingOperation:number|null=null;
  private startTimer:ReturnType<typeof setTimeout>|null=null;
  private lastPing=-Infinity;
  private lastSample=-Infinity;
  private lastTick=-Infinity;
  private uncertaintySince:number|null=null;
  private controlConnected=true;
  private awaitingSnapshot=false;
  private lastRequest=-Infinity;
  private recoveryRequest:string|null=null;
  private requestSerial=0;
  private syncIssue:'drift'|'clock-uncertain'|undefined;
  private driftSamples=0;
  private readonly hashFile: typeof localFileIdentity;

  constructor(options?: {transport:PlaybackTransport; serverNow?:()=>number; monotonic?:()=>number; hashFile?:typeof localFileIdentity}) {
    this.transport = options?.transport;
    this.monotonic=options?.monotonic ?? (()=>performance.now());
    this.clock=new RoomClock(this.monotonic);
    this.managedClock=!!options?.transport && !options.serverNow;
    this.serverNow = options?.serverNow ?? (()=>this.clock.estimate()?.serverNowMs ?? NaN);
    this.hashFile = options?.hashFile ?? localFileIdentity;
  }

  /** Replacing a player does not replace this controller or room admission. */
  attach(adapter: PlayerAdapter | null) {
    if (adapter === this.adapter) return;
    this.invalidateLocal();
    this.unsubscribe?.();
    this.adapter?.dispose();
    this.adapter = adapter;
    this.reading = adapter?.observe() ?? null;
    this.unsubscribe = adapter?.subscribe(reading => {
      this.reading = reading;
      if (!this.loading && !this.authorizing && !this.reconciling) this.publishObservation();
    }) ?? null;
    if (this.transport && this.admission && this.snapshot?.item) {
      this.report({type:'cleared'});
      this.publishObservation();
    }
  }

  currentSnapshot(): Readonly<RoomSnapshotV2>|null { return this.snapshot; }

  observe(): PlayerReading | null { return this.adapter?.observe() ?? this.reading; }

  /** A join result must already have been validated and correlated to its request. */
  admit(admission: Admission, snapshot: RoomSnapshotV2): boolean {
    if (!this.transport || !this.validSession(admission,snapshot)) return false;
    if (this.admission && (this.admission.roomId !== admission.roomId || this.admission.roomEpoch !== admission.roomEpoch ||
      this.admission.participantId !== admission.participantId || admission.connectionGeneration <= this.admission.connectionGeneration)) return false;
    const retain = this.admission && this.snapshot?.sourceRevision===snapshot.sourceRevision &&
      this.snapshot.item?.itemId===snapshot.item?.itemId && this.evidence && this.adapter;
    const evidence = retain ? this.evidence : null;
    const permission = retain ? this.permission : 'unknown';
    this.invalidateLocal();
    this.admission = null; this.snapshot = null;
    if (retain) this.adapter?.pause(); else this.adapter?.clear();
    this.admission = {...admission};
    this.snapshot = snapshot;
    this.reportSequence = 0; this.observationSequence = 0;
    this.controlConnected=true; this.awaitingSnapshot=false; this.recoveryRequest=null; this.clock.reset();
    this.uncertaintySince=this.managedClock ? this.monotonic() : null;
    this.lastPing=this.lastSample=this.lastTick=this.lastRequest=-Infinity;
    this.evidence=evidence; this.permission=permission;
    if (evidence) this.report({type:'local-identity',...evidence});
    this.startSampler();
    return true;
  }

  private validSession(admission: Admission, snapshot: unknown): snapshot is RoomSnapshotV2 {
    return isRoomSnapshotV2(snapshot) && snapshot.roomId === admission.roomId && snapshot.roomEpoch === admission.roomEpoch &&
      snapshot.participants.some(p=>p.participantId===admission.participantId && p.connectionGeneration===admission.connectionGeneration && p.connection==='connected');
  }

  /** Only canonical snapshots drive playback. ACKs and observations never do. */
  async acceptSnapshot(incoming: unknown): Promise<boolean> {
    return this.applySnapshot(incoming,false);
  }

  async acceptSnapshotResponse(payload:unknown):Promise<boolean> {
    if (!isRoomSnapshotResponseV2(payload) || !this.awaitingSnapshot || payload.requestId!==this.recoveryRequest) return false;
    return this.applySnapshot(payload.snapshot,true);
  }

  private async applySnapshot(incoming:unknown, correlated:boolean):Promise<boolean> {
    if (!this.admission || !this.snapshot || !this.transport || !isRoomSnapshotV2(incoming) ||
      !(isNewerRoomSnapshot(this.snapshot,incoming) || (correlated && this.awaitingSnapshot && incoming.roomId===this.snapshot.roomId &&
        incoming.roomEpoch===this.snapshot.roomEpoch && incoming.snapshotRevision===this.snapshot.snapshotRevision &&
        incoming.sourceRevision===this.snapshot.sourceRevision && incoming.timeline.sequence===this.snapshot.timeline.sequence))) return false;
    if (!this.validSession(this.admission,incoming)) {
      // Revoked generation: locally stop; never send as the superseded session.
      this.disconnect();
      return false;
    }
    if (!this.controlConnected) return false;
    const recovered = correlated && this.awaitingSnapshot && Number.isFinite(this.serverNow());
    if (recovered) {
      this.awaitingSnapshot=false; this.recoveryRequest=null; this.uncertaintySince=null; this.syncIssue=undefined;
      this.lastTimelineKey='';
    }
    const changed = incoming.sourceRevision !== this.snapshot.sourceRevision;
    const timelineChanged = incoming.timeline.sequence !== this.snapshot.timeline.sequence;
    if (timelineChanged) {
      this.cancelStart(); this.driftSamples=0;
      if (this.syncIssue==='drift') this.syncIssue=undefined;
    }
    this.snapshot = incoming;
    if (changed) {
      this.invalidateLocal();
      this.adapter?.clear();
      this.publishObservation();
      return true;
    }
    if (this.loading || !this.clockUsable()) return true;
    if (this.authorizing) {
      if (!timelineChanged && this.matched()) return true;
      this.timelineOperation++;
      this.authorizing = false;
      this.adapter?.pause();
    }
    await this.reconcile();
    return true;
  }

  /** Report actual identity and browser duration; never transfer the selected file. */
  async loadLocal(file: Blob): Promise<PlayerResult> {
    if (!this.transport || !this.admission || !this.snapshot?.item || !this.adapter) return {status:'unsupported'};
    const adapter = this.adapter;
    this.invalidateLocal();
    const generation = this.sourceOperation;
    const current = () => generation === this.sourceOperation && adapter === this.adapter;
    this.loading = true;
    this.report({type:'checking'});
    try {
      const loaded = await adapter.load({kind:'local-file',file});
      if (!current()) return cancelled();
      if (loaded.status !== 'ok') {
        this.loading = false; adapter.clear(); this.report({type:'unsupported'}); this.publishObservation(); return loaded;
      }
      const digest = await this.hashFile(file,current);
      if (!current()) return cancelled();
      if (!digest) { this.loading = false; return cancelled(); }
      const durationSeconds = adapter.observe().durationSeconds;
      if (!durationSeconds || !/^[a-f0-9]{64}$/.test(digest) || /^0+$/.test(digest)) {
        this.loading = false; adapter.clear(); this.report({type:'unsupported'}); this.publishObservation(); return {status:'unsupported'};
      }
      this.evidence = {identity:{algorithm:LOCAL_IDENTITY_ALGORITHM,digest,byteLength:file.size},durationSeconds};
      this.loading = false;
      this.report({type:'local-identity',...this.evidence});
      return {status:'ok'};
    } catch {
      if (!current()) return cancelled();
      this.loading = false; adapter.clear(); this.report({type:'unsupported'}); this.publishObservation(); return {status:'error'};
    }
  }

  confirmSameEdit(): boolean {
    const s = this.snapshot;
    if (!this.evidence || !s?.item || this.self()?.sourceMatch.status !== 'uncertain') return false;
    this.confirmationRevision = s.snapshotRevision;
    this.report({type:'confirm-same-edit',...this.evidence,confirmedHostIdentity:s.item.identity});
    return true;
  }

  /** Explicit user gesture only. Probe the real player, then return to the held position.
   * A browser may still block a later play; that is reported rather than assumed granted.
   */
  async authorizePlayback(): Promise<PlayerResult> {
    if (!this.adapter || !this.matched() || !this.snapshot || this.snapshot.timeline.state==='playing' || !this.prepared || this.authorizing || this.reconciling || !this.clockUsable()) return {status:'unsupported'};
    const adapter = this.adapter;
    const operation = ++this.timelineOperation;
    this.lastTimelineKey = '';
    this.authorizing = true;
    const result = await adapter.play();
    if (operation !== this.timelineOperation || adapter !== this.adapter) return cancelled();
    adapter.pause();
    this.authorizing = false;
    this.permission = result.status === 'ok' ? 'granted' : result.status === 'blocked' ? 'blocked' : 'unknown';
    this.prepared = null;
    await this.reconcile();
    return result;
  }

  /** Explicit retry/scheduled execution entry point for the SW-11 coordinator.
   * Repeated presence snapshots alone must never trigger retries.
   */
  async reconcileCurrent(): Promise<boolean> {
    if (!this.admission || !this.snapshot || !this.matched() || this.loading || this.authorizing || this.reconciling || !this.clockUsable()) return false;
    this.lastTimelineKey = '';
    await this.reconcile();
    return true;
  }

  private self() { return this.snapshot?.participants.find(p=>p.participantId===this.admission?.participantId); }
  private matched() {
    const s = this.snapshot;
    const status = this.self()?.sourceMatch.status;
    if (!s?.item || !this.evidence) return false;
    return (status==='exact' && sameIdentity(this.evidence.identity,s.item.identity)) ||
      (status==='confirmed' && this.confirmationRevision!==null && s.snapshotRevision>this.confirmationRevision);
  }

  private async reconcile() {
    const s = this.snapshot, adapter = this.adapter;
    if (!s || !adapter || !this.admission || !this.clockUsable()) return;
    const matched = this.matched();
    // Presence and observation revisions do not repeatedly seek or interrupt playback.
    const key = [s.sourceRevision,s.timeline.sequence,matched,this.permission].join(':');
    if (this.lastTimelineKey === key) return;
    this.lastTimelineKey = key;
    this.cancelStart();
    const operation = ++this.timelineOperation;
    const current = () => operation === this.timelineOperation && adapter===this.adapter;
    this.prepared = null;
    this.reconciling = true;
    try {
      if (!matched || !s.item) {
        adapter.pause(); this.publishObservation(); return;
      }
      const target = Math.min(timelinePositionAt(s.timeline,this.serverNow(),s.item.durationSeconds),adapter.observe().durationSeconds ?? 0);
      if (adapter.setRate(s.timeline.rate).status !== 'ok') {
        adapter.pause(); this.publishObservation(); return;
      }
      const prepared = await adapter.prepare(target);
      if (!current() || !this.clockUsable()) return;
      if (prepared.status !== 'ok') { this.publishObservation(); return; }
      // Never advertise an unplayable target even if it was clamped to local duration.
      if (Math.abs(target-timelinePositionAt(s.timeline,this.serverNow(),s.item.durationSeconds))<=0.75) {
        this.prepared = {sourceRevision:s.sourceRevision,timelineSequence:s.timeline.sequence,positionSeconds:target};
      }
      if (s.timeline.state==='playing' && this.permission==='granted' && this.prepared) {
        if (s.timeline.effectiveAtServerMs>this.serverNow()) this.armStart(operation);
        else await this.executeStart(operation);
      }
      this.publishObservation();
    } finally { if (current()) this.reconciling = false; }
  }

  private scope():RoomSnapshotRequestV2|null {
    const a=this.admission;
    return a ? {protocolVersion:2,roomId:a.roomId,roomEpoch:a.roomEpoch,connectionGeneration:a.connectionGeneration} : null;
  }

  private clockUsable() { return this.controlConnected && !this.awaitingSnapshot && Number.isFinite(this.serverNow()); }

  private cancelStart() {
    if (this.startTimer!==null) clearTimeout(this.startTimer);
    this.startTimer=null;
  }

  private armStart(operation:number) {
    this.cancelStart();
    const s=this.snapshot;
    if (!s || !this.clockUsable() || operation!==this.timelineOperation || s.timeline.state!=='playing') return;
    const delay=Math.max(0,s.timeline.effectiveAtServerMs-this.serverNow());
    this.startTimer=setTimeout(()=>{
      this.startTimer=null;
      if (operation!==this.timelineOperation || !this.clockUsable()) return;
      if (s.timeline.effectiveAtServerMs>this.serverNow()) this.armStart(operation);
      else void this.executeStart(operation);
    },Math.min(delay,1500));
  }

  private async executeStart(operation:number) {
    const s=this.snapshot, adapter=this.adapter;
    if (!s?.item || !adapter || operation!==this.timelineOperation || !this.clockUsable() ||
        s.timeline.state!=='playing' || this.permission!=='granted' || !this.matched()) return;
    const target=timelinePositionAt(s.timeline,this.serverNow(),s.item.durationSeconds);
    const reading=adapter.observe();
    if (reading.seeking || reading.readyState<3 || Math.abs(reading.positionSeconds-target)>T.driftToleranceSeconds) {
      this.prepared=null; this.syncIssue='drift'; adapter.pause(); this.publishObservation(true); return;
    }
    this.startingOperation=operation;
    const result=await adapter.play();
    if(this.startingOperation===operation)this.startingOperation=null;
    if (operation!==this.timelineOperation || adapter!==this.adapter || !this.clockUsable()) return;
    if (result.status==='blocked') this.permission='blocked';
    else if (result.status!=='ok') this.permission='unknown';
    this.publishObservation();
  }

  /** Transport invokes these methods on loss, restore, and validated pong receipt. */
  controlLost() {
    if (!this.controlConnected) return;
    this.controlConnected=false; this.awaitingSnapshot=true; this.recoveryRequest=null;
    this.clock.reset(); this.uncertaintySince=this.monotonic();
    this.cancelStart();
    if(this.startingOperation!==null||this.authorizing){this.startingOperation=null;this.timelineOperation++;this.reconciling=false;this.authorizing=false;this.adapter?.pause();}
  }
  controlRestored() {
    if (this.controlConnected) return;
    this.controlConnected=true; this.awaitingSnapshot=true;
    this.clock.reset(); this.lastPing=this.lastRequest=-Infinity;
    if (this.syncIssue==='clock-uncertain') this.publishObservation(true);
    this.tick();
  }
  acceptClockPong(payload:unknown):boolean {
    if (!this.controlConnected || !this.clock.accept(payload)) return false;
    this.tick();
    return true;
  }

  synchronizationStatus() {
    return {status:!this.clockUsable() ? (this.uncertaintySince!==null && this.monotonic()-this.uncertaintySince>=T.controlGraceMs ? 'held' : 'uncertain') :
      this.snapshot?.timeline.state==='holding' ? 'held' : 'healthy',
      waitingFor:this.snapshot?.timeline.hold?.waitingFor ?? [],
      waitingParticipants:this.snapshot?.participants.filter(p=>this.snapshot?.timeline.hold?.waitingFor.includes(p.participantId)).map(p=>({participantId:p.participantId,nickname:p.nickname})) ?? [],reason:this.snapshot?.timeline.hold?.reason ?? this.syncIssue ?? null,
      uncertaintyMs:this.clock.estimate()?.uncertaintyMs ?? null} as const;
  }

  private startSampler() {
    if (!this.managedClock || this.sampler!==null) return;
    this.sampler=setInterval(()=>this.tick(),250);
    this.tick();
  }

  private holdIfUncertain(now:number) {
    if (this.uncertaintySince!==null && now-this.uncertaintySince>=T.controlGraceMs && this.syncIssue!=='clock-uncertain') {
      this.syncIssue='clock-uncertain'; this.prepared=null;
      this.timelineOperation++; this.reconciling=false; this.authorizing=false; this.lastTimelineKey='';
      this.adapter?.pause(); this.publishObservation(true);
    }
  }

  /** Monotonic sampler; SW-12 supplies transport callbacks and exposes this status. */
  tick() {
    const scope=this.scope();
    if (!scope || !this.snapshot || !this.transport) return;
    const now=this.monotonic();
    if (this.managedClock && now-this.lastTick>4000 && Number.isFinite(this.lastTick)) {
      this.clock.reset(); this.awaitingSnapshot=true; this.recoveryRequest=null; this.uncertaintySince=now-T.controlGraceMs;
    }
    this.lastTick=now;
    if (this.managedClock && this.controlConnected && now-this.lastPing>=1000) {
      this.lastPing=now; this.transport.clockPing?.(this.clock.ping(scope));
    }
    if (!this.controlConnected || !Number.isFinite(this.serverNow())) {
      if (this.uncertaintySince===null) { this.uncertaintySince=now; this.awaitingSnapshot=true; }
      this.cancelStart();
      this.holdIfUncertain(now);
      return;
    }
    if (this.awaitingSnapshot) {
      this.holdIfUncertain(now);
      if (now-this.lastRequest>=2000) {
        this.lastRequest=now;
        this.recoveryRequest='recovery-'+(++this.requestSerial);
        this.transport.snapshotRequest?.({...scope,requestId:this.recoveryRequest});
      }
      return;
    }
    if (this.startTimer!==null && this.snapshot.timeline.state==='playing') this.armStart(this.timelineOperation);
    if (this.uncertaintySince!==null) {
      this.uncertaintySince=null; this.syncIssue=undefined; this.lastTimelineKey='';
      void this.reconcileCurrent();
    }
    if (now-this.lastSample<T.observationIntervalMs) return;
    this.lastSample=now;
    const s=this.snapshot, reading=this.observe();
    if (s.item && s.timeline.state==='playing' && reading?.state==='playing' &&
        this.serverNow()>=s.timeline.effectiveAtServerMs+T.startGraceMs) {
      const drift=Math.abs(reading.positionSeconds-timelinePositionAt(s.timeline,this.serverNow(),s.item.durationSeconds));
      const threshold=T.driftToleranceSeconds+(this.clock.estimate()?.uncertaintyMs ?? 0)/1000*s.timeline.rate;
      this.driftSamples=drift>threshold ? this.driftSamples+1 : 0;
      if (this.driftSamples>=2) {
        this.syncIssue='drift'; this.prepared=null; this.adapter?.pause();
      }
    } else this.driftSamples=0;
    this.publishObservation(true);
    if (s.timeline.state!=='playing' && !this.prepared && this.matched() && !this.reconciling && !this.authorizing && !this.loading) void this.reconcileCurrent();
  }

  /** SW-11 can call this on its sampling cadence; duplicate state is suppressed. */
  publishObservation(force=false): boolean {
    const s = this.snapshot, a = this.admission;
    if (!s || !a || !this.transport || !this.controlConnected) return false;
    const reading = this.observe();
    const positionSeconds = s.item && this.evidence ? Math.min(s.item.durationSeconds,reading?.positionSeconds ?? 0) : 0;
    const ready = this.clockUsable() && !this.syncIssue && this.prepared && this.matched() && reading && !reading.seeking && (reading.readyState>=3 || (reading.readyState>=2 && reading.positionSeconds===reading.durationSeconds)) &&
      Math.abs(reading.positionSeconds-this.prepared.positionSeconds)<=0.75 && reading.state!=='error' && reading.state!=='buffering' &&
      Math.abs(this.prepared.positionSeconds-timelinePositionAt(s.timeline,this.serverNow(),s.item?.durationSeconds))<=0.75 ? this.prepared : null;
    const state = s.item && this.evidence ? reading?.state ?? 'idle' : 'idle';
    const key = JSON.stringify([s.sourceRevision,s.timeline.sequence,ready,this.permission,state,this.syncIssue]);
    if (!force && key === this.lastObservationKey) return false;
    this.lastObservationKey = key;
    this.transport.observation({protocolVersion:2,roomId:a.roomId,roomEpoch:a.roomEpoch,connectionGeneration:a.connectionGeneration,
      sourceRevision:s.sourceRevision,timelineSequence:s.timeline.sequence,observationSequence:++this.observationSequence,
      playPermission:this.permission,readyPosition:ready ? {status:'ready',...ready} : {status:'not-ready'},
      playback:{state,positionSeconds,observedAtClientMs:reading?.observedAtClientMs ?? this.monotonic(),...(this.syncIssue ? {syncIssue:this.syncIssue} : {})}});
    return true;
  }

  private report(report: Report) {
    const a = this.admission,s = this.snapshot;
    if (!a || !s || !this.transport || !this.controlConnected) return;
    this.transport.sourceReport({...report,protocolVersion:2,roomId:a.roomId,roomEpoch:a.roomEpoch,
      connectionGeneration:a.connectionGeneration,sourceRevision:s.sourceRevision,reportSequence:++this.reportSequence});
  }

  private invalidateLocal() {
    this.cancelStart(); this.syncIssue=undefined; this.driftSamples=0;
    this.sourceOperation++; this.timelineOperation++;
    this.loading = false; this.authorizing = false; this.reconciling = false;
    this.evidence = null; this.confirmationRevision = null; this.prepared = null; this.permission = 'unknown';
    this.lastTimelineKey = ''; this.lastObservationKey = '';
  }

  /** Stop local playback without emitting under an invalidated connection generation. */
  disconnect() {
    this.invalidateLocal();
    this.admission = null; this.snapshot = null;
    if (this.sampler!==null) clearInterval(this.sampler);
    this.sampler=null; this.clock.reset();
    if (this.transport) this.adapter?.pause();
  }

  dispose() {
    this.disconnect();
    this.attach(null);
  }
}
