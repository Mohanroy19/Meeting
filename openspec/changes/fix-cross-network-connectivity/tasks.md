# Tasks

## 1. Client endpoint validation & WS candidates

- [x] 1.1 Validate `VITE_SERVER_URL`/`VITE_WS_SERVER_URL` in `client/src/lib/config.ts` (valid http/https URL or empty; error names the variable) and add non-throwing `getEndpointConfigError()`; verify existing config tests still pass and new tests cover malformed + wrong-scheme values
- [x] 1.2 Add `wsUrlCandidates()` (WS origin → same-origin → API origin, de-duplicated) in `config.ts`; verify unit tests cover single-origin de-dup and multi-origin ordering
- [x] 1.3 Re-grep client `src`/`index.html` for hardcoded hosts and third-party scripts; verify zero matches (audit evidence for spec requirement)

## 2. Signaling timeout, state reporting & candidate cycling

- [x] 2.1 Add per-attempt connect timeout (default 10s, injectable) to `SignalingClient`: abandon CONNECTING sockets so backoff proceeds; clear timer on open/close/`leave()`; verify with fake-WebSocket + fake-timer tests
- [x] 2.2 Add `connectionState` + `onConnectionStateChange` (`connecting`/`connected`/`reconnecting`/`failed`) and injectable `reconnectDelaysMs`; verify state sequence tests (success, retry-then-success, exhausted retries → `failed`)
- [x] 2.3 Cycle pre-open retries across `wsUrlCandidates()` (explicit `url` option = single candidate, unchanged tests); verify test where primary candidate hangs/fails and secondary connects, queued frames flushed
- [x] 2.4 Run full client test suite; verify no regressions in signaling/call-session tests

## 3. Server origin patterns (CORS + WS upgrade)

- [x] 3.1 Extend `parseOrigins` in `server/src/config.ts` to accept opt-in `scheme://*.suffix[:port]` patterns (invalid patterns are a startup `Configuration error`); add shared `isOriginAllowed()`; verify config tests for exact, pattern, apex-exclusion, port, and invalid-pattern cases
- [x] 3.2 Use `isOriginAllowed` in `server/src/http.ts` CORS and `server/src/ws.ts` upgrade check; verify HTTP integration test (pattern origin gets CORS header, unlisted does not) and WS test (pattern origin upgrades, unlisted gets 403)
- [x] 3.3 Document pattern syntax + warning in `server/.env.example`; verify file renders the exact example origin used in tests

## 4. Connectivity debug panel

- [x] 4.1 Implement `ConnectivityDebugPanel` (resolved API base, WS URL, config error, HTTP probe status/last error, WS probe state via `SignalingClient` with short delays + panel timeout); verify component test with injected probes renders all fields
- [x] 4.2 Mount panel in `App.tsx` gated on `?debug=1` or DEV; verify test that panel is absent without the gate in production mode
- [x] 4.3 Style panel minimally in existing CSS conventions; verify desktop + mobile widths do not overflow (existing responsive tests still pass)

## 5. Docs & verification

- [x] 5.1 Add README section: required production/preview env vars (`VITE_SERVER_URL`, `VITE_WS_SERVER_URL`, `SIGNALING_SERVER_URL`, `ALLOWED_ORIGINS` incl. wildcard pattern) and the `?debug=1` two-network test procedure (home Wi-Fi vs mobile hotspot), noting media-over-TURN is separate; verify every command/URL in the section matches config defaults
- [x] 5.2 Run `npm test` (server + client) and `npm run build`; verify all green
- [x] 5.3 Run `openspec validate "fix-cross-network-connectivity" --strict`; verify it passes
- [x] 5.4 Commit all changes on `main` with a descriptive message ready to push; verify `git status` is clean and the commit contains only this change's files (`dd30bdb`, pushed; Render/Vercel redeploys verified)

## Workflow follow-up

- Archive the change after implementation is verified on two distinct networks (home Wi-Fi vs. mobile hotspot) using the `?debug=1` panel.
- Verify the archived result against the `network-connectivity` spec.
