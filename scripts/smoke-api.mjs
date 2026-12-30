#!/usr/bin/env node
/**
 * Smoke check for the room API behind a base URL (local, preview, or
 * production). Usage:
 *
 *   node scripts/smoke-api.mjs <baseUrl>     e.g. http://localhost:3001
 *   node scripts/smoke-api.mjs https://meeting-xxx.vercel.app
 *
 * Or set SMOKE_BASE_URL instead of the argument. Exits non-zero — with the
 * offending response shown — if room creation/lookup does not return the
 * expected JSON (this catches the "static host HTML 404 for /api/rooms"
 * failure mode).
 */

const baseUrl = (process.argv[2] ?? process.env.SMOKE_BASE_URL ?? "").replace(/\/+$/, "");
if (!baseUrl) {
  console.error("Usage: node scripts/smoke-api.mjs <baseUrl>");
  process.exit(2);
}

let failures = 0;

async function step(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function requestJson(path, init) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { Accept: "application/json", ...(init?.headers ?? {}) },
  });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(
      `${path} returned non-JSON (HTTP ${response.status}): ${text.slice(0, 160).replace(/\s+/g, " ")}`,
    );
  }
  return { status: response.status, body };
}

let roomId = null;

await step("POST /api/rooms returns 201 JSON {roomId, hostToken}", async () => {
  const { status, body } = await requestJson("/api/rooms", { method: "POST" });
  if (status !== 201) throw new Error(`expected 201, got ${status}: ${JSON.stringify(body)}`);
  if (typeof body?.roomId !== "string" || body.roomId.length === 0) {
    throw new Error(`missing roomId in ${JSON.stringify(body)}`);
  }
  if (typeof body?.hostToken !== "string" || body.hostToken.length === 0) {
    throw new Error(`missing hostToken in ${JSON.stringify(body)}`);
  }
  roomId = body.roomId;
});

await step("GET /api/rooms/<id> returns 200 JSON for the created room", async () => {
  if (!roomId) throw new Error("skipped: no roomId from creation step");
  const { status, body } = await requestJson(`/api/rooms/${encodeURIComponent(roomId)}`);
  if (status !== 200) throw new Error(`expected 200, got ${status}: ${JSON.stringify(body)}`);
  if (body?.roomId !== roomId) throw new Error(`roomId mismatch: ${JSON.stringify(body)}`);
});

await step("GET /api/rooms/<unknown> returns JSON 404", async () => {
  const { status, body } = await requestJson("/api/rooms/does-not-exist-000000");
  if (status !== 404) throw new Error(`expected 404, got ${status}: ${JSON.stringify(body)}`);
  if (body?.error !== "room-not-found") {
    throw new Error(`expected room-not-found error, got ${JSON.stringify(body)}`);
  }
});

if (failures > 0) {
  console.error(`\n${failures} smoke step(s) failed against ${baseUrl}`);
  // Let in-flight fetch sockets drain instead of hard-exiting mid-cleanup.
  process.exitCode = 1;
} else {
  console.log(`\nAll smoke steps passed against ${baseUrl} (room ${roomId})`);
}
