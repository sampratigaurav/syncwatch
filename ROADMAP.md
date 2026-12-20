# SyncWatch implementation roadmap

**Goal** — Two friends open one link, watch a video, switch to a file only one owns, and recover from a poor connection without losing their room or conversation.

**First device pair** — MacBook running Chrome and iPhone running Safari. A guest needs neither an account nor an extension. Preserve the existing local-copy experience throughout.

**Status** — Planned against `4e33cae` on 20 December 2026. Check a task only after its acceptance test passes. Put the pull request and test evidence beside the task. The schedule assumes one focused developer, five working days per week, access to both devices and an owned test clip. Weeks are estimates from kickoff. Re-estimate after the device tests in W1 and W6.

## Release map

| Window | Deliverable | Demonstration required to advance |
| --- | --- | --- |
| W1 | Privacy patch | Choose a local file, replace it, reconnect and leave. No video is shared. Both local copies still play. |
| W2–3 | Room protocol and playback controller | Two devices play, pause, seek and reconnect to one authoritative timeline. |
| W4–5 | **A · Web rooms** | A friend joins from a message, watches YouTube, then switches to a direct MP4 without a second link. |
| W6–8 | **B · One-file private beta** | A host chooses a supported file at runtime. A guest with no copy receives it, verifies it, and seeks near the end. |
| W9–11 | Adaptive playback | Measured startup, stalls and guest bytes improve over the relevant baselines on repeatable traces. |
| W12–14 | **C · Low-data pilot** | A capable host prepares a smaller version. A phone guest previews it, sets an allowance and watches at 1×. Real pairs test the flow. |
| W15 onward | Evidence-led expansion | Choose the next source or social feature from observed failures and repeat usage. |

**Critical path** — Privacy patch → room state → synchronized local player → link adapters → complete guest copy → segment delivery → data budget → host preparation → pilot. Run the early device experiments alongside the privacy and room work. A failed experiment changes the delivery choice before the team builds a full pipeline.

**Scope cuts if time slips** — Release A can ship independently. Release B can ship with complete downloads of a limited set of compatible MP4 files. Keep unsupported formats, temporary hosting, extra providers and automatic conversion out of the advertised feature set until each works end to end.

## W1 · Make local playback trustworthy

Ship the privacy fix as soon as it passes. Keep the research experiments out of the patch.

| Day | Work | Acceptance test |
| --- | --- | --- |
| 1 | **SW-01** Reproduce host selection with mocked transports. Add failing tests for select, replace, folder selection, stale room snapshot, reconnect and leave. | Tests catch any call to seed, start a torrent, publish a magnet or transfer video in local mode. Never seed a personal file to reproduce the bug. |
| 2 | **SW-02** Remove implicit seeding and quarantine the legacy magnet path on client and server. Ignore stored magnets on rejoin. Revoke old object URLs and cancel pending work. | A delayed callback from file A cannot publish or replace B. An old room snapshot cannot restart sharing. |
| 3 | **SW-03** Verify matching with microphones off and with a late guest. Distinguish a plausible match, uncertain result and mismatch. Keep an explicit manual confirmation for uncertain matches. | Two local devices can start without voice or WebTorrent. A placeholder hash or a received source identifier alone cannot establish playability. |
| 4 | **SW-04** Update the home page, lobby, FAQ, docs and README. Explain local media, matching metadata and optional voice separately. Check the cached PWA upgrade path. | A fresh tab and an updated installation show the same behavior. An outdated client gets a refresh prompt when incompatible. |
| 5 | **SW-05** Run the regression suite and two-device smoke test. Record the network trace with an owned fixture. Ship a small patch and retain a safe local-only rollback build. | No video bytes, tracker contacts or magnet emissions during local-only use. Play, pause, seek, PIN admission, chat and subtitles still work. |

- [ ] SW-01 · Regression coverage
- [ ] SW-02 · Local-only enforcement
- [ ] SW-03 · File matching without voice
- [ ] SW-04 · Accurate product copy and cached-client handling
- [ ] SW-05 · Patch verified and released

