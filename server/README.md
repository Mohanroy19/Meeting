# Meeting server

HTTP API + WebSocket signaling service for the two-person meeting app. It pairs two participants per room and relays WebRTC session data; media never passes through this server. Rooms live in memory — there is no database.

## Requirements

- Node.js 20 or newer to run the compiled server (`npm start`). For development and tests, Node 24 LTS (24.15 or newer) is recommended; Vitest 5's engine range also covers Node 22.12+ and 26+. Verified on Node 25.2.1, where npm prints non-fatal `EBADENGINE` warnings for dev tooling.
- npm

## Commands

```bash
npm install        # install dependencies
npm run dev        # start with file watching via tsx (default port 3001)
npm run build      # type-check and compile src/ to dist/
npm start          # run the compiled server (node dist/index.js)
npm test           # run unit and integration tests with Vitest
npm run test:watch # run tests in watch mode
```

The server reads configuration from environment variables (see below). With no variables set it listens on port `3001` and accepts browser connections from `http://localhost:5173`.

To run with an env file: `node --env-file=.env dist/index.js` (after `npm run build`), or set variables in your shell / hosting dashboard.

## Environment variables

Defined in `src/config.ts` and listed with defaults in `.env.example`. Invalid values stop the server at startup with a `Configuration error: ...` message.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3001` | Port for the HTTP API and WebSocket server. `0` picks a free port. |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated exact browser origins allowed for CORS and WebSocket upgrades. Entries are normalized to their origin (a trailing slash is fine; paths are rejected). |
| `ROOM_GRACE_MS` | `600000` | How long an empty room stays joinable before removal (10 minutes). While at least one participant is connected a room never expires. |
| `MAX_ROOMS` | `5000` | Hard cap on rooms held in memory. Creation beyond the cap returns `503`. |
| `ROOM_CREATE_LIMIT_PER_MINUTE` | `60` | Per-IP fixed-window limit on room creation. Exceeding it returns `429`. |
| `STUN_URLS` | `stun:stun.l.google.com:19302` | Comma-separated STUN URLs (`stun:` or `stuns:`) returned to browsers. |
| `TURN_URLS` | unset | Comma-separated TURN URLs (`turn:` or `turns:`). Must be set together with the two credentials below to enable TURN. |
| `TURN_USERNAME` | unset | TURN credential username. |
| `TURN_CREDENTIAL` | unset | TURN credential password. |

TURN is all-or-nothing: setting any of `TURN_URLS`, `TURN_USERNAME`, or `TURN_CREDENTIAL` without the other two is a startup error. When all three are present, `/api/ice-servers` includes the TURN entry.

## REST API

All responses are JSON with `Cache-Control: no-store`. CORS headers (`Access-Control-Allow-Origin`, `Vary: Origin`) are emitted only when the request's `Origin` is listed in `ALLOWED_ORIGINS`; `OPTIONS` preflight requests are answered with `204`.

### `GET /health`

Liveness probe used by hosting platforms.

```json
200 { "status": "ok" }
```

### `POST /api/rooms`

Creates an empty room with a random 128-bit identifier (`randomBytes(16).toString("base64url")`, 22 URL-safe characters) and starts its grace-period expiry timer.

| Status | Body | When |
|---|---|---|
| `201` | `{ "roomId": "<22 chars>" }` | Room created |
| `429` | `{ "error": "rate-limited" }` | Per-IP creation limit exceeded for the current one-minute window |
| `503` | `{ "error": "capacity" }` | `MAX_ROOMS` rooms already exist |

The client IP is taken from the first `X-Forwarded-For` entry when present (hosting proxies), otherwise from the socket address.

### `GET /api/rooms/:roomId`

Room availability check used when a room page loads. Does not expose names.

| Status | Body |
|---|---|
| `200` | `{ "roomId": "...", "participantCount": 0, "full": false }` |
| `404` | `{ "error": "room-not-found" }` |

`full` is advisory: the WebSocket admission is authoritative because a room can fill between this request and joining. Unknown paths return `404 { "error": "not-found" }`.

### `GET /api/ice-servers`

ICE server list for `RTCPeerConnection`, built from `STUN_URLS` plus TURN when configured.

```json
200 {
  "iceServers": [
    { "urls": ["stun:stun.l.google.com:19302"] },
    { "urls": ["turn:turn.example.com:3478"], "username": "alice", "credential": "s3cret" }
  ]
}
```

Credentials stay in server environment variables and are never baked into the client bundle.

## WebSocket signaling

Endpoint: `ws(s)://<server>/ws` (same host and port as the REST API). One JSON object per text frame; every frame is validated with zod and unknown keys are stripped.

### Upgrade rules

- The HTTP `upgrade` request path must be `/ws`; any other path gets `404` before upgrading.
- The request must carry an `Origin` header that exactly matches an entry in `ALLOWED_ORIGINS`; a missing or unlisted origin gets `403` before upgrading. Non-browser clients must send an allowed `Origin` header.
- The WebSocket server is configured with `maxPayload` 256 KiB as a hard backstop.

### Client → server messages

| `type` | Fields | Notes |
|---|---|---|
| `join` | `roomId`, `name` | Must be the first admitted message. `name` is trimmed and measured in Unicode code points (1–40). |
| `leave` | — | Graceful departure; the server replies by closing with `1000`. |
| `offer` | `sdp` (string) | Relayed to the peer as `{ type, from, sdp }`. |
| `answer` | `sdp` (string) | Relayed to the peer as `{ type, from, sdp }`. |
| `ice-candidate` | `candidate: { candidate, sdpMid, sdpMLineIndex, usernameFragment? }` | Relayed to the peer as `{ type, from, candidate }`. `sdpMid` and `sdpMLineIndex` may be `null`; `usernameFragment` is optional or `null`. |
| `media-state` | `audioEnabled`, `videoEnabled` (booleans) | Stored on the participant, then relayed to the peer. |
| `restart-request` | — | Asks the peer (the offerer) to restart ICE; relayed as `{ type, from }`. |

