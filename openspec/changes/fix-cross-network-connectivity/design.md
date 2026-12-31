# Design

## Context

See proposal.md for motivation. Audit findings that shape this design:

- Endpoints are already env-driven (`client/src/lib/config.ts`: `VITE_SERVER_URL`, `VITE_WS_SERVER_URL`, same-origin derivation); no hardcoded `localhost`/LAN IPs exist in client `src` (one comment mentions the dev proxy).
- `SignalingClient` already has bounded pre-open backoff (~55s total, sized for Render cold starts) but no per-attempt connect timeout, no state reporting, and a single fixed URL.
- Server origin checks are exact-match `Set` lookups in both `http.ts` (CORS) and `ws.ts` (upgrade); `parseOrigins` rejects anything that is not a plain origin, so Vercel preview URLs cannot be allowlisted without enumerating them.
- No analytics/Sentry/third-party scripts exist in the client (`src` grep + `index.html` clean); `ERR_BLOCKED_BY_CLIENT` in past runs was extension noise with no app dependency.
- Cross-network *media* failure is TURN/NAT (handled separately by Metered TURN fetch); this change covers API/signaling reachability and diagnosability, not media relaying.

## Goals / Non-Goals

**Goals:**
- A hung WebSocket handshake on a restrictive network advances the existing backoff instead of stalling indefinitely.
- Retries can reach a secondary signaling origin when the primary is blocked.
- Operators can allowlist Vercel preview origins with one pattern entry.
- A phone user on a failing network can see resolved endpoints + probe results from the device.

**Non-Goals:**
- HTTP long-polling signaling transport (backend has no polling endpoint; secondary WS origin is the fallback transport). Revisit only if a network blocks all WS origins.
- Changing exact-origin defaults, the signaling protocol, or post-open close semantics.
- Adding any analytics/error-reporting dependency.
- Guaranteeing media connectivity across networks (TURN's job).

## Decisions

**Per-attempt connect timeout inside SignalingClient.** On `connect()`, arm a timer (default 10s, injectable for tests/probes); if the socket is still CONNECTING when it fires, close it locally so the existing `onclose` path schedules the next backoff attempt. Clear the timer on open/close/`leave()`. Alternative considered: relying on browser TCP timeouts — rejected because dropped-SYN networks can hang for minutes, past the whole retry window.

**Candidate WS origins cycled by retry index.** `wsUrlCandidates()` derives, in order: configured WS origin URL, same-origin URL, configured API origin URL — de-duplicated. Retry *n* uses candidate `n % candidates.length`. An explicit `url` option (tests/internal) yields a single candidate, preserving existing test behavior. Post-open semantics unchanged (no silent reconnect), so server-side join state is never orphaned by candidate switching.

**State reporting via optional callback.** `SignalingClient` gains `onConnectionStateChange(state)` and a `connectionState` getter with states `connecting | connected | reconnecting | failed`. `failed` fires exactly when the final close is reported (existing `onClose` point). The call session does not need it yet; the debug panel's probe does. Alternative (polling `readyState`) rejected as less testable.

**Injectable reconnect delays.** Options accept a `reconnectDelaysMs` override so the debug probe can fail fast (short schedule + panel-side overall timeout) instead of replaying the full ~55s cold-start window.

**Origin patterns share one matcher.** `ALLOWED_ORIGINS` entries may be exact origins or `scheme://*.suffix[:port]` patterns, validated at startup in `parseOrigins` (bad patterns are `Configuration error`, consistent with existing strictness). A single exported `isOriginAllowed(origin, allowedOrigins)` in server `config.ts` is used by both HTTP CORS and the WS upgrade check, replacing the two `Set` lookups. Matching: exact string, or pattern where scheme matches, host ends with `.suffix` (apex itself does not match), and port matches (default ports normalized). Patterns are stored verbatim in config (not normalized through `URL.origin`, which would mangle `*`).

**Config validation at resolution.** `getServerUrl`/`getWsServerUrl` validate non-empty values parse as `http:`/`https:` URLs and throw an `Error` naming the variable (e.g. `Invalid VITE_SERVER_URL "...": …`). `wsUrl()` already throws on `new URL` for bad input; this makes the message actionable before that point. Also export the validation as a non-throwing checker for the debug panel (`getEndpointConfigError()`), so the panel can display it without crashing the app. Existing trim/trailing-slash behavior is preserved.

**Debug panel as a probed, injectable component.** New `ConnectivityDebugPanel` rendered by `App` only when `?debug=1` is in the URL or `import.meta.env.DEV`. It shows resolved API base (`getServerUrl() || "(same-origin)"`), `wsUrl()`, config error if any, and runs two probes on demand (and once on mount): HTTP `GET <api>/api/ice-servers` recording status/last error, and a WS probe using a real `SignalingClient` with short reconnect delays + panel timeout, recording the last reported state, then `leave()`. Probe functions are injectable props for component tests (mock `fetch`/`WebSocket`-free).

## Risks / Trade-offs

- [Connect timeout aborts slow-but-legit cold starts] → 10s per attempt × existing ~55s backoff window still exceeds the ~50s free-tier wake; each retry is a fresh attempt.
- [Wildcard origin pattern widens trust] → opt-in only, never a default; suffix requires a subdomain (apex excluded); documented with a warning in `.env.example`/README. Operators who don't need previews simply don't set it.
- [Candidate cycling flaps between origins] → only pre-open; once open, no switching (existing invariant). Candidates are de-duplicated, commonly 1–2.
- [Debug panel leaks config in production when `?debug=1` added by anyone] → values shown are public-by-design (they are in the JS bundle/WS URL anyway); panel performs only read probes and opens no room/signaling session beyond a bare probe socket it immediately leaves.
- [Validation throws where previously silent] → previously `new URL()` threw an opaque error at the same call sites; now the message names the variable. Same-origin empty config unaffected.

## Migration Plan

1. Land client + server changes together; server change is backward compatible (exact origins unchanged).
2. Deploy signaling server (Render) and client (Vercel) as usual; no env changes required.
3. Optional: add `https://*.vercel.app` to Render `ALLOWED_ORIGINS` if preview deployments must call the signaling server directly.
4. Rollback: revert the commit; patterns/candidates/timeout are additive. Config validation rollback restores prior (opaque) behavior only for malformed env values, which are already broken today.

## Open Questions

- None blocking. HTTP polling fallback intentionally deferred (see Non-Goals).