**Start in** [WaitingRoom.tsx](client/src/pages/WaitingRoom.tsx), [torrentManager.ts](client/src/lib/torrentManager.ts), [useSocket.ts](client/src/hooks/useSocket.ts), [VideoPlayer.tsx](client/src/components/player/VideoPlayer.tsx), [useFileVerify.ts](client/src/hooks/useFileVerify.ts) and [handlers.ts](server/src/socket/handlers.ts). The installed WebTorrent 2.8.5 file API lacks the wrapper’s `renderTo` method. Leave legacy playback disabled until separately verified. Do not make its repair a dependency of direct sharing.

### Early device experiments

- [ ] **SW-06 · Guest storage.** On a real iPhone, use a 10-minute owned 200 kbps MP4 of about 15 MB. Save, reopen, seek, lock and return. Try interrupted writing and low quota. Repeat with a movie-sized fixture before promising long-form support. If browser storage fails, test user-selected saved files and foreground HTTPS playback.
- [ ] **SW-07 · Host conversion.** On the MacBook, measure a speech sample and a high-motion sample while playing the original. Record codec support, output bytes, first playable segment time, sustained encoding speed and memory growth. If encoding cannot stay ahead, plan preparation before playback. No encoder is required for A or B.

## W2–3 · One timeline for every player

**Depends on** SW-05. Keep React, Zustand, Socket.IO, Redis and WebRTC voice. Implement the new controller behind a room-level protocol version. Keep old rooms isolated until they expire.

- [x] **SW-08 · W2, shared contract.** Extend [types.ts](shared/types.ts) and [socketEvents.ts](shared/socketEvents.ts). Model the current item, source revision, timeline sequence, position, rate, server execution time and hold reason. Keep participant identity stable across socket changes. Track admission, source match, ready position, playback permission and observed playback independently. Contract and automated acceptance coverage: [PHASE-1-PROTOCOL.md](PHASE-1-PROTOCOL.md). Production remains on v1; the SW-05 physical-device gate is still required before cutover.
- [x] **SW-09 · W2, server transitions.** Add a pure transition function under `server/src/rooms/`. In [RoomManager.ts](server/src/rooms/RoomManager.ts) and the socket handlers, validate controls and expected revisions, deduplicate command IDs, commit atomically, then acknowledge and broadcast. Prevent chat or presence writes from overwriting newer playback. Recover from a current snapshot after reconnect or server restart. Implemented behind the default-enabled Redis-only v2 namespace; see [SW-09 server notes](PHASE-1-SERVER.md). Real Redis CI and remaining device/cutover gates apply.
- [x] **SW-10 · W3, player boundary.** Create a small interface for loading, preparing a position, observing, playing, pausing, seeking and disposing. Declare capabilities for seeking, rates, frame timestamps and buffered ranges. Wrap the existing HTML video player first. Make [Room.tsx](client/src/pages/Room.tsx) own one controller and keep the call mounted across item changes. Implemented with a read-only legacy attachment and an isolated v2 controller; see [SW-10 player notes](PHASE-1-PLAYER.md).
- [x] **SW-11 · W3, clock and recovery.** Estimate server time from multiple round trips and a monotonic local clock. Schedule a common future start once both viewers are ready. In strict 1× mode use holds and realignment. Hold on an out-of-buffer seek, show who is waiting and prevent an old resume from overriding a manual pause. On control loss show uncertainty, hold after a short grace period and reconcile on return. Implemented in the isolated v2 engine; see [SW-11 synchronization notes](PHASE-1-SYNC.md). UI/transport activation and physical-device acceptance remain SW-12 gates.
- [ ] **SW-12 · W3, cutover tests.** Run the new controller in observation-only mode first. Compare against [useVideoSync.ts](client/src/hooks/useVideoSync.ts) and [useDriftCorrection.ts](client/src/hooks/useDriftCorrection.ts). Enable exactly one writer. Test blocked autoplay, duplicate taps, competing pause/seek, host handover, browser sleep and a late callback from the previous video. Experimental UI, transport, shadow diagnostics and automated coverage implemented in [SW-12 cutover notes](PHASE-1-CUTOVER.md). Real-device comparison, feature parity and cutover acceptance remain open; the separate v2 room is enabled by default (requires Redis), while shadow diagnostics remain opt-in.

