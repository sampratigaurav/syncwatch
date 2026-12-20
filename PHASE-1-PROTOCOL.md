# Phase 1 — SW-08 room contract

**Status:** contract implemented and covered by automated tests; no v2 room is created or activated by this change. The production local-only protocol remains v1, and SW-05 physical-device acceptance remains an explicit cutover gate.

## Files

- `shared/roomProtocol.ts` — versioned wire types, constants, snapshot ordering and timeline projection.
- `shared/roomProtocolValidation.ts` — strict input and output guards accepting only bounded, explicit JSON fields.
- `shared/types.ts` and `shared/socketEvents.ts` — additive exports and typed Socket.IO event maps; legacy interfaces and event names are unchanged.

## Identity and compatibility

- The release version and the room protocol version are independent. `LOCAL_PROTOCOL = 1` is unchanged; `ROOM_PROTOCOL_V2 = 2` is reserved for explicitly created v2 rooms.
- SW-09 must store the protocol version and unique `roomEpoch` on room creation. Missing version means v1. No automatic in-place migration of active rooms and no v1/v2 event aliasing. A joining client must use the room's protocol; reject incompatible clients before revealing any state.
- The server issues opaque, unique participant IDs scoped to a room epoch, distinct from Socket.IO connection IDs. The connection generation advances on successful reattachment. A participant retains identity, role and admission through an authorized reconnect.
- Resume tokens are private join-result values, not public snapshot data. SW-09 must create them using cryptographically secure randomness, bind them to the room epoch and participant, persist only a verifier, expire/revoke them, and rotate on successful reconnection. A failed/expired token cannot reclaim another participant or silently change host role.
- Join results echo the request ID. A client accepts only the result of its current join attempt. Reject unadmitted callers and never broadcast a private join result. Server derives actor from the authenticated/admitted connection, not a client-supplied participant ID. Pending/denied admission is outside the public participant array.

## Authoritative state

| Field | Ownership and ordering |
| --- | --- |
| roomEpoch | Generated on creation; never reused across room instances |
| snapshotRevision | Atomic monotonic counter for every canonical snapshot mutation (including participant changes) |
| sourceRevision | Increments on each item selection/replacement/removal, even if its bytes are identical |
| timeline.sequence | Increments once per committed authoritative timeline change; never advances for observations alone |
| timeline.positionSeconds | Position at the server execution anchor |
| timeline.rate | Playback rate in [0.25, 4]; default 1× |
| timeline.effectiveAtServerMs | Server epoch milliseconds; can schedule a future action |
| timeline.state | paused, playing, or holding; holding freezes at the anchor and exposes a typed reason and waiting participant IDs |

All snapshots are JSON-compatible arrays/objects, not Maps. A room with no item is paused at zero; a source revision may remain nonzero after clearing. A new source resets readiness, permission and recorded observations. A snapshot revision is at least as large as either source or timeline sequence. One atomic update advances the relevant counters at most once. Participant metadata, permissions and readiness can be updated independently of the timeline. Control policy is server-owned and the host always retains authority unless an explicit later handover transition changes it.

`timelinePositionAt` projects playing position from the authoritative anchor and a server clock estimate, clamped to known duration. Clients must schedule the application of a future anchor (the helper alone does not schedule an HTML player). A paused or held anchor never advances. A manually paused timeline cannot be resumed by a callback carrying a previous hold sequence.

## Client/server events

| Direction | Event | Purpose |
| --- | --- | --- |
| Client → server | room:v2:join | Explicit v2 admission or authenticated reattachment |
| Server → requester | room:v2:join-result | Private admitted/rejected result, resume token and full snapshot only on success |
| Client → server | room:v2:snapshot-request | Reconcile with current authoritative snapshot |
| Server → admitted room | room:v2:snapshot | Complete canonical public state after a committed mutation |
| Client → server | room:v2:command | Select, clear, play, pause, seek, change rate or control policy |
| Server → requester | room:v2:command-ack | Correlates command ID to acceptance/rejection and committed revisions |
| Client → server | room:v2:source-report | Local evidence or explicit confirmation, separate from control |
| Client → server | room:v2:observation | Playback state, readiness and autoplay permission |
| Client ↔ server | room:v2:clock-ping / clock-pong | Echo client monotonic send time and record server receipt/send times |

All messages after admission carry room scope and applicable connection generation. Commands additionally carry the expected source revision and timeline sequence. Validate wire payloads with the shared guards before applying state. A valid schema is not authorization and not a valid transition by itself.

## SW-09 transition requirements

1. Authorize by admitted socket and current generation. Reject stale room epoch, source revision, timeline sequence and insufficient control authority. Bound seek against real item duration. Validate selected control IDs against membership. Rate limits and data-size limits still belong on the server.
2. Make command acceptance and deduplication atomic with state persistence. Use command ID scoped by room epoch + stable participant ID. Duplicates of the same operation return the prior result; conflicting reuse returns `command-id-conflict`. A reconnect may change the connection generation but must not turn a retry of the same command into a second action.
3. Commit first, then acknowledge and broadcast the committed snapshot. Rejections never mutate canonical playback. Snapshot and ACK may arrive in either order; a client never treats an ACK as a new timeline. Reconcile on a missing snapshot using snapshot-request.
4. Reject observations and source reports from old connections, wrong sources or out-of-order sequences. For source reports, `reportSequence` is monotonic per connection generation; for observations, `observationSequence` is independently monotonic per generation. Persist/recover relevant watermarks. Readiness carries source revision and timeline sequence. Reject stale readiness even if the client still reports a playable file.
5. Enforce a separate control policy, source match, prepared position, playback permission and observed playback. A device may have the correct file but be unprepared; it may be prepared but blocked by autoplay. Never mark a participant ready solely from a digest or allow a self-reported observation to control the authoritative clock. On a new timeline decision clear or explicitly revalidate readiness for the new sequence; a recorded observation can be older than that sequence.
6. Retain control/source state across disconnect with no silent host reassignment. Persist with atomic compare-and-set/transaction semantics across server nodes; unrelated chat/presence mutations must not overwrite newer authoritative state. Legacy rooms keep the original handlers and keyspace until expiry.

## Matching and future sources

Local file matching uses the existing `syncwatch-local-v1` full-content chunk digest plus positive byte length. The server decides exact/uncertain/mismatch based on the reported metadata; a different encode is never an automatic match. Manual confirmation is explicit and scoped to the current host identity and revision. The report contains duration measured by the browser; it does not prove decode success or aligned edits. Readiness comes from the actual player preparing the requested position in SW-10 and is distinct from autoplay permission.

Only the local-file variant exists now. Later adapters add direct HTTPS, provider and transferred-copy variants as explicit contracts, without changing the common timeline. The wire guards reject unknown properties such as URLs, magnet links, raw media bytes, claimed actor IDs and credentials inside snapshots. This is a control plane, not a media transfer protocol.

## Validation evidence

- Server contract tests cover all commands, version isolation, join/rejoin shape, metadata, stale/malformed payloads, readiness, snapshot ordering, ACKs, clock probes and time projection.
- Browser contract test imports the same shared module in Vitest. Existing local-only and support-button tests remain unchanged.
- Local verification: 18 client tests and 41 isolated server tests passed, and the production build and version checks passed. The full server run still cannot bind a local TCP port (sandbox EPERM); GitHub CI must complete it.
- This step is not evidence of live synchronization, durable identity, server authorization, atomicity or real-device playback. Those require SW-09 through SW-12 and the remaining Phase 0 device gate.
