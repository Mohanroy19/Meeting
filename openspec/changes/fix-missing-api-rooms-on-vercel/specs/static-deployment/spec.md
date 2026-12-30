# Spec Delta

## ADDED Requirements

### Requirement: Same-origin room API returns JSON on the deployed site

Requests to `/api/rooms` on the deployed client origin SHALL reach the deployed signaling server and return JSON — never the static host's HTML 404 page. This applies to production and preview deployments alike.

#### Scenario: New meeting on the deployed site
- **WHEN** a user clicks **New meeting** on the deployed site
- **THEN** `POST /api/rooms` returns `201` with JSON `{ roomId, hostToken }` and the app navigates to the room

#### Scenario: Room lookup for an unknown code
- **WHEN** `GET /api/rooms/<unknown-id>` is requested from the deployed origin
- **THEN** the response is JSON `404 { "error": "room-not-found" }`, parseable by the client, not an HTML error page

#### Scenario: Room lookup for an existing room
- **WHEN** `GET /api/rooms/<roomId>` is requested for a room just created through the deployed origin
- **THEN** the response is `200` JSON room info consistent with the signaling server's state

### Requirement: Room creation errors stay structured JSON

Validation, rate-limit, and capacity failures from room creation SHALL surface as structured JSON errors through the deployed origin, preserving the existing status codes the client maps to user messages.

#### Scenario: Creation rate limit reached
- **WHEN** room creation exceeds the per-IP limit through the deployed origin
- **THEN** the response is `429` JSON and the client shows its rate-limit message

#### Scenario: Server at room capacity
- **WHEN** the signaling server is at its room capacity
- **THEN** the response is `503` JSON and the client shows its capacity message

### Requirement: API routing does not break app routes

Adding the API route SHALL NOT break the SPA fallback: app routes such as `/room/<roomId>` still serve `index.html`, and only `/api/*` (and, if proxied, `/ws`) leave the static host's origin handling.

#### Scenario: Invite link opened directly after the fix
- **WHEN** a guest opens the deployed origin's `/room/<roomId>` URL directly
- **THEN** the app HTML loads (HTTP 200) and the room entry flow starts

#### Scenario: Static assets still served locally
- **WHEN** the deployed site requests its JavaScript/CSS assets
- **THEN** they are served by the static host, not proxied to the signaling server

### Requirement: Signaling connects from the deployed site

After room creation succeeds from the deployed origin, the browser SHALL be able to open the `/ws` signaling connection used by the call (whether same-origin-proxied or direct to the signaling server, per the design decision) and join the room.

#### Scenario: Host joins the created room over WebSocket
- **WHEN** the host lands on `/room/<roomId>` after a successful creation
- **THEN** the WebSocket connects and the host reaches the lobby/waiting state for that room

#### Scenario: Guest joins the same room from a second browser
- **WHEN** a guest opens the invite link and joins
- **THEN** both participants reach the connected call state

### Requirement: Room API has an automated smoke check

A repeatable smoke check SHALL exercise create + lookup against a configurable base URL and fail on non-JSON or non-2xx responses, runnable locally and against preview/production deployments.

#### Scenario: Smoke check passes against a healthy deployment
- **WHEN** the smoke script runs against a deployed origin whose backend is reachable
- **THEN** it creates a room, reads it back, prints the room ID/status, and exits 0

#### Scenario: Smoke check catches the original 404 bug
- **WHEN** the smoke script runs against an origin where `/api/rooms` is not routed to the backend
- **THEN** it reports the HTML/404 response and exits non-zero
