# Design

## Context

See `proposal.md` for motivation. Current observed state (audited during planning, no code changed yet):

- `client/src/lib/roomLink.ts` already defines `roomShareUrl(roomId, origin = window.location.origin)` and strips trailing slashes; its callers are `Lobby`, `WaitingRoom` (via `RoomPage`), and `RoomPage` itself. A grep of `client/src` found **no** hard-coded `http://localhost:5173`.
- Both `vercel.json` (repo root: framework/install/build/output for `client/` plus rewrites; `client/`: rewrites only) already contain `/:path((?!api/|assets/|health|ws).*)` → `/index.html`, which covers `/room/<roomId>`.
- The previously documented production URL (`https://meeting-indigo-omega.vercel.app`) currently returns Vercel `DEPLOYMENT_NOT_FOUND`, i.e. the live deployment itself is missing/stale — a config-in-repo fix cannot resurrect it; the Vercel project must be (re)deployed from the pushed repo with the right env vars.
- The in-flight `add-p2p-video-meetings` change (62/63 tasks, manual verification 14.3 outstanding) owns `meeting-rooms`/`call-signaling`/`p2p-media-call`/`meeting-controls` specs, which are not yet promoted to `openspec/specs/`. This change therefore introduces the separate `static-deployment` capability instead of editing those deltas.

## Goals / Non-Goals

**Goals:**

- Guarantee, with tests, that every shipped invite link derives from `window.location.origin` and that no production code path hard-codes a development origin.
- Guarantee, with a config test, that both Vercel configurations keep the SPA rewrite for `/room/*` while excluding backend/asset paths.
- Make the production go-live sequence deterministic: push → Vercel redeploy with `VITE_SERVER_URL` → server `ALLOWED_ORIGINS` set to the exact client origin → verify (`/health`, direct `/room/<id>` load, copied invite link origin).

**Non-Goals:**

- No changes to room-link parsing, lobby/call flows, signaling protocol, or media behavior.
- No backend hosting changes beyond documenting/verifying the existing env contract (`ALLOWED_ORIGINS`, single instance). Deploying the signaling server to a specific host remains an operator action.
- No migration of the missing Vercel deployment itself — that is performed in the Vercel dashboard/GitHub integration once the repo state is pushed.
- Not archiving `add-p2p-video-meetings` (its manual task 14.3 is still outstanding).

## Decisions

### D1. Origin from `window.location.origin` at link-build time (keep current helper)

`roomShareUrl(roomId)` keeps its default parameter `origin = window.location.origin` and normalizes trailing slashes. Rationale: it is already correct for every deployment shape — localhost dev, Vercel production, preview deployments, and custom domains — because the invite link must point back at wherever the page was served from. Alternatives rejected: a `VITE_APP_URL`/`VITE_PUBLIC_URL` env var (extra config that can rot and would be wrong for preview URLs) and relative links only (copy/paste to another device needs an absolute URL).

### D2. Keep both `vercel.json` files; verify rather than redesign

Root `vercel.json` (repo-root deployment) and `client/vercel.json` (root-directory-`client/` deployment) both keep the negative-lookahead rewrite `/:path((?!api/|assets/|health|ws).*)` → `/index.html`. Rationale: it already matches the requirement (app routes including `/room/*` fall back; `/api`, `/assets`, `/health`, `/ws` excluded) and supports both documented dashboard setups. Alternatives rejected: an explicit `/room/:path*` rewrite only (other future SPA routes would 404), and relying on Vercel's Vite preset SPA fallback (not automatic, per existing runbook).

### D3. Regression coverage at unit/config level, not a new E2E project

Invite-origin behavior is covered by Vitest tests around `roomShareUrl`/the copy controls under a non-default `window.location.origin` (jsdom allows setting the URL), plus a test that reads both `vercel.json` files and asserts the rewrite source/destination/exclusions. Rationale: these fail deterministically in CI without needing a live Vercel deployment; a production smoke check (curl the deployed `/room/<id>`) is a manual go-live step in the runbook. Alternative rejected: a Playwright project against a fake deployed origin (heavier, and `window.location.origin` is already exercised by the existing `:5173` E2E suite).

### D4. Push only after gates, including `openspec/`

The apply phase ends with: full server tests + build, client tests + build, E2E suite, `openspec validate "fix-vercel-deployment-links" --strict` (and re-validate `add-p2p-video-meetings`), then commit and push `main` to `https://github.com/Mohanroy19/Meeting.git`. Rationale: the user explicitly wants all current changes, `openspec/` included, pushed safely; `.gitignore` already excludes `node_modules/`, `dist/`, env files (except examples), and Playwright artifacts. The previous pushes (`2e460b3`, `065bc22`, `935bdd0`) show this flow works.

## Risks / Trade-offs

- **[Repo config is correct but the live Vercel deployment is missing]** → Mitigation: go-live checklist in tasks (redeploy from `main`, set `VITE_SERVER_URL`, set server `ALLOWED_ORIGINS`, verify direct `/room/<id>`); the proposal/spec make this an explicit, checkable contract instead of tribal knowledge.
- **[Preview deployments have different origins]** → Invite links follow `window.location.origin`, so previews self-correct; the signaling server must allow each preview origin (or only production is promised to work — documented).
- **[Lookahead rewrite regex quirks]** → The config test pins the exact source pattern so accidental edits are caught; `/api`, `/assets`, `/health`, `/ws` exclusions are asserted explicitly.
- **[Two overlapping in-flight changes]** → `static-deployment` is a new capability disjoint from `add-p2p-video-meetings` specs, so archive order does not matter; if `add-p2p-video-meetings` archives first, `meeting-rooms` text about share URLs remains accurate.

## Migration Plan

1. Apply code/config/test edits (expected minimal: tests + any audit fixes in `roomLink.ts` callers, `vercel.json` only if the audit finds a gap).
2. Run all gates (unit, builds, E2E, OpenSpec validate ×2).
3. Commit and push `main` to GitHub.
4. Operator go-live: redeploy the Vercel project from the pushed `main` with `VITE_SERVER_URL=https://<signaling-server-host>`; set/confirm signaling server `ALLOWED_ORIGINS=https://<vercel-origin>`; verify `/health`, direct `/room/<id>` load, and a copied invite link showing the deployed origin.
5. Rollback: revert the apply commit(s) on `main` and redeploy the previous Vercel build; the invite-link helper signature is unchanged, so no client/server protocol rollback is needed.
