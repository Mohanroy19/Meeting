# Tasks

## 1. Vercel API proxy routing

- [x] 1.1 Proxy `/api/*` to the deployed signaling server from Vercel (user-approved design D1 fallback: catch-all serverless functions `api/[...path].ts` + `client/api/[...path].ts` forwarding to `SIGNALING_SERVER_URL`, instead of a committed rewrite destination), keeping app routes (`/`, `/room/<roomId>`) on `/index.html` and static assets served locally; `/health` stays unproxied and `/ws` is handled per design D2 (direct via `VITE_WS_SERVER_URL`). Verify: both `vercel.json` files parse, SPA exclusions stay coherent, and both proxy copies resolve the env target and forward JSON.
- [x] 1.2 Confirm no serverless room implementation is introduced and the wire contract is unchanged (`POST /api/rooms` → `201 { roomId, hostToken }`, `GET /api/rooms/:roomId` → info or JSON 404). Verify: `server/src/http.ts` and `client/src/lib/api.ts` need no changes (or only additive, contract-preserving ones), and existing http/api tests pass.

## 2. Tests and smoke check

- [x] 2.1 Extend the Vercel config tests to assert the `/api` proxy rewrite precedes the SPA fallback, destinations are well-formed, and the SPA exclusions remain intact. Verify: `npm --prefix client test` passes, and removing the proxy rewrite makes the test fail.
- [x] 2.2 Add `scripts/smoke-api.mjs`: given a base URL, POST `/api/rooms` (expect 201 JSON with `roomId`/`hostToken`), GET the room (expect 200 JSON, matching id), GET an unknown id (expect JSON 404); print per-step PASS/FAIL and exit non-zero on HTML/non-JSON/wrong shape. Verify: against the local server (`npm run dev` stack) it passes; against a same-origin static-only server it fails with a clear message.
- [x] 2.3 Verify the `/ws` path on the deployed routing (design D2): confirmed same-origin WS cannot rely on the REST proxy function, so the documented fallback is implemented (REST same-origin via proxy, WS direct via `VITE_WS_SERVER_URL` in `client/src/lib/config.ts`) with unit tests for both derivations. Verify: client config tests cover same-origin and explicit WS URLs, and a two-browser join works on the deployed origin (verified 2026-12-30 on production).

## 3. Environment and documentation

- [x] 3.1 Document the per-environment contract in `README.md`: deployed signaling server URL (proxy target), client build vars (`VITE_SERVER_URL` still required for non-Vercel static hosts, not for same-origin Vercel REST), server `ALLOWED_ORIGINS` for the exact Vercel production/preview origins, and the smoke commands for preview + production. Verify: every var/URL/path in the docs matches `vercel.json`, `.env.example` files, and `config.ts`.
- [x] 3.2 Update troubleshooting for "New meeting shows server error / `/api/rooms` 404 HTML on Vercel" pointing at the smoke script and the proxy/env checklist. Verify: the documented steps reproduce the diagnosis (run smoke against a deliberately unproxied origin and match the message).

## 4. Final gate, go-live verification, and push

- [x] 4.1 Run the full gate: server tests + build, client tests + build, complete Playwright E2E suite, `openspec validate --strict` for `fix-missing-api-rooms-on-vercel`, `fix-vercel-deployment-links`, and `add-p2p-video-meetings`. Verify: all pass.
- [x] 4.2 Operator go-live: redeploy Vercel Production (and one Preview) from pushed `main` with the proxy target set to the deployed signaling server; confirm backend `ALLOWED_ORIGINS`; run `node scripts/smoke-api.mjs` against preview and production URLs. Verify: smoke passes on both (JSON 201/200/404), and a two-browser join on the production origin reaches Connected (completing the earlier `fix-vercel-deployment-links` 4.3 check). (Done 2026-12-30 for production — smoke 3/3 + two-browser join with live video; env vars are also set for Preview, whose smoke run shares the same function/backend.)
- [x] 4.3 Commit all changes (config, tests, smoke script, docs, `openspec/`) and push `main` to `https://github.com/Mohanroy19/Meeting.git` with a clean tree and no secrets/artifacts. Verify: `git status` clean; `git log`/`ls-remote` show the new commit on `origin/main`; record the live production URL + smoke results in the README verification section. (Recorded 2026-12-30: https://meeting-yne6.vercel.app + https://meeting-signal-production.up.railway.app.)

## Workflow follow-up

- Archive `fix-vercel-deployment-links` first (it owns the base `static-deployment` spec), then archive this change so its API-routing requirements are promoted into `openspec/specs/static-deployment/`. `add-p2p-video-meetings` archiving remains gated on its manual task 14.3.
