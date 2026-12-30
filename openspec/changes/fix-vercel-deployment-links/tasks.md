# Tasks

## 1. Invite-link origin audit and tests

- [x] 1.1 Audit every user-facing room/invite URL construction in `client/src/` (`roomShareUrl` and its callers in `Lobby`, `WaitingRoom`, `RoomPage`, plus any other absolute room-URL builders) and remove/replace any hard-coded `http://localhost:5173` (or other fixed origin) with `window.location.origin`. Verify: grep of `client/src` for `localhost` shows only non-link dev fallbacks (if any), and the production bundle builds.
- [x] 1.2 Add/extend Vitest coverage proving share URLs derive from the current origin: default-origin case, trailing-slash normalization, and a non-default origin (different host/port, e.g. `https://meeting.example.com:8443`) via jsdom URL or the helper's origin parameter; assert the result ends with `/room/<roomId>` and contains no `localhost` under a non-localhost origin. Verify: `npm --prefix client test` passes the new/updated `roomLink`/copy-control tests.
- [x] 1.3 Confirm local-development behavior is unchanged: under the Vite dev server the copied invite link is `http://localhost:5173/room/<roomId>` because the origin itself is localhost. Verify: existing lobby/waiting-room component tests (mocked origin) pass.

## 2. Vercel SPA rewrite verification

- [x] 2.1 Verify root `vercel.json` and `client/vercel.json` rewrite all app routes (including `/room/<roomId>`) to `/index.html` while excluding `/api/`, `/assets/`, `/health`, and `/ws`; fix either file if the audit finds a gap (missing rewrite, wrong destination, or backend paths swallowed). Verify: both files parse as JSON and contain the expected rewrite source/destination/exclusions.
- [x] 2.2 Add an automated config test that reads both `vercel.json` files and asserts the SPA rewrite (source covers `/room/...`, destination `/index.html`, exclusions intact) so future edits cannot silently drop direct-link support. Verify: the new test passes under `npm --prefix client test` (or the repo's chosen test home) and fails if a rewrite entry is removed.

## 3. Production configuration contract and docs

- [x] 3.1 Verify the build-time server contract end to end in code/config: empty `VITE_SERVER_URL` = same-origin (local dev only), set = REST/WS target the deployed signaling server; confirm `.env.example` files and `client/src/lib/config.ts` agree. Verify: client config tests pass for both empty and absolute `VITE_SERVER_URL` values.
- [x] 3.2 Update the deployment runbook (root `README.md`, and `client/README.md` if needed) with the exact go-live sequence for the restored deployment: push `main` → Vercel redeploy with `VITE_SERVER_URL=https://<signaling-server-host>` → signaling server `ALLOWED_ORIGINS=https://<vercel-origin>` → verify `/health`, direct `/room/<id>` load returns app HTML, and a copied invite link shows the deployed origin. Verify: every env var, path, and URL in the updated docs matches the code/config files.

## 4. Final gate and push

- [x] 4.1 Run the full automated gate: server tests + build, client tests + build, complete Playwright E2E suite, and `openspec validate "fix-vercel-deployment-links" --strict` plus `openspec validate "add-p2p-video-meetings" --strict`. Verify: all pass with no failures.
- [x] 4.2 Commit all current changes (code, config, tests, docs, and `openspec/`) and push `main` to `https://github.com/Mohanroy19/Meeting.git`; confirm no secrets, `.env` files, `node_modules/`, `dist/`, or Playwright artifacts are included. Verify: `git status` is clean and `git log`/`ls-remote` show the new commit on `origin/main`.
- [x] 4.3 Operator go-live check after redeploy: open the deployed site, create a meeting, copy the invite link (must start with the deployed origin), open it directly in a fresh tab (must load the app, not a 404), and join from a second browser. Record the live production URL and outcome in the README verification section. Verify: the deployed URL is reachable and the join flow works against the deployed signaling server.

## Workflow follow-up

- Archive this change once implementation and the go-live verification are complete so the `static-deployment` capability is promoted into `openspec/specs/`. Archiving `add-p2p-video-meetings` remains gated on its own manual task 14.3.