**Exit** — On an owned timecode clip, both devices recover the same item, role and play state after reconnect. Target p95 absolute drift below 250 ms during steady visible local playback. Record holds and recovery separately. A blocked player shows a working tap-to-play action. Never silently detach a viewer in a two-person room.

## W4–5 · Release A · Join and switch sources

**Depends on** SW-12. The minimum useful room handles two different source types without rebuilding the session.

- [ ] **SW-13 · W4, entry.** Add “Paste a video link” and “Choose a file” to [Home.tsx](client/src/pages/Home.tsx). Preserve [the existing invite route](client/src/App.tsx), guest name, PIN and retry flow in [Dashboard.tsx](client/src/pages/Dashboard.tsx). Use the actual current origin. A link preview must neither join a room nor consume an invite.
- [ ] **SW-14 · W4, direct MP4.** Resolve supported HTTPS media links on each device. Check decoding and seeking. Handle expiry and access failure. Do not forward private credentials or use an arbitrary server proxy. Keep the previous item available until the next item is prepared.
- [ ] **SW-15 · W4–5, YouTube.** Add a visible official IFrame player for eligible on-demand videos. Preserve start time, ask the guest to follow, keep reactions outside the player and respect provider controls and ads. Test disabled embedding, unavailable content, autoplay denial and unequal interruptions. Offer the original link plus countdown when synchronized embedding is unavailable.
- [ ] **SW-16 · W5, shared queue.** Let either participant suggest an item. The controller accepts, rejects or passes control. Prepare the next source before switching revisions. Keep chat, voice, individual captions and volume. Discard stale observations from disposed players.
- [ ] **SW-17 · W5, mobile and voice.** Test invites from a messaging app, browser fallback, late joining and screen lock. Add temporary TURN credentials for [WebRTC](client/src/hooks/useWebRTC.ts). Test relay-only voice, mic refusal and a network change. Playback must remain usable with voice off.

**Release A gate** — A fresh phone guest follows one invite from YouTube to MP4, pauses, seeks and returns after a disconnect without a new room. Test a rejected second source and verify the first still works. Measure the entry funnel before adding more supported sites.

## W6–8 · Release B · Only the host has the file

**Depends on** SW-06, SW-12 and release A. Limit the initial beta to two people, authorized clips and a tested MP4 codec combination. Keep video bytes off Socket.IO.

- [ ] **SW-18 · W6, controlled fixture.** Pair the host original with the prepared 15 MB derivative over private HTTPS. Check timeline origin, duration, audio offset and three seek points. Stream writes to local storage, verify completeness and integrity, reopen, and play from the local copy. Turn off only the media endpoint and seek near the end.
- [ ] **SW-19 · W6, delivery decision.** Test direct WebRTC data channels across home Wi-Fi, mobile data and a forced relay. Prefer direct transfer for two online users if it passes. If the phone cannot reliably complete or resume, choose explicit temporary HTTPS as the first supported path. Implement one path fully before funding the second. Document the choice and failure evidence.
- [ ] **SW-20 · W7, host-selected file.** Add “Sync our copies” and “Send a copy”. Show destination, size, expected wait and whether the host must stay online. Require host approval and guest acceptance. Check compatibility before sending. Implement bounded chunks, flow control, resumable ranges, cancellation, integrity verification and expiry. Store transfer state separately from room playback.
- [ ] **SW-21 · W7–8, privacy and recovery.** Bind transfers to admitted recipients. For hosted copies use a private bucket, narrow grants, explicit deletion and lifecycle backup. For direct copies close the channel on revoke. Do not switch paths silently. Explain that a received copy can be retained. Handle low quota, tab suspension, source replacement and departure.
- [ ] **SW-22 · W8, end-to-end trial.** Choose a previously unseen supported file on the laptop. Start with an empty phone cache. Interrupt midway, resume without refetching confirmed ranges, finish and seek. Separately cut the control connection, rejoin and validate the timeline. Repeat with a long file.

**Release B gate** — Repeat five complete transfers on each advertised device pair, including one interrupted run and one relay or hosted run. Require zero corrupt completions, accidental sends or unauthorized new downloads. A fixed test URL alone cannot pass. Announce only the formats, size range and delivery path that passed. If the only viable path requires payment, price and cap the pilot before enabling it.

## W9–11 · Start earlier on weak connections

