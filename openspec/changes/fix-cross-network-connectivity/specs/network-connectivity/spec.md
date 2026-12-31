# Spec Delta

## Purpose

Users on restrictive or different networks can still join meetings, and when they cannot, the app shows resolved endpoints and the concrete failure instead of hanging silently.

## ADDED Requirements

### Requirement: Endpoint configuration is validated with clear errors
Resolved API and WebSocket origins SHALL be derived from environment configuration (`VITE_SERVER_URL`, `VITE_WS_SERVER_URL`) or same-origin defaults, with no hardcoded hostnames in client source. A malformed or non-HTTP(S) configured origin SHALL produce a configuration error naming the offending variable.

#### Scenario: Valid configuration resolves endpoints
- **WHEN** `VITE_SERVER_URL`/`VITE_WS_SERVER_URL` are valid origins (or unset)
- **THEN** REST calls use the configured origin (or same-origin) and the WebSocket URL uses the WS origin (or same-origin) with the `/ws` path

#### Scenario: Malformed configured origin is reported
- **WHEN** a configured server origin is not a valid HTTP(S) URL
- **THEN** resolving endpoints fails with an error that names the offending variable, visible in diagnostics instead of a silent hang

### Requirement: Signaling connection attempts time out and back off
Each pre-open signaling attempt SHALL be bounded by a connect timeout; a socket still connecting at timeout is abandoned and the existing bounded exponential-backoff retry proceeds. Once a socket has opened, closes SHALL still be reported immediately (existing behavior).

#### Scenario: Hung handshake is abandoned and retried
- **WHEN** a WebSocket handshake stays in CONNECTING past the connect timeout (e.g. firewall drops packets)
- **THEN** the attempt is closed locally and the next backoff retry runs against the next candidate

#### Scenario: Post-open close is reported immediately
- **WHEN** an opened signaling socket closes
- **THEN** no silent reconnect is attempted and the close is reported once, as before

### Requirement: Signaling state is reported
The signaling layer SHALL report connection state transitions (`connecting`, `connected`, `reconnecting`, `failed`) to observers, reaching `failed` only after bounded retries are exhausted.

#### Scenario: State transitions are observable
- **WHEN** a client connects, drops pre-open and retries, or exhausts retries
- **THEN** observers see `connecting`/`connected`, `reconnecting`, or `failed` respectively, in order

### Requirement: Secondary signaling origin fallback
When multiple distinct signaling origins can be derived (configured WS origin, same-origin, configured API origin), pre-open retries SHALL cycle through the candidates so a blocked primary origin does not prevent joining via a secondary one.

#### Scenario: Primary origin blocked, secondary works
- **WHEN** the primary WS origin refuses/hangs but the same-origin WS endpoint accepts connections
- **THEN** a retry against the secondary candidate connects and queued frames are flushed

### Requirement: Origin patterns for deployed frontends
`ALLOWED_ORIGINS` SHALL continue to accept exact origins and MAY additionally accept wildcard-subdomain patterns such as `https://*.vercel.app`. The same matching SHALL govern HTTP CORS headers and WebSocket upgrade authorization. Patterns are opt-in by the operator.

#### Scenario: Preview origin matches wildcard pattern
- **WHEN** `ALLOWED_ORIGINS` contains `https://*.vercel.app` and a request arrives from `https://meeting-git-feature.vercel.app`
- **THEN** CORS headers are emitted for that origin and the WebSocket upgrade is allowed

#### Scenario: Unlisted origin is still rejected
- **WHEN** an origin matches no exact entry and no pattern
- **THEN** no CORS header is emitted and the WebSocket upgrade is rejected with 403, as before

### Requirement: Core flows do not depend on third parties
Room creation, room lookup, joining, and call signaling SHALL NOT depend on analytics, error-reporting, or other third-party network requests, so content blockers (`ERR_BLOCKED_BY_CLIENT`) cannot break them.

#### Scenario: Third-party requests blocked
- **WHEN** a browser extension or network filter blocks third-party/analytics requests
- **THEN** creating a room and joining a call still work using only first-party/API/signaling requests

### Requirement: Connectivity debug panel
A debug panel SHALL be available when the `debug=1` query parameter is present (and in development builds). It SHALL display the resolved API base, resolved WebSocket URL, any configuration error, the last HTTP probe status/error, and the last WebSocket probe state.

#### Scenario: Panel reveals resolved endpoints on a failing network
- **WHEN** a user opens the app with `?debug=1` on a network where joining fails
- **THEN** the panel shows the exact API base and WS URL in use plus the probe outcome that explains the failure

#### Scenario: Panel is absent by default
- **WHEN** the app is opened without `?debug=1` in a production build
- **THEN** no debug panel is rendered and normal UX is unchanged
