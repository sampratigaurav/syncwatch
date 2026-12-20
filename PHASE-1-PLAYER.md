# SW-10 — Player boundary and room-owned controller

> Historical SW-09/SW-10 implementation notes. Timing and recovery behavior is superseded by [SW-11](PHASE-1-SYNC.md); the production cutover remains disabled.
## Scope and rollout

The existing Room owns a single `RoomPlaybackController`, and attaches/detaches an HTML-video adapter through its stable video ref. Replacing or removing the video disposes only the adapter, not the room, chat or voice components. Production still uses `useVideoSync` and `useDriftCorrection` as before. The controller is attached in **observe-only** mode: it neither writes the element nor emits network messages. This deliberately avoids two competing playback writers. No v2 route, server flag, public UI, or release version changes are made in SW-10.

The same controller has an explicit v2 mode when constructed with a transport implementing `sourceReport` and `observation`. It consumes the SW-08/SW-09 snapshot contract after an externally validated, request-correlated admission. Transport wiring, v2 room UI and cutover belong to subsequent tasks; no production room is currently using this path.

## Interface and implementation

- `client/src/lib/player/PlayerAdapter.ts`: load/prepare/observe/subscribe/play/pause/seek/setRate/clear/dispose and capability declarations for seeking, candidate playback rates, buffered/seekable ranges and optional video-frame timestamp support. Each write returns an explicit outcome (or synchronous pause/clear). Capabilities are not guarantees that every file or rate is supported.
- `HtmlVideoAdapter.ts`: local Blob-only source, owned object URLs (revoked on replacement/disposal), actual video metadata and target-specific decode readiness. Preparation requires settled seek and HAVE_FUTURE_DATA (HAVE_CURRENT_DATA at end-of-file). Bounded waits cancel and remove listeners on replacement/pause/disposal. Autoplay rejection is distinct from decode failures. Optional requestVideoFrameCallback uses a generation guard and is cancelled on detach.
- `RoomPlaybackController.ts`: separate participant admission, source and timeline generations, independent report/observation counters, exact or explicitly confirmed identity, and local preparation plus permission. Identity is computed with the existing full-file helper; no Blob, URL, media bytes or token enters reports. Snapshots are schema-checked and must be newer within the admitted epoch. Replacing media invalidates pending work; observation/presence-only revisions do not re-seek. An explicit user gesture tests playback permission by briefly starting the player and pausing it before preparing again; a later autoplay block can still occur.
- The v2 controller prepares paused/held targets and can apply an immediate playing anchor if the source matches and permission is granted. A future anchor is **not started early**; SW-11 will schedule it, estimate server clock, sample observations, manage buffering holds and drift recovery. The temporary default server clock is Date.now, not a measured server clock. Readiness observations are deduplicated by state; SW-11 owns periodic reporting and rate policy.

## Verification

Browser-unit coverage includes read-only isolation, URL ownership, cancellation and timeouts, autoplay blocking, late play settlement, canonical snapshot ordering, match/prepare separation, source replacement, confirmation and stale generation rejection. Tests use synthetic HTML-video state and an injected adapter; actual codec decoding, iPhone playback and real-device timing still require the physical acceptance gate. No production network path was enabled.
