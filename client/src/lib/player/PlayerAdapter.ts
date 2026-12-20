import type { ObservedPlaybackState } from '../../../../shared/roomProtocol';

export interface MediaRange { start: number; end: number }
export interface PlayerCapabilities {
  seeking: boolean;
  /** These are candidate rates; setRate verifies actual browser acceptance. */
  rates: readonly number[];
  frameTimestamps: boolean;
  bufferedRanges: boolean;
}
export interface PlayerReading {
  state: ObservedPlaybackState;
  positionSeconds: number;
  durationSeconds: number | null;
  rate: number;
  seeking: boolean;
  buffered: MediaRange[];
  seekable: MediaRange[];
  readyState: number;
  observedAtClientMs: number;
  lastFrame: { mediaTime: number; presentedAtClientMs: number } | null;
}
export type PlayerResult =
  | { status: 'ok' }
  | { status: 'cancelled' | 'timeout' | 'unsupported' | 'blocked' | 'error' };
export interface LocalPlayerSource { kind: 'local-file'; file: Blob }

/** Browser-specific operations live here; no socket, clock estimate or room store. */
export interface PlayerAdapter {
  readonly capabilities: PlayerCapabilities;
  load(source: LocalPlayerSource): Promise<PlayerResult>;
  prepare(positionSeconds: number): Promise<PlayerResult>;
  observe(): PlayerReading;
  subscribe(listener: (reading: PlayerReading) => void): () => void;
  play(): Promise<PlayerResult>;
  pause(): void;
  seek(positionSeconds: number): Promise<PlayerResult>;
  setRate(rate: number): PlayerResult;
  clear(): void;
  dispose(): void;
}
