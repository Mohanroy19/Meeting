# Meeting client

Browser app for the multi-party meeting service: React 19 + TypeScript + Vite + React Router, plain CSS. Start a meeting on the landing page, share the `/room/<roomId>` link, preview your camera in the lobby, and talk over a direct full-mesh WebRTC connection with host/co-host moderation, an optional waiting room, and in-call chat.

There is **no fixed participant cap by default**. Full-mesh WebRTC means each browser sends media once per peer, so "unlimited" is an application-level admission rule, not a scalability guarantee — the UI is designed for small groups.

## Requirements

- Node.js 24 LTS (24.15 or newer) recommended; the tooling's engine ranges also cover Node 22.22+ and 26+. Verified on Node 25.2.1, where npm prints non-fatal `EBADENGINE` warnings for Vitest/jsdom.
- npm
- The signaling server running (see `../server/README.md`) — in development the Vite dev server proxies `/api` and `/ws` to `http://localhost:3001`.

## Commands

```bash
npm install        # install dependencies
npm run dev        # Vite dev server on http://localhost:5173 (strict port, proxies /api and /ws to :3001)
npm run build      # type-check (tsc --noEmit) and build the production bundle into dist/
npm run preview    # serve the production build locally
npm test           # run unit and component tests with Vitest (jsdom + Testing Library)
npm run test:watch # run tests in watch mode
```

From the repository root, `npm run dev` starts the server and client together with `concurrently`, and `npm run dev:client` starts only this package.

## Environment variables

Copy `.env.example` to `.env` (or set variables in your hosting dashboard). Only `VITE_*` variables are exposed to the browser bundle — never put TURN credentials here; they live on the server.

| Variable | Default | Description |
|---|---|---|
| `VITE_SERVER_URL` | empty | Public origin of the signaling server, e.g. `https://meeting-signal.onrender.com`. Empty means same-origin: REST calls use relative paths like `/api/rooms`, and the WebSocket connects to the page's own origin with `ws:`/`wss:` chosen from the page protocol. In development leave it empty and let Vite proxy `/api` and `/ws` to `http://localhost:3001`. Trailing slashes are ignored. |
| `VITE_APP_NAME` | `Meeting` | Product name shown in the header and document title. |

How the URLs are derived (`src/lib/config.ts`):

- `apiUrl("/api/rooms")` → `<VITE_SERVER_URL>/api/rooms`, or `/api/rooms` when empty.
- `wsUrl()` → `ws(s)://<VITE_SERVER_URL host>/ws` when configured, otherwise `ws(s)://<page host>/ws` using the page protocol (`https:` → `wss:`).

## Routes

| Path | Screen |
|---|---|
| `/` | Landing page: **New meeting** (`POST /api/rooms` → stores the returned host token → `/room/<roomId>`) and **Join a meeting** (pasted link or room code). |
| `/room/:roomId` | Room page: checking → not found / full / locked → lobby → joining / waiting approval / waiting room / call → ended. |
| anything else | Redirects to `/`. |

## Roles, permissions, and host authority

Roles are `host`, `co-host`, and `participant`. The UI mirrors the server's permission matrix through `src/call/permissions.ts`:

- **Host:** moderate any other admitted participant (including co-hosts) — mute / ask to unmute, turn off camera / ask to turn on camera, block/unblock chat, remove from meeting; make/remove co-hosts; **Mute all**; **End meeting for everyone**; lock/unlock; waiting room on/off; admit/reject; disable/enable chat.
- **Co-host:** the same targeted moderation and settings/waiting-room controls, but only against regular `participant`-role targets (never the host, another co-host, or self), and no co-host toggle, Mute all, or End meeting.
- **Participant:** no moderation or settings controls; can send chat when enabled and not blocked, toggle their own mic/camera unless locked, and leave.

UI details:

- **Host token:** `POST /api/rooms` returns a `hostToken` that `src/lib/hostToken.ts` stores in `sessionStorage` under `meeting:hostToken:<roomId>` (save/read/clear with quota/unavailable-storage fallback). `RoomPage` sends it with `join`; a valid token bypasses the lock and waiting room (not an optional `MAX_PARTICIPANTS` cap) and stays valid for reclaiming host. The token is cleared when a room is ended or not found.
- **Panels:** admitted views render a sidebar with **Participants** (`ParticipantList`), **Meeting settings** (`MeetingSettings`, moderators only, host-only Mute all / End behind a confirmation step), **Waiting to join** (`WaitingList`, moderators only while waiters exist) and **Chat** (`ChatPanel`). On narrow screens the panels stack below the call.
- **Moderation feedback:** a forced mute locks the local microphone toggle (label "Muted by host") and shows a dismissible notice, while a forced camera-off simply turns the camera off without locking it — only that user can turn their camera back on, at any time, with their own toggle. Ask-to-unmute / ask-to-turn-on-camera opens `ModerationPrompt` (accept restores the device, dismiss keeps it off); server errors surface as dismissible status notices.
- **Chat:** plain-text messages in order (server-assigned id/timestamp, no history for late joiners, capped at 200 in the client). Disabled globally → composer disabled with "Chat is disabled by a host or co-host."; blocked individually → read-only composer with a read-only explanation while messages from others still arrive.
- **Waiting room:** a non-host visitor waits on `WaitingApproval` ("Waiting for the host to let you in", muted local preview, Leave only — no call controls, participant list, or chat) until a host/co-host admits or rejects them.
- **Ended screen:** `left` and `connection-lost` offer Rejoin; `kicked`, `waiting-rejected`, and `meeting-ended` do not. Ended copy names the moderator/host (`<byName> removed you…`, `<byName> declined your request…`, `<byName> ended the meeting for everyone`, or "You ended the meeting for everyone" for the host).