### Server → client messages

| `type` | Fields |
|---|---|
| `joined` | `roomId`, `self: { id, name }`, `peer: { id, name, mediaState } \| null` |
| `peer-joined` | `peer: { id, name, mediaState }` |
| `peer-left` | `peerId` |
| `offer` / `answer` | `from`, `sdp` |
| `ice-candidate` | `from`, `candidate` |
| `media-state` | `from`, `audioEnabled`, `videoEnabled` |
| `restart-request` | `from` |
| `error` | `code`, `message` |

`mediaState` is `{ audioEnabled: boolean, videoEnabled: boolean }` and starts as both `true` when a participant is admitted.

### Admission and routing rules

- **Join failures:** the server sends `error` (`room-not-found` | `room-full` | `invalid-name`) and closes with the matching close code below. Nobody is enrolled and existing participants are not notified. The room is checked before the name.
- **First join in a room:** the client receives `joined` with `peer: null`.
- **Second join in a room:** the newcomer receives `joined` with the existing participant in `peer` (including that participant's latest `mediaState`), and the existing participant receives `peer-joined`.
- **Offer / answer / restart-request while alone:** the sender receives `error` with code `no-peer` and nothing is relayed.
- **ICE candidate while alone:** silently dropped; no error, and the sender stays connected.
- **Media state while alone:** stored on the participant (so a later newcomer's snapshot sees it); no response is sent.
- **Valid non-`join` message before admission:** answered with `error` code `not-joined` and dropped; the connection stays open and may still send a valid `join`.
- **Malformed, unrecognized, or invalidly structured frame:** `error` code `invalid-message`; if the sender has not completed a valid join, the connection is closed with `4000`. Repeated errors from an admitted participant do not change room state or affect the peer. A second `join` from an admitted participant is answered with `invalid-message`.
- **Presence scope:** `peer-joined` and `peer-left` go only to the other seat in the same room. Nothing is ever relayed between different rooms.

### Error codes

| Code | Default message | When |
|---|---|---|
| `room-not-found` | Meeting not found | `join` for a room that does not exist (or has expired) |
| `room-full` | Meeting is full | `join` when two participants are already connected |
| `invalid-name` | Display name must be between 1 and 40 characters | `join` with a blank or over-long name |
| `not-joined` | Join a room before sending signaling messages | Valid non-`join` message sent before admission |
| `no-peer` | The other participant is not in the meeting | `offer`, `answer`, or `restart-request` sent while alone |
| `invalid-message` | Invalid signaling message | Malformed JSON, binary frame, unknown `type`, or schema failure |
| `message-too-large` | Signaling message exceeds the 64 KiB limit | Text frame larger than 64 KiB |

### Close codes

| Code | Meaning |
|---|---|
| `1000` | Explicit `leave` (reason `Left`). The participant is removed and the peer (if any) receives `peer-left`. |
| `1009` | Frame exceeded the 256 KiB WebSocket hard limit; the socket is closed and the participant cleaned up. |
| `4000` | First valid frame was not a valid `join` (malformed JSON, binary, unknown type, schema failure, or oversized first frame). Error `invalid-message` or `message-too-large` is sent first. |
| `4001` | Join rejected: room not found (after `error` `room-not-found`). |
| `4002` | Join rejected: room full (after `error` `room-full`). |
| `4003` | Join rejected: invalid name (after `error` `invalid-name`). |

### Size limits

- **64 KiB (`65536` bytes) application limit:** checked on the raw frame before parsing. Frames over the limit are answered with `error` `message-too-large` and never parsed or relayed; an admitted participant stays connected, while an unadmitted connection is closed with `4000`.
- **256 KiB (`262144` bytes) hard limit:** configured on `WebSocketServer` (`maxPayload`). Bigger frames close the socket with `1009`; the participant is cleaned up and the peer receives `peer-left`.

### Heartbeat and departure

- The server pings every 10 seconds (`heartbeatIntervalMs` in config, injectable for tests). A socket that has not sent a pong since the previous ping is terminated, so dead connections are detected in at most about 20 seconds — within the 30-second cleanup requirement. Browsers answer pings automatically.
- One idempotent cleanup path handles explicit `leave`, socket `close`, socket `error`, and heartbeat termination: the participant is removed, the remaining participant receives `peer-left` with the departed `peerId`, the seat becomes available immediately, and an emptied room returns to its grace-period expiry timer. A removed participant receives no further room events.
- Signaling state is in memory only: restarting the server drops all rooms and connections. Clients re-check the room and show "Meeting not found" when that happens.

## Project layout

```
server/
  src/
    index.ts     bootstrap: load config, start HTTP+WS server, handle shutdown
    server.ts    createServer(config) factory (testable, ephemeral ports)
    http.ts      REST routes and CORS
    ws.ts        WebSocket upgrade handling, connection lifecycle, message routing
    rooms.ts     in-memory RoomRegistry (rooms, seats, grace-period expiry, rate limits)
    protocol.ts  zod schemas, message types, error and close codes, size limits
    config.ts    environment parsing and validation, ICE server building
  test/          Vitest unit and integration suites
```
