import type { MediaRange, PlayerAdapter, PlayerCapabilities, PlayerReading, PlayerResult, LocalPlayerSource } from './PlayerAdapter';

const EVENTS = ['loadedmetadata', 'loadeddata', 'canplay', 'playing', 'pause', 'waiting', 'stalled', 'seeking', 'seeked', 'ended', 'error', 'emptied', 'ratechange', 'progress', 'timeupdate'] as const;
const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;
const POSITION_EPSILON = 0.1;
const ok = (): PlayerResult => ({status:'ok'});
function ranges(input: TimeRanges): MediaRange[] {
  const output: MediaRange[] = [];
  for (let i = 0; i < input.length; i++) output.push({start:input.start(i),end:input.end(i)});
  return output;
}

/** Wraps the actual video element. Observe-only never owns or writes its source. */
export class HtmlVideoAdapter implements PlayerAdapter {
  readonly capabilities: PlayerCapabilities;
  private readonly video: HTMLVideoElement;
  private readonly writable: boolean;
  private readonly timeoutMs: number;
  private readonly listeners = new Set<(reading: PlayerReading) => void>();
  private pending: (() => void) | null = null;
  private request = 0;
  private disposed = false;
  private ownedUrl: string | null = null;
  private wantsPlaying = false;
  private frameId: number | null = null;
  private lastFrame: PlayerReading['lastFrame'] = null;
  private frameGeneration = 0;
  private waiting = false;

  constructor(video: HTMLVideoElement, mode: 'observe-only' | 'authoritative', timeoutMs = 15000) {
    this.video = video;
    this.writable = mode === 'authoritative';
    this.timeoutMs = timeoutMs;
    this.capabilities = {
      seeking: true, rates: RATES, bufferedRanges: true,
      frameTimestamps: typeof video.requestVideoFrameCallback === 'function' && typeof video.cancelVideoFrameCallback === 'function',
    };
    for (const event of EVENTS) video.addEventListener(event, this.onEvent);
    this.startFrames();
  }

  private readonly onEvent = (event: Event) => {
    if (event.type === 'waiting' || event.type === 'stalled' || event.type === 'seeking') this.waiting = true;
    if (['canplay','playing','seeked','pause','emptied','loadeddata'].includes(event.type)) this.waiting = false;
    if (event.type === 'emptied') { this.stopFrames(); this.startFrames(); }
    for (const listener of this.listeners) listener(this.observe());
  };

  private startFrames() {
    if (!this.capabilities.frameTimestamps || this.disposed) return;
    const generation = ++this.frameGeneration;
    const frame = (now: number, metadata: VideoFrameCallbackMetadata) => {
      if (this.disposed || generation !== this.frameGeneration) return;
      this.lastFrame = {mediaTime:metadata.mediaTime,presentedAtClientMs:now};
      this.frameId = this.video.requestVideoFrameCallback(frame);
    };
    this.frameId = this.video.requestVideoFrameCallback(frame);
  }

  private stopFrames() {
    this.frameGeneration++;
    if (this.frameId !== null) this.video.cancelVideoFrameCallback(this.frameId);
    this.frameId = null;
    this.lastFrame = null;
  }

  observe(): PlayerReading {
    const v = this.video;
    const duration = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : null;
    const state = v.error ? 'error' : !v.currentSrc && !v.getAttribute('src') ? 'idle' : v.ended ? 'ended' :
      v.seeking || (!v.paused && (this.waiting || v.readyState < 3)) ? 'buffering' : v.paused ? 'paused' : 'playing';
    return {state,positionSeconds:Number.isFinite(v.currentTime) ? Math.max(0,v.currentTime) : 0,durationSeconds:duration,
      rate:v.playbackRate,seeking:v.seeking,buffered:ranges(v.buffered),seekable:ranges(v.seekable),readyState:v.readyState,
      observedAtClientMs:performance.now(),lastFrame:this.lastFrame};
  }