## Project layout

```
client/
  index.html
  vite.config.ts        port 5173, strictPort, /api + /ws proxies to :3001
  vitest.config.ts      jsdom environment, test/setup.ts
  src/
    main.tsx            entry point (no <StrictMode>; see comment in file)
    App.tsx             React Router routes
    styles.css          dark theme tokens, grid/panel/prompt styles, responsive rules
    lib/
      config.ts         VITE_SERVER_URL / VITE_APP_NAME resolution, REST + WS URL derivation
      api.ts            typed REST helpers (createRoom → { roomId, hostToken }, getRoom with maxParticipants/full/locked/waitingRoomEnabled, getIceServers) and ApiError mapping
      hostToken.ts      sessionStorage host-token read/save/clear with safe fallbacks
      roomLink.ts       room link/code parsing, room paths and share URLs
      displayName.ts    display-name validation/storage helpers
      useStartNewMeeting.ts  create-room-then-navigate action that saves the host token first
    pages/
      LandingPage.tsx   landing page and brand
      RoomPage.tsx      entry states (checking / not found / full / locked), lobby, joining, waiting approval, waiting room, call, ended screen, join rejection routing
    call/
      protocol.ts       TypeScript union mirroring design D5 messages/close codes/roles
      signaling.ts      SignalingClient
      media.ts          local media acquisition/fallbacks, track helpers
      permissions.ts    pure role/target/action permission matrix consumed by the UI
      callState.ts      per-link connection-status logic and timers
      peerLink.ts       per-peer RTCPeerConnection negotiation/ICE/restart
      callSession.ts    mesh engine: Map<peerId, PeerLink>, room state, moderation/chat/waiting/removed handling, notices/prompts
      useCallSession.ts React binding for CallSession
    components/         Lobby, WaitingRoom, WaitingApproval, CallView, VideoTile, ControlBar, StatusPill,
                        StatusNotice, ModerationPrompt, ParticipantList, MeetingSettings, WaitingList,
                        ChatPanel, MeetingPanels, EndedScreen, CopyLinkControl, actions, icons
  test/                 Vitest unit and Testing Library tests (plus fakes/meeting.ts and fakes/webrtc.ts)
```

## Testing

`npm test` runs the Vitest suites in `test/`:

- `config.test.ts`, `roomLink.test.ts`, `api.test.ts`, `displayName.test.ts`, `hostToken.test.ts` — server URL derivation, link/code parsing, REST types/error mapping, name validation/storage, host-token storage and fallbacks.
- `protocol.test.ts`, `permissions.test.ts` — message parsing for the mesh protocol and the full role/target/action permission table.
- `callState.test.ts`, `media.test.ts`, `signaling.test.ts`, `peerLink.test.ts`, `callSession.test.ts`, `useCallSession.test.tsx` — call engine logic with fake timers, fake peer connections, fake transports, and fake meeting events (mesh links, aggregate status, moderation locks/prompts, chat, waiting phase, removed reasons).
- `LandingPage.test.tsx`, `Lobby.test.tsx`, `WaitingRoom.test.tsx`, `WaitingApproval.test.tsx`, `CallView.test.tsx`, `VideoTile.test.tsx`, `ControlBar.test.tsx`, `CopyLinkControl.test.tsx`, `ParticipantList.test.tsx`, `MeetingSettings.test.tsx`, `WaitingList.test.tsx`, `ChatPanel.test.tsx`, `ModerationPrompt.test.tsx`, `EndedScreen.test.tsx` — UI components and interaction states.
- `RoomPage.entry.test.tsx`, `RoomPage.session.test.tsx` — room entry states (checking / full / locked / not found) and the full lobby → waiting approval / waiting / call → ended flow with mocked API and a real `CallSession` over fake signaling/peer links, including moderation, chat, waiting room, kick, and end-meeting flows.

End-to-end tests with real browsers live in `../e2e` (Playwright, Chromium with fake media). `e2e/playwright.config.ts` starts the default unlimited server on port 3001 plus Vite on 5173, and a second optional-cap pair (`MAX_PARTICIPANTS=3`, server on 3002, Vite on 5174) for `capacity-cap.spec.ts`.

## Browser requirements

- A secure context (HTTPS, or `http://localhost`) is required for camera and microphone access. On plain HTTP the app still joins in receive-only mode.
- WebRTC (`RTCPeerConnection`) support is required for media. Modern Chrome, Edge, Firefox, and Safari are supported; the automated E2E suite runs on Chromium.

## Production hosting

Deploy this directory as a static site: build command `npm run build`, output directory `dist`, and an SPA rewrite that sends unknown paths (including `/room/*`) to `/index.html`. Vercel deployments pick up the checked-in `vercel.json` in this directory automatically; a root `vercel.json` supports deploying from the repository root instead. Set `VITE_SERVER_URL` to the separately deployed signaling server's HTTPS origin (for example `https://meeting-signal.onrender.com`) **before building** — Vite inlines it at build time. Leaving it empty only works where a same-origin proxy or server exists (local development); on Vercel the app would request `/api/rooms` from the static host and receive 404. Also add the client's exact origin to the server's `ALLOWED_ORIGINS`. See the root `README.md` for the full deployment runbook.