**Depends on** verified guest storage and release B. Start with pre-encoded renditions to isolate delivery problems from encoding problems.

- [ ] **SW-23 · W9, media fixtures.** Produce aligned fragmented MP4 segments at roughly 120, 200 and 400 kbps including audio. Compare two- and six-second segments. Test a 90-minute clip with motion, speech, music, small text and subtitles. Reject tiers that viewers find unintelligible. Verify the same scene after switching quality.
- [ ] **SW-24 · W9–10, progressive delivery.** Map verified segments to the selected transport. Maintain a bounded persistent cache separately from the decoder buffer. For HTTPS test native HLS and hls.js where supported. For direct delivery validate a compatible local playback path. If a device cannot retain the required head start, offer a complete download. Never advertise a segment before it exists.
- [ ] **SW-25 · W10, startup estimate.** Build a deterministic planner using segment bytes, measured payload rate, upload, encoder availability, storage and deadlines. For each segment subtract its movie start time from predicted arrival time. The largest positive difference is the minimum modeled lead. Add uncertainty and a startup reserve. Refresh the ETA while downloading. Compare against the blueprint scenarios below.
- [ ] **SW-26 · W11, guest allowance.** Deduct confirmed and in-flight bytes. Reserve budget for the cheapest acceptable remaining segments before upgrading quality. Count retries and seeks. Show media and call usage separately. Ask before exceeding the selected media limit. Disable hard limits for third-party players whose requests SyncWatch cannot control.
- [ ] **SW-27 · W11, comparison.** Replay identical traces under a fixed 30-second buffer, full preload and the new planner. Save startup delay, stalls, held time, bytes, ETA error and perceived quality. Include a seek outside cache and a voice call. Reject any apparent gain that comes from hiding holds or silently skipping scenes.

### Deterministic planner fixtures

Use six-second equal-sized segments, 90 minutes, 200 kbps combined media, 30 seconds of initial coverage, a prepared source and unlimited forward storage. The simulated connection begins at transfer second zero. Round display times up to whole seconds. These idealized results check the arithmetic. Real devices need additional margin.

| Available media throughput | Initial buffer ready | First late scene if started then | Earliest modeled start |
| --- | --- | --- | --- |
| 300 kbps with a 10 s cut at second 60 | 0m 20s | None | 0m 20s |
| 192 kbps steady | 0m 32s | 10m 06s | 3m 51s |
| 128 kbps steady | 0m 47s | 1m 12s | 50m 44s |

**Exit** — Match the fixtures. On supported devices, survive five 10-second media interruptions with 30 contiguous seconds already cached. On constrained traces, reduce stalls versus fixed buffering and start sooner than full preload when the cache permits. When no useful tier fits, explain the tradeoff and offer preparation for later.

## W12–14 · Release C · Prepare a smaller copy and run a pilot

**Depends on** SW-07 and SW-27. Start recruiting pairs after A. Schedule the first pilot sessions by W13 so the one-week return window fits.

- [ ] **SW-28 · W12, host preparation.** Inspect tracks locally. Reuse compatible tracks, remux when only the container is wrong, transcode audio alone where possible, then try one lower video tier using a worker with Mediabunny and WebCodecs. Verify real output and settled encoding speed while the host watches. Keep the original local unless the host separately chooses to transfer it.
- [ ] **SW-29 · W12–13, ready time.** Include encoding, publication, transfer and device storage in the estimate. Show a sample, estimated MB and “Start when ready” or “Prepare for later”. Provide a cancel button. Revalidate after lock and reopen. If encoding is too slow, finish preparation first. If unsupported, keep B available and label conversion unavailable.
- [ ] **SW-30 · W13, full rehearsal.** Join from a phone, watch an eligible YouTube video, switch to a host-selected file, choose a media allowance, prepare a smaller copy, seek, lose the network and rejoin. Verify the host still plays the original at 1×, captions and audio stay aligned, and neither friend needs a new invite.
- [ ] **SW-31 · W13–14, paired pilot.** Invite 12 pairs. Observe first use without coaching and ask what nearly made them leave. Track voluntary return for seven days. Compare the first and second item. Include failed links and abandoned joins in the overall funnel. Review the results before widening rollout.

