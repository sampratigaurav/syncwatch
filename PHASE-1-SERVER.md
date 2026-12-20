# SW-09 — Authoritative v2 server

> Historical SW-09/SW-10 implementation notes. Timing and recovery behavior is superseded by [SW-11](PHASE-1-SYNC.md); the production cutover remains disabled.
## Rollout and transport

V1 remains the default and its room manager, keyspace, chat, presence and socket handlers are unchanged. SW-09 uses a separate server engine and explicit `/room-v2` Socket.IO namespace. The server registers that namespace and `POST /api/v2/rooms` by default when its Redis adapter starts successfully. Set `SYNCWATCH_ROOM_V2_ENABLED=false` to disable the experimental namespace. The physical-device and feature-parity gates remain before replacing regular rooms.

Experimental creation accepts `{nickname, pin?}` and returns a room ID beginning with `v2-`, reserved host participant ID and private resume token. No public room snapshot is returned on creation. The host joins via the normal v2 join event with that token. Viewers join with a valid PIN if configured. Never put the token in the invite URL, logs or public snapshots. The namespace checks browser origins; creation/join have Redis-backed IP limits and per-socket event queues are bounded.

## Persistence and identity

- A single Redis key per room holds the version, epoch, canonical snapshot, private membership, source evidence, watermarks and command receipts. The Lua compare-and-set checks the entire previous value and preserves its original TTL. Conflicting transactions retry with bounded backoff; failures do not send an accepted ACK.
- Rooms and token verifiers expire together after 24 hours, without sliding renewal. Tokens are cryptographically random, hashed with room/epoch/member binding, rotated on each reattachment; the previous token and old socket generation cannot authorize further operations. PINs use salted scrypt verifiers. Only socket-bound, admitted identities can control or request snapshots.
- Membership includes disconnected participants until room expiry; no implicit host handover or slot recycling. Explicit leave/eviction and recovery from a lost rotating-token response are future work. If a process crashes, a valid token reattaches the same identity on restart; an unreconnected member intentionally blocks play. Redis durability beyond process restart depends on the configured Redis persistence/availability.
- Private command receipts are scoped to stable participant identity and retained until expiry. A 1,024 unique command limit per participant bounds storage and rejects additional commands with `command-limit`, rather than evicting receipts and permitting replay. Equivalent retries return the original result even after reconnect; conflicting reuse is rejected. No new playback mutation on rejection.
- Broadcasts target only socket IDs in the committed record (not a legacy room channel); stale generations are excluded from future snapshots. Concurrent broadcasts may arrive out of revision order; clients must apply the SW-08 ordering guard.

## Transitional playback policy

Source selection/removal increments source and timeline revisions, resets readiness and anchors paused at zero. Matching identical content/duration is distinct from player readiness; alternate identity with plausible duration is uncertain and requires an explicit confirmation scoped to the current host identity. Matching/observation watermarks are independently monotonic per connection generation. A play command requires all admitted participants connected, matched, prepared within 0.75 seconds of the target, and autoplay granted. Observations do not directly change the authoritative timeline. Seek/rate change pause pending explicit preparation/play; disconnect/reattach during playback freezes the timeline. SW-11 will add scheduled execution, automatic buffering holds and coordinated recovery. SW-09 alone is not a usable v2 client, chat implementation or a transfer feature.

## Tests

The unit suite covers admission, stable identity, PIN/token security, authority, revisions, deduplication, match/readiness, source changes and disconnect holds. CI has a Redis 7 service and runs a real cross-client CAS test including duplicate commands, concurrent source reports, TTL and reading the persisted record through a new store. Physical playback and production deployment are intentionally not part of this step.
