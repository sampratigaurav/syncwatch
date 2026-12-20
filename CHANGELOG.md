# Changelog

## [1.0.1] - Release candidate

- Disable automatic local-file seeding and legacy magnet streaming on web and server.
- Replace placeholder fingerprints with bounded-memory local file matching; manual confirmation is required for different encodings.
- Revoke replaced/abandoned local media URLs and reject legacy room state.
- Add an isolated experimental v2 playback room, available by default when Redis is ready, with regular rooms preserved.
- Introduce version consistency checks and a gated GitHub release workflow.

## [1.0.0] - Baseline

- Existing synchronized local playback, room PIN, chat, reactions, voice and subtitles.
- Historical baseline; no GitHub release was published for this version.
