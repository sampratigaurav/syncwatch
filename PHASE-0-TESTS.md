# Phase 0 verification record — v1.0.1 candidate

Automated checks use owned synthetic data and mocked transports. Never select a personal file on an old build.

| Check | Status |
| --- | --- |
| Client unit and mocked transport regression suite | Passed (13 tests; rerun before release) |
| Server local-only room and socket integration suite | Passed (4 tests) |
| Existing HTTP health test | Blocked locally by sandbox TCP listen EPERM; must pass in GitHub Actions |
| Production build and version consistency | Passed locally |
| Real Chrome + iPhone Safari playback, PIN admission, chat, voice off, subtitles | Pending |
| Real network trace (no video bytes, trackers or magnets in local mode) | Pending |
| Existing installed PWA update and incompatible client handling | Pending |

## Two-device release gate

1. Run a private candidate deployment or trusted HTTPS development setup with matching client/server versions. Use an owned short MP4 on both devices. Disable voice, log network activity and check for unexpected trackers, magnet events or media file transfers.
2. Open/accept a PIN-protected invite with the guest joining before the host picks a file. Check matching, then repeat with the guest joining late. Try a different edit and a valid alternate encode with explicit confirmation.
3. Choose file A, immediately replace with B, choose an episode folder, leave during selection and reconnect. Verify no old selections become ready and playback starts only from the latest local choice.
4. Play, pause, seek, test an interruption, then check chat, subtitles and optional voice. Compare both playheads. Test background/lock and return.
5. Upgrade an existing installed PWA, close old tabs and verify the updated build. Older clients are refused admission, but already-running legacy code cannot be remotely prevented from seeding. Do not select a file in a legacy tab.
6. Record device/browser, commit SHA, observed network endpoints and command results. Only after every gate passes may the release be published. Preserve the candidate as the local-only rollback baseline.

## Scope

File matching no longer depends on voice or WebTorrent. Full-file identities plus a local metadata check do not prove every frame is decodable or different encodings align. Multi-node atomic room transitions are still a Phase 1 requirement. The browser extension backup is separate; it must be updated to the new local protocol before compatible release.
