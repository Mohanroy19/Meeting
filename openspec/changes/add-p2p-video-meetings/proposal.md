# Proposal

## Why

There is no working way for two people to meet face-to-face over the web in this project yet. We want a deployed website where one person can start a meeting, share a link, and have a second person join a live audio/video call in the browser — without installing anything or creating an account. Starting with two-person calls keeps the media path direct (peer-to-peer WebRTC, no SFU) so the first version is genuinely usable end to end rather than a mockup.

## What Changes

- **New public web app** at `/` with a landing page to start a new meeting or enter a meeting link/code, and a room page at `/room/<roomId>`.
- **Room creation and joining**: starting a meeting creates a room with an unguessable ID and a shareable link; the creator can copy the link while waiting. Guests open the link, enter a display name, and join once.
- **Two-participant limit**: a room accepts at most two connected participants; a third attempt is rejected with a clear "meeting is full" message. Unknown or expired rooms show a "meeting not found" message.
- **Peer-to-peer media call**: once two people are in the room, the browsers establish a direct WebRTC connection carrying audio and video (via configured STUN, and TURN when configured). Each participant sees the other's tile and their own preview, with microphone and camera toggles that the other side can see, live connection status, and a leave control.
- **Graceful media and connection handling**: camera/microphone permission denial or missing devices degrades to audio-only or receive-only instead of blocking the call; connection drops are surfaced and the remaining participant returns to a waiting state.
- **Signaling server**: a small WebSocket service pairs the two participants in a room and relays session descriptions, ICE candidates, media-state changes, and presence events; media never passes through it. It also exposes room creation, health, and ICE-server configuration endpoints.
- **Ephemeral room lifecycle**: rooms live in server memory; a room with no connected participants is removed after a short grace period so refreshes and quick rejoins work, after which its link reports not found.
- **Automated and manual verification**: unit tests for room/signaling logic, a two-browser end-to-end call test using fake media devices, and a deployment guide for free-tier hosting.

**Out of scope for this change:** accounts and sign-in, calls with more than two participants, SFU/media servers, in-call chat, screen sharing, recording, scheduling/calendars, reactions/backgrounds, billing, and provisioning TURN credentials (the app supports TURN through configuration, but no provider is bundled).

## Capabilities

### New Capabilities

- `meeting-rooms`: creating a meeting room with a shareable link, joining as a named guest, the two-participant capacity limit, and room lifecycle/expiry behavior with clear error states for missing, expired, or full rooms.
- `call-signaling`: the real-time pairing contract between participants and the signaling server — join handshake, presence notifications, relay of WebRTC session data and media state, rejection responses, and disconnect handling.
- `p2p-media-call`: the browser call experience — lobby preview and device acquisition, establishing the direct audio/video connection, remote and local video tiles, microphone/camera toggles with remote indicators, connection-status feedback, and leaving the call.

### Modified Capabilities

None — this is a greenfield project with no existing specs.

## Impact

- **New code**: `client/` (React + TypeScript + Vite single-page app) and `server/` (Node + TypeScript WebSocket/HTTP service). The repository currently contains only `openspec/`.
- **New dependencies**: client — React, React Router, Vite, TypeScript, test tooling; server — `ws`, TypeScript, test tooling; end-to-end — Playwright. No database, no media SDK, and no paid service is required for the default setup.
- **Runtime/deployment**: client is a static build suitable for Vercel/Netlify/Cloudflare Pages; server is a long-lived Node process with WebSocket support (Render/Railway/Fly.io). Public HTTPS is required for camera/microphone access. Optional TURN credentials are supplied through server environment variables.
- **Compatibility**: current evergreen desktop and mobile browsers with WebRTC support; iOS Safari requires HTTPS.
