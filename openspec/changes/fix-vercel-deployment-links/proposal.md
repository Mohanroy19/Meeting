# Proposal

## Why

The deployed Meeting app must work from its production origin (Vercel), but there is no enforced, tested contract that (a) invite links are built from the page's actual origin rather than any hard-coded development origin such as `http://localhost:5173`, (b) direct visits to `/room/<roomId>` on the static host serve the SPA instead of a 404, and (c) the production build is pointed at the separately deployed signaling server. The current Vercel deployment URL returns "deployment could not be found," and the earlier local check showed the production configuration is easy to get wrong silently. This change makes the production link behavior explicit, verified, and safe to push.

## What Changes

- Audit all user-facing invite/share link construction (`roomShareUrl` callers in the lobby, solo waiting room, and room page) and guarantee they use `window.location.origin` (scheme + host + port of the deployed page), with no hard-coded `http://localhost:5173` anywhere in production client code. Development-only defaults (Vite proxy, E2E `CLIENT_URL`) remain allowed outside shipped invite links.
- Verify and, if needed, fix `vercel.json` at both the repository root and `client/` so every app route — in particular `/room/<roomId>` — rewrites to `/index.html`, while `/api/*`, `/assets/*`, `/health`, and `/ws` are left untouched.
- Make the production build contract explicit: `VITE_SERVER_URL` must be set to the separately deployed signaling server origin at build time (Vercel hosts only the static frontend), and the server's `ALLOWED_ORIGINS` must include the exact deployed client origin; document the verify steps (`/health`, direct `/room/<id>` load returning app HTML, invite link carrying the deployed origin).
- Add regression tests: unit tests asserting share URLs derive from the current origin (including non-default ports/hosts), and a config/content check that both `vercel.json` files contain a catch-all app-route rewrite excluding backend/asset paths.
- Prepare all current changes (code, docs, and `openspec/`) for a safe push to `https://github.com/Mohanroy19/Meeting.git`: clean working tree, green server/client/E2E gates, and `openspec validate --strict` passing before commit/push. No secrets, local env files, or build artifacts are committed.

## Capabilities

### New Capabilities

- `static-deployment`: Production static-hosting behavior for the Meeting client — origin-derived invite links with no hard-coded development origins, SPA fallback rewrites so direct `/room/<roomId>` visits load the app, and the build-time signaling-server configuration contract for production deployments.

### Modified Capabilities

- None. Room-link parsing, room entry states, and call behavior are unchanged and remain owned by `meeting-rooms` in the in-flight `add-p2p-video-meetings` change; this change only guarantees how those links behave once deployed.

## Impact

- **Code (audit/verify, minimal edits expected):** `client/src/lib/roomLink.ts` (`roomShareUrl`), its callers (`Lobby`, `WaitingRoom`, `RoomPage`), and any other place constructing absolute room URLs.
- **Config:** root `vercel.json` and `client/vercel.json` (SPA rewrites, build/output settings). No new dependencies.
- **Tests:** client unit/component tests for origin-derived share URLs; a lightweight assertion over both `vercel.json` files; existing local-development behavior (`npm run dev` on `:5173`) must keep producing `http://localhost:5173/room/<id>` links because the origin *is* localhost there.
- **Deployment/ops:** Vercel environment variable `VITE_SERVER_URL=https://<signaling-server-host>` (build-time) and signaling server `ALLOWED_ORIGINS=<exact client origin>` remain operator responsibilities, now documented as part of the verified checklist rather than tribal knowledge.
- **Git:** commit and push the verified change set (including `openspec/`) to `origin/main` at `https://github.com/Mohanroy19/Meeting.git` only after all gates pass.
