# Meeting client

Browser app for the two-person meeting service: React 19 + TypeScript + Vite + React Router, plain CSS. Start a meeting on the landing page, share the `/room/<roomId>` link, preview your camera in the lobby, and talk over a direct WebRTC connection.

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
| `/` | Landing page: **New meeting** (`POST /api/rooms` → `/room/<roomId>`) and **Join a meeting** (pasted link or room code). |
| `/room/:roomId` | Room page: checking → not found / full / lobby → waiting or call → ended. |
| anything else | Redirects to `/`. |

## Project layout

```
client/
  index.html
  vite.config.ts        port 5173, strictPort, /api + /ws proxies to :3001
  vitest.config.ts      jsdom environment, test/setup.ts
  src/
    main.tsx            entry point (no <StrictMode>; see comment in file)
    App.tsx             React Router routes
    styles.css          dark theme tokens and all component styles
    lib/
      config.ts         VITE_SERVER_URL / VITE_APP_NAME resolution, REST + WS URL derivation
      api.ts            typed REST helpers (createRoom, getRoom, getIceServers) and ApiError mapping
      roomLink.ts       room link/code parsing, room paths and share URLs
      useStartNewMeeting.ts  create-room-then-navigate action shared by landing and room screens
    pages/
      LandingPage.tsx   landing page and brand
      RoomPage.tsx      room entry states, lobby, waiting/call views, ended screen
    call/               WebRTC call engine: signaling client, local media, PeerLink, CallSession hook
    components/         lobby, waiting room, call view, video tiles, controls, ended screen
  test/                 Vitest unit and Testing Library tests
```

## Testing

`npm test` runs the Vitest suites in `test/`:

- `config.test.ts`, `roomLink.test.ts`, `api.test.ts`, `displayName.test.ts` — server URL derivation, link/code parsing, REST error mapping, name validation/storage.
- `LandingPage.test.tsx`, `Lobby.test.tsx`, `WaitingRoom.test.tsx`, `CallView.test.tsx`, `VideoTile.test.tsx`, `ControlBar.test.tsx`, `CopyLinkControl.test.tsx`, `EndedScreen.test.tsx` — UI components and interaction states.
- `RoomPage.entry.test.tsx`, `RoomPage.session.test.tsx` — room entry states and the full lobby → waiting/call → ended flow with mocked API and a real `CallSession` over fake signaling/peer links.
- `callState.test.ts`, `media.test.ts`, `signaling.test.ts`, `peerLink.test.ts`, `callSession.test.ts`, `useCallSession.test.tsx` — call engine logic with fake timers, fake peer connections, and fake transports.

End-to-end tests with real browsers live in `../e2e` and run against the dev server on port 5173 plus the signaling server on port 3001.

## Browser requirements

- A secure context (HTTPS, or `http://localhost`) is required for camera and microphone access. On plain HTTP the app still joins in receive-only mode.
- WebRTC (`RTCPeerConnection`) support is required for media. Modern Chrome, Edge, Firefox, and Safari are supported; the automated E2E suite runs on Chromium.

## Production hosting

Deploy this directory as a static site: build command `npm run build`, output directory `dist`, and an SPA rewrite that sends unknown paths (including `/room/*`) to `/index.html`. Vercel deployments pick up the checked-in `vercel.json` in this directory automatically; a root `vercel.json` supports deploying from the repository root instead. Set `VITE_SERVER_URL` to the separately deployed signaling server's HTTPS origin (for example `https://meeting-signal.onrender.com`) **before building** — Vite inlines it at build time. Leaving it empty only works where a same-origin proxy or server exists (local development); on Vercel the app would request `/api/rooms` from the static host and receive 404. Also add the client's exact origin to the server's `ALLOWED_ORIGINS`. See the root `README.md` for the full deployment runbook.
