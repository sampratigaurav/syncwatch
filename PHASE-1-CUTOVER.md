# SW-12 — Isolated cutover experiment

Production remains v1. This implementation adds a separate v2 local-file playback room, not a migration of live rooms. The separate experimental room is enabled by default on the client and on servers with working Redis. The independent v1 shadow diagnostic remains opt-in. Do not replace regular v1 rooms or publish the Phase 1 release until the roadmap exit and Phase 0 gates are satisfied.

## Run on a test deployment

- Server: `REDIS_URL=redis://localhost:6379 npm run dev -w server` (requires running Redis).
- Client: `VITE_SYNCWATCH_ROOM_V2_SHADOW=true npm run dev -w client`.
- Choose **Experimental engine** on the dashboard or open `/experimental/watch` on the test frontend, create a room, copy the invite and join with a second device. For physical devices, use a staging HTTPS frontend configured with its staging server URL and allowed origin; localhost development is only for the developer's machine.
- Use an owned video fixture on each device. The host selects the room item, guest selects their local copy, both verify matching or explicitly confirm a known same edit, then tap Enable playback. Play together, pause, seek or transfer host.
- The public snapshot carries identity, file length, filename, duration and room/playback metadata only; no media bytes. The private rotating resume token stays in tab session storage (memory fallback), never the invite URL or public snapshots. Closing the tab can lose credentials. Reconnect does not silently admit a replacement participant.
- v1 rooms retain their existing chat, voice, subtitle and playback implementations. The v2 experiment is playback-only; chat, voice, subtitles, background/PWA and other feature parity need separate verification before production cutover.

## Observe first

With the independent shadow flag set, open a **regular v1 room**. The v1 controller uses an observe-only HTML adapter; only legacy hooks write playback. A viewer-only local overlay samples the same host sync checks as the legacy drift hook, using monotonic elapsed time and existing RTT estimate. It shows p50/p95 estimated absolute error, samples where v1 adjusted rate and hypothetical strict-rate threshold crossings (two consecutive samples; bounded 300-sample windows). Controls or a source change invalidate old anchors. No new network traffic or telemetry. This is a diagnostic proxy, not measured v2 drift or a precise cross-device clock estimate.

In the separate v2 room the authoritative controller is the only timeline writer. Commands are scoped to room epoch, participant connection generation, source revision and timeline sequence; one pending command per client, one retry with the same ID, and only a canonical snapshot can alter playback. Host transfer is explicit, connected-target only, and resets control to host-only without changing the timeline.

## Acceptance record (not yet measured on physical devices)

| Check | Required evidence |
| --- | --- |
| v1 baseline | Two devices; record overlay samples and legacy corrections on an owned timecode clip. |
| v2 steady playback | Record both screen timecodes together, p95 absolute drift target below 250 ms; report holds separately. |
| Autoplay | Fresh mobile browser blocks autoplay; tap to enable; both play at the requested time. |
| Duplicate/conflicting controls | Repeat taps and race pause/seek using Everyone policy; final snapshot matches both players. |
| Host transfer | New host controls; previous host cannot; role persists through reconnect. |
| Slow network / loss | Throttle control network, disconnect for 10 s, hold after grace, recover same item and state without silently detaching. |
| Browser sleep | Lock and foreground real iPhone; stale starts cannot execute; recover current snapshot. |
| Replacement | Change video while prior load/seek/play is pending; old callbacks cannot affect the new source. |
| Privacy and regression | Capture network trace; no media bytes/tracker traffic in local mode. Validate PIN, chat, voice, subtitle and PWA behavior in regular rooms. |
| Feature parity | Verify equivalent feature behavior and UX before changing production default. |

Automated coverage includes the browser player boundary, clock, test-socket transport (correlated admission, duplicate taps/ACK order, stale generation, rotating tokens), server timeline transitions and explicit host transfer. Redis/socket tests require a running Redis service and socket bind permission; CI provides Redis. A desktop unit simulation cannot certify mobile playback, actual clock drift or network quality.

## Rollback

Set `SYNCWATCH_ROOM_V2_ENABLED=false` on the server and `VITE_SYNCWATCH_ROOM_V2_ENABLED=false` on the client, then redeploy both. The optional shadow diagnostic can independently be disabled with `VITE_SYNCWATCH_ROOM_V2_SHADOW=false`. Keep v1 as the regular-room default; do not reuse a v2 room ID with v1.
