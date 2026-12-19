# SyncWatch Chrome Extension

Development prototype for watching regular YouTube videos together. Not yet release-ready.
Only play/pause/seek signals are relayed through the SyncWatch server.

## Installation

### Prerequisites
- Chrome 116+
- Node.js 22+
- npm 9+

### Build & Load

```bash
# 1. Navigate to the extension folder
cd extension

# 2. Install dependencies
npm install

# 3. Build
npm run build
```

4. Open `chrome://extensions` in Chrome
5. Enable **Developer mode** (top-right toggle)
6. Click **Load unpacked**
7. Select the `dist/` folder inside `extension/`
8. Pin the **SyncWatch** icon in the Chrome toolbar

### Invite a friend

1. Host opens a regular YouTube video and clicks the SyncWatch toolbar icon.
2. Enter a nickname and choose **Create Room**. Wait for server admission.
3. Click **Copy invite** and share the resulting YouTube link.
4. Guest opens the link. It opens the same video and displays a SyncWatch join card.
5. Guest enters a name (remembered next time) and clicks **Join watch party**.
6. After admission and video matching, playback aligns with the host. YouTube may
   require a manual Play click to allow playback.

Both people must have the unpacked extension installed for this development build.
Without it the link still opens the correct YouTube video, but no join card appears.
There is no Chrome Web Store listing yet. Reload the extension after rebuilding. The popup attempts to attach both scripts
automatically to already-open YouTube tabs; refresh the tab if Chrome denies that recovery. Existing rooms must be left before joining another invite.

Room codes still work in the popup. Pasting a full invite into the popup opens the
correct video with the on-page join card. Optional PINs can be entered on that card;
room-expired, wrong-PIN, network and admission-timeout errors leave the form retryable.

### Watching together

- The **host** controls playback. Play, pause, and seek are broadcast to all viewers.
- **Viewers** have their player automatically adjusted to match the host.
- A drift-correction check runs every 5 seconds to keep everyone within 500 ms.
- Share the room code returned by the server.

### Development

```bash
# Watch mode — rebuilds on file change
npm run dev
```

Then reload the extension from `chrome://extensions` after each build.

### Architecture

| Context | File | World | Purpose |
|---------|------|-------|---------|
| Service Worker | `src/background/index.ts` | — | Socket.io connection, room state, message routing |
| Content Script | `src/content/index.tsx` | Isolated | Bridge between page and background |
| Page Script | `src/page/index.ts` | MAIN | YouTube player control, event detection |
| Popup | `src/popup/App.tsx` | — | Create/join room UI, participant list |

Message flow:
```
YouTube Player (MAIN)
    ↕ window.postMessage (source validated)
Content Script (Isolated)
    ↕ chrome.runtime.sendMessage / chrome.tabs.sendMessage
Background Service Worker
    ↕ Socket.io (WebSocket)
SyncWatch Server
```

### Test checklist

| # | Test | Expected |
|---|------|----------|
| 1 | Extension loads | No errors in chrome://extensions |
| 2 | Service worker | No errors in background console |
| 3 | Icon shows | Visible in toolbar |
| 4 | Popup opens | No crash |
| 5 | YouTube detection | "YouTube video detected ✓" on watch page |
| 6 | Non-YouTube tab | "Navigate to a YouTube video first" |
| 7 | Nickname persists | Pre-filled after reopen |
| 8 | Create Room | Room code shown |
| 9 | Copy button | Code copied, "Copied!" shown |
| 10 | Second profile joins | Code input → join succeeds |
| 11 | Participant list | Both users visible |
| 12 | Host plays | Viewer plays |
| 13 | Host pauses | Viewer pauses |
| 14 | Host seeks | Viewer jumps |
| 15 | 30-second drift | Both within 500 ms |
| 16 | Viewer navigates | No crash, graceful handling |
| 17 | Close/reopen popup | State preserved |
| 18 | Leave room | Returns to idle state |


## Current development milestone

The existing prototype has a popup for room creation/joining and host playback relay.
The first hardening pass adds navigation-aware player discovery, remote-event echo
suppression, ad guards, active-tab binding, and adapter regression tests. The fake
chat overlay and unused offscreen document are no longer loaded. Socket traffic
keeps the service worker active on Chrome 116+; reconnection restarts the heartbeat.

```bash
npm run test
npm run typecheck
npm run build
```

Load `extension/dist` unpacked in two separate Chrome profiles, open the same
regular YouTube video, create/join a room, then run the checklist above. The build
currently targets the existing hosted SyncWatch backend. Changes to source require
a rebuild, extension reload, and refresh of existing YouTube tabs.

### Release gates / next development work

1. Confirm actual two-profile invite/play/pause/seek behavior, including late joining.
2. Add visible video mismatch recovery (mismatched playback is now blocked).
3. Improve reconnection identity and host transfer.
4. Add ad-aware recovery and autoplay-blocked guidance. Ad guards currently skip
   commands during ads; full post-ad state recovery is not implemented.
5. Test background tabs, player replacements, playback speeds, browser restart,
   tab closure, and slow networks. Shorts/live streams are outside this milestone.
6. Upgrade the older extension toolchain and resolve dependency audit findings
   before distribution. Installation currently reports 15 vulnerabilities.
7. Apply the web app's visual identity to the popup, then package for review.

The adapter uses YouTube's private player methods, which may change. Automated
checks use a mocked player; they do not substitute for live YouTube testing.


### Invite implementation checks

Automated tests cover link round trips, malformed/lookalike URLs, admission success
only for the requested room and socket, and rejection for expired rooms/PIN/network
errors. Live Chrome extension testing with two profiles remains required. Also test
an invite opened in a background tab, repeated clicks, YouTube SPA navigation,
and retry after the backend has been unavailable.


### Video detection build checks

`npm run check:build` executes the built page script without `chrome.runtime`,
checks duplicate injection, and verifies that the bundled content script responds
to the popup's PING. Page and content scripts are standalone classic-script bundles;
there are no dynamic extension-resource loaders. The popup uses the built manifest
paths and the `scripting` permission to recover already-open tabs.