  subscribe(listener: (reading: PlayerReading) => void) {
    if (this.disposed) return () => {};
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private cancelPending() {
    this.request++;
    this.pending?.();
    this.pending = null;
  }

  /** Pending waits have bounded lifetime and remove all listeners on any exit. */
  private waitFor(predicate: () => boolean): Promise<PlayerResult> {
    return new Promise(resolve => {
      const request = this.request;
      const finish = (result: PlayerResult) => {
        clearTimeout(timer);
        for (const event of EVENTS) this.video.removeEventListener(event, check);
        if (this.pending === cancel) this.pending = null;
        resolve(result);
      };
      const cancel = () => finish({status:'cancelled'});
      const check = () => {
        if (this.disposed || request !== this.request) return cancel();
        if (this.video.error) return finish({status:'unsupported'});
        if (predicate()) finish(ok());
      };
      const timer = setTimeout(() => finish({status:'timeout'}),this.timeoutMs);
      this.pending = cancel;
      for (const event of EVENTS) this.video.addEventListener(event,check);
      check();
    });
  }

  private canWrite() { return this.writable && !this.disposed; }

  async load(source: LocalPlayerSource): Promise<PlayerResult> {
    if (!this.canWrite()) return {status:'unsupported'};
    if (source.kind !== 'local-file' || source.file.size <= 0) return {status:'unsupported'};
    this.clear();
    try {
      this.ownedUrl = URL.createObjectURL(source.file);
      this.video.preload = 'auto';
      this.video.src = this.ownedUrl;
      this.video.load();
      return await this.waitFor(() => this.video.currentSrc === this.ownedUrl && this.video.readyState >= 1 && this.video.videoWidth > 0 && Number.isFinite(this.video.duration) && this.video.duration > 0);
    } catch { return {status:'error'}; }
  }

  private validPosition(position: number) {
    return Number.isFinite(position) && position >= 0 && Number.isFinite(this.video.duration) && position <= this.video.duration;
  }

  async seek(position: number): Promise<PlayerResult> {
    if (!this.canWrite() || !this.validPosition(position)) return {status:'unsupported'};
    this.cancelPending();
    try {
      if (Math.abs(this.video.currentTime - position) > POSITION_EPSILON) this.video.currentTime = position;
      return await this.waitFor(() => !this.video.seeking && Math.abs(this.video.currentTime - position) <= POSITION_EPSILON);
    } catch { return {status:'error'}; }
  }

  async prepare(position: number): Promise<PlayerResult> {
    if (!this.canWrite() || !this.validPosition(position)) return {status:'unsupported'};
    this.pause();
    try {
      if (Math.abs(this.video.currentTime - position) > POSITION_EPSILON) this.video.currentTime = position;
      // Metadata or identity alone is not proof of a playable position.
      return await this.waitFor(() => !this.video.seeking &&
        Math.abs(this.video.currentTime - position) <= POSITION_EPSILON &&
        (this.video.readyState >= 3 || (position === this.video.duration && this.video.readyState >= 2)));
    } catch { return {status:'error'}; }
  }

  async play(): Promise<PlayerResult> {
    if (!this.canWrite()) return {status:'unsupported'};
    this.cancelPending();
    const request = this.request;
    this.wantsPlaying = true;
    return new Promise(resolve => {
      const finish = (result: PlayerResult) => {
        clearTimeout(timer);
        if (this.pending === cancel) this.pending = null;
        resolve(result);
      };
      const cancel = () => finish({status:'cancelled'});
      const timer = setTimeout(() => {
        if (request === this.request) {
          this.wantsPlaying = false;
          this.video.pause();
        }
        finish({status:'timeout'});
      },this.timeoutMs);
      this.pending = cancel;
      const success = () => {
        if (request !== this.request || this.disposed || !this.wantsPlaying) {
          if (!this.wantsPlaying) this.video.pause();
          finish({status:'cancelled'});
        } else finish(ok());
      };
      const failure = (error: unknown) => {
        if (request !== this.request || this.disposed) return cancel();
        this.wantsPlaying = false;
        finish({status:error instanceof DOMException && error.name==='NotAllowedError' ? 'blocked' : 'error'});
      };
      try { Promise.resolve(this.video.play()).then(success,failure); }
      catch (error) { failure(error); }
    });
  }

  pause() {
    if (!this.canWrite()) return;
    this.wantsPlaying = false;
    this.cancelPending();
    this.video.pause();
  }

  setRate(rate: number): PlayerResult {
    if (!this.canWrite() || !Number.isFinite(rate) || rate < 0.25 || rate > 4) return {status:'unsupported'};
    try {
      this.video.playbackRate = rate;
      return Math.abs(this.video.playbackRate-rate) < 0.001 ? ok() : {status:'unsupported'};
    } catch { return {status:'unsupported'}; }
  }

  clear() {
    if (!this.canWrite()) return;
    this.pause();
    this.stopFrames();
    this.video.removeAttribute('src');
    this.video.load();
    if (this.ownedUrl) URL.revokeObjectURL(this.ownedUrl);
    this.ownedUrl = null;
    this.startFrames();
  }

  dispose() {
    if (this.disposed) return;
    if (this.writable) this.clear();
    this.disposed = true;
    this.cancelPending();
    this.stopFrames();
    for (const event of EVENTS) this.video.removeEventListener(event,this.onEvent);
    this.listeners.clear();
  }
}