**Release C gate** — The smaller copy must originate from a real host selection on a supported device. If conversion fails, keep B public within its tested scope and keep C experimental. Do not present a pre-encoded demo as automatic conversion.

## How to decide whether to expand

These are proposed pilot targets. Record results by source and device, including the count of failed attempts.

| Question | Measurement and initial target | If it misses |
| --- | --- | --- |
| Did they actually watch together? | Share of human guest opens leading to five shared minutes within ten minutes, or completion of a shorter item. Establish the baseline in A. Track scheduled sessions separately. | Find the biggest drop between opening, admission, preparation and both playing. |
| Is joining easy? | For eligible prepared links, median guest-open to both-playing under 15 s and p90 under 30 s. Aim for 10 of 12 pairs to finish their first eligible session unaided. | Fix the single largest delay or confusing step. |
| Are they together? | p95 pairwise drift below 250 ms for local video and 750 ms for observable embed positions during steady playback. Report blocked and held time separately. | Inspect clock uncertainty, startup latency and correction frequency before tightening thresholds. |
| Does low-data mode earn trust? | No unapproved transfer or app-controlled media budget overrun. Report actual transferred MB, stalls per hour, quality ratings and ETA error. | Disable the affected mode. Keep a known-good fallback. |
| Do they choose it again? | At least six of 12 pairs voluntarily start another session within seven days. | Interview returning and non-returning pairs before adding providers. |

### Quality checks for every release

- **Automated** — Run `(cd client && npx vitest run)`, `(cd server && npx jest --runInBand)` and `npm run build` from the repo root. The current server test script is a placeholder. Add actual room integration tests beside the existing isolated health test. Use fake clocks, fake transports and owned fixtures in CI. Keep provider behavior in a separate real-browser smoke test.
- **Devices** — Start with laptop Chrome and iPhone Safari. Add Android Chrome, macOS Safari and Firefox before advertising those combinations. Test mic refusal, messaging webviews, background tabs, screen lock, low quota, updated PWAs and switching Wi-Fi to mobile data.
- **Networks** — Shape upload and download independently at 128, 192, 300 and 1,000 kbps. Sample 50, 200 and 500 ms RTT with jitter, loss, and 10 s and 60 s outages. Separate transport loss from room-control loss. Test voice on and off.
- **Evidence** — Record release, source class, device, route, network profile, run count, startup, drift, held seconds, stalls, bytes and failure reason. Cross-check displayed frames using a timecoded clip. Omit private URLs, tokens, filenames, fingerprints, chat and voice from telemetry.
- **Rollout** — Deploy compatible server support first. Enable for internal rooms, then pilot rooms, then supported combinations. Maintain independent switches for embeds, transfer, progressive delivery and encoding. Revert to the last safe path on regressions. Never restore implicit seeding during rollback.

## W15 onward · Pick the next problem from evidence

| Signal | Next implementation | Proof before expanding |
| --- | --- | --- |
| Pairs return but lose their place | Opt-in saved queue, shared bookmark and persistent private room using existing room templates | Resume at the correct scene without resurrecting expired media or old invites. |
| Many permitted links fail | Prioritize one provider by coarse, opt-in counts. Start with Vimeo or supported live sources. Add link, countdown and voice for unsupported services. | Test access denial, region differences, ads and missing seek controls. Each viewer uses permitted access. |
| People want to show a page or presentation | Explicit tab sharing with preview, audio check and stop control | End capture reliably. Never use it to bypass protected playback. |
| Desktop hosts repeatedly copy URLs | Adapt the existing extension into “Send to room”. Preserve its current working-tree changes. | A guest without the extension still joins through the web. Run its separate test, typecheck, build and build-check scripts. |
| Groups or scheduled nights dominate | Evaluate an opt-in temporary copy, group waiting policy and voice relay capacity. Add prepared-boundary indicators and a short queue item while waiting. | Demonstrate expiry, recipient limits, host departure, bandwidth and per-room cost. Avoid background work that interrupts the current call. |
| Live group latency is the measured bottleneck | Compare Media over QUIC with the existing path in a separate experiment. | Adopt only if measured delay, failure rate, cost and supported devices justify the migration. |

**First pull request** — SW-01 and SW-02 together, with failing-then-passing local-selection tests. Keep all encoder, extension and product redesign work outside that diff.
