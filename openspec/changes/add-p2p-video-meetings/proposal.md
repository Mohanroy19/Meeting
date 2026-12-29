# Proposal

## Why

There is no working way for people to meet face-to-face over the web in this project yet. We want a deployed website where one person can start a meeting, share a link, and have others join a live audio/video call in the browser — without installing anything or creating an account. A full-mesh peer-to-peer WebRTC design keeps the media path direct (no SFU) and imposes no fixed participant cap by default, though very large calls are bounded in practice by each browser, CPU, and network. Once more than two people can be in a room, the meeting also needs a host and co-hosts who can keep it safe and orderly: controlling microphones and cameras, managing chat, admitting or rejecting guests, locking the room, removing disruptive participants, and ending the meeting for everyone.

## What Changes

- **New public web app** at `/` with a landing page to start a new meeting or enter a meeting link/code, and a room page at `/room/<roomId>`.
- **Room creation and host authority**: starting a meeting creates a room with an unguessable ID, a shareable link, and a server-issued host token held by the creator's browser tab. The host token is the only way to claim the host role; client-claimed roles are never trusted.
- **No fixed participant cap by default**: the strict two-seat limit is removed, and rooms admit participants without an application-level seat cap so host/co-host moderation, Mute All, chat, and the waiting room work for any number of joined guests. An optional operator setting (`MAX_PARTICIPANTS`; unset or `0` means unlimited, which is the default) can enforce a ceiling and reject later joins with a clear "meeting is full" message. Media remains full-mesh WebRTC, so each participant connects directly to every other and resource use grows with room size; the app does not guarantee usable calls at arbitrary scale, and SFU-based large-scale media routing is out of scope.
- **Host and co-host roles**: the host can promote an admitted participant to co-host or remove the role. Hosts and co-hosts can moderate participants according to server-enforced permission rules; the host alone can assign co-hosts, mute everyone, and end the meeting for everyone.
- **Participant moderation controls**: hosts/co-hosts can force-mute a specific participant and later ask them to unmute, turn off a participant's camera and later ask them to turn it back on, block or unblock a participant's chat, and remove (kick) a participant from the meeting. The host also gets a "Mute All" control. Forced device changes lock the device until the moderator asks to restore it; "ask" requests show a prompt the participant may accept or ignore.
- **Meeting settings**: host/co-hosts can lock the meeting so no new people can join, enable or disable an approval waiting room, and disable or re-enable chat for everyone. Locking does not disturb admitted participants.
- **Waiting room**: when enabled, guests without a host token wait for approval instead of being admitted immediately. Host/co-hosts see the waiting list and can admit or reject each person; rejected visitors see a clear declined screen. Disabling the waiting room admits waiting visitors in arrival order while capacity allows.
- **In-call text chat with moderation**: admitted participants can exchange short text messages (no persistence). Host/co-hosts can disable chat for everyone or block chat for a specific participant; blocked or disabled chat cannot send messages (enforced by the server) and shows a clear notice.
- **End meeting for everyone**: the host can end the meeting for all admitted participants and waiting visitors at once. The room is deleted, everyone is disconnected to an ended screen, and the link reports "Meeting not found".
- **Peer-to-peer media call (full mesh)**: each admitted participant establishes a direct WebRTC audio/video connection with every other admitted participant using STUN (and TURN when configured). Each participant sees the other participants' tiles and their own preview, with microphone and camera toggles, live connection status, participant list, and leave control. Video tiles arrange responsively for groups.
- **Graceful media and connection handling**: camera/microphone permission denial or missing devices degrades to audio-only or receive-only instead of blocking the call; per-peer connection drops are surfaced with retry and the remaining participants stay connected.
- **Signaling server**: a small WebSocket service coordinates room admission, roles, waiting room, chat, moderation commands, and relay of WebRTC session data between participants; media never passes through it. It also exposes room creation, health, availability, and ICE-server configuration endpoints.
- **Ephemeral room lifecycle**: rooms live in server memory; a room with no connected admitted participants is removed after a short grace period so refreshes and quick rejoins work, after which its link reports not found. Host departure promotes a co-host or the longest-present participant so moderation stays available.
- **Automated and manual verification**: unit/integration tests for room, role, waiting-room, chat, and signaling logic; multi-browser end-to-end tests using fake media devices; and a deployment guide for free-tier hosting.

**Out of scope for this change:** accounts and sign-in, SFU/media servers or a scalability guarantee for very large full-mesh calls, persisted chat history or file sharing, screen sharing, recording, scheduling/calendars, reactions/backgrounds, billing, persisted bans, and provisioning TURN credentials (the app supports TURN through configuration, but no provider is bundled).

## Capabilities

### New Capabilities

- `meeting-rooms`: creating a meeting room with a shareable link and host token, joining as a named guest, no fixed participant cap by default (with an optional operator limit), waiting-room admission, lock state, host continuity, room lifecycle/expiry, and clear error states for missing, expired, full, locked, or declined rooms.
- `call-signaling`: the real-time signaling contract between participants and the signaling server — join/waiting handshake, room state snapshots, targeted WebRTC relay between mesh peers, media-state reporting, chat relay, moderation and waiting-room commands, rejection/removal events, and disconnect handling.
- `p2p-media-call`: the browser call experience — lobby preview and device acquisition, direct encrypted audio/video between every pair of participants, group video tiles, participant list, microphone/camera toggles, moderation prompts and lock states, connection-status feedback, in-call chat, and leaving the call.
- `meeting-controls`: host and co-host role management and meeting moderation — assigning/removing co-hosts, remote mute and unmute requests, camera off and camera-on requests, Mute All, chat disable/block controls, kicking participants, locking the meeting, waiting-room admit/reject, and ending the meeting for everyone, with server-enforced permission checks.

### Modified Capabilities

None — this is a greenfield project with no existing specs.

## Impact

- **New code**: `client/` (React + TypeScript + Vite single-page app) and `server/` (Node + TypeScript WebSocket/HTTP service), both extended for group mesh calls, roles, waiting room, chat, and moderation. The repository previously contained only `openspec/` and now also carries the first implementation.
- **New dependencies**: client — React, React Router, Vite, TypeScript, test tooling; server — `ws`, TypeScript, test tooling; end-to-end — Playwright. No database, no media SDK, and no paid service is required for the default setup.
- **Runtime/deployment**: client is a static build suitable for Vercel/Netlify/Cloudflare Pages; server is a long-lived Node process with WebSocket support (Render/Railway/Fly.io). Public HTTPS is required for camera/microphone access. Optional TURN credentials and an optional operator capacity limit are supplied through server environment variables.
- **Compatibility**: current evergreen desktop and mobile browsers with WebRTC support; iOS Safari requires HTTPS. Full-mesh media grows quadratically with participant count, so the absence of a fixed cap is not a scale-out guarantee; large meetings would require an SFU.
