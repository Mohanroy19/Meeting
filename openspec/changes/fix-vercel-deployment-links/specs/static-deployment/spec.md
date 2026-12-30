# Spec Delta

## Purpose

Defines how the Meeting client must behave when served as a static production deployment (for example on Vercel): invite links always carry the deployed page's own origin, direct visits to room URLs load the app instead of a hosting 404, and the build is wired to the separately deployed signaling server.

## ADDED Requirements

### Requirement: Invite links use the current page origin

Every user-facing invite/share link for a room SHALL be built from the current page's origin (`window.location.origin` semantics: scheme, host, and port), never from a hard-coded development origin. Only that user-facing link text/copy value is covered; development tooling defaults outside the shipped client are out of scope.

#### Scenario: Invite link copied on the production deployment
- **WHEN** a user copies the invite link from the lobby or solo waiting room on the deployed site
- **THEN** the copied link starts with the deployed site's origin and ends with `/room/<roomId>`

#### Scenario: Invite link copied in local development
- **WHEN** the same user copies the invite link while running the Vite dev server locally
- **THEN** the copied link uses `http://localhost:5173` because that is the current page origin, and still ends with `/room/<roomId>`

#### Scenario: No hard-coded development origin in shipped links
- **WHEN** the production client bundle's link-building code is inspected or exercised under a non-localhost origin
- **THEN** no invite link contains `localhost` unless the page itself is served from localhost

### Requirement: Direct room visits load the app on the static host

The static hosting configuration SHALL rewrite app routes — in particular `/room/<roomId>` — to the app entry page, so opening or refreshing an invite link directly returns the application and the client-side room flow, not the host's 404 page. Backend and asset paths SHALL remain excluded from the rewrite.

#### Scenario: Guest opens an invite link directly
- **WHEN** a guest opens `https://<deployed-client-origin>/room/<roomId>` in a fresh tab
- **THEN** the response is the app HTML (HTTP 200) and the room entry flow starts

#### Scenario: Room page is refreshed mid-flow
- **WHEN** a user refreshes while on `/room/<roomId>`
- **THEN** the app loads again on the same route instead of a hosting error page

#### Scenario: Backend and asset paths are not rewritten
- **WHEN** the static host receives `/api/...`, `/assets/...`, `/health`, or `/ws` requests
- **THEN** they are not rewritten to the app entry page by the SPA fallback

### Requirement: Production build targets the deployed signaling server

A production client build SHALL talk to the separately deployed signaling server configured at build time, and the documented deployment contract SHALL require the server to allow the exact deployed client origin. The static host MUST NOT be expected to serve `/api/rooms` itself.

#### Scenario: Production New meeting reaches the signaling server
- **WHEN** a user on the deployed site creates a meeting
- **THEN** the browser calls the configured signaling server origin for room creation and opens its `/ws` endpoint there

#### Scenario: Server rejects a non-allowed client origin
- **WHEN** the deployed client origin has not been added to the signaling server's allowed origins
- **THEN** HTTP/WebSocket access from that origin fails visibly (CORS/403) rather than silently falling back to the static host

### Requirement: Production link behavior is regression-tested

Automated tests SHALL cover origin-derived invite links and the presence of the SPA rewrite in both Vercel configurations, so a future refactor cannot reintroduce a hard-coded origin or drop the `/room/*` fallback unnoticed.

#### Scenario: Invite-link tests run under a non-default origin
- **WHEN** the client test suite runs with a page origin other than `http://localhost:5173`
- **THEN** share-link assertions expect that origin and pass without code changes to link building

#### Scenario: Vercel rewrite configuration is checked
- **WHEN** the test suite reads the root and client `vercel.json` files
- **THEN** each contains a rewrite that sends app routes (including `/room/...`) to `/index.html` while excluding `/api/`, `/assets/`, `/health`, and `/ws`
