import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Catch-all proxy for `/api/*` on Vercel.
 *
 * Rooms and signaling stay on the separately deployed Node server
 * (`server/`): this function only forwards REST requests to
 * `SIGNALING_SERVER_URL` (set in the Vercel project env, per
 * environment) and returns the backend's JSON/status untouched, so the
 * client never sees the static host's HTML 404 for `/api/rooms`.
 *
 * Identical copy lives in `client/api/[...path].ts` for deployments whose
 * Vercel root directory is `client/`; keep both in sync.
 */

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Length", Buffer.byteLength(payload));
  res.end(payload);
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value.join(", ") : value;
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  return Buffer.concat(chunks);
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const base = (process.env.SIGNALING_SERVER_URL ?? "").trim().replace(/\/+$/, "");
  if (!base) {
    sendJson(res, 500, {
      error: "api-proxy-not-configured",
      message: "SIGNALING_SERVER_URL is not set on this deployment.",
    });
    return;
  }
  try {
    new URL(base);
  } catch {
    sendJson(res, 500, {
      error: "api-proxy-not-configured",
      message: "SIGNALING_SERVER_URL is not a valid URL.",
    });
    return;
  }

  const path = req.url && req.url.startsWith("/") ? req.url : "/api/rooms";
  const method = (req.method ?? "GET").toUpperCase();
  const headers: Record<string, string> = {};
  for (const name of ["accept", "content-type", "origin", "x-forwarded-for"] as const) {
    const value = headerValue(req.headers[name]);
    if (value !== undefined) headers[name] = value;
  }

  try {
    const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req);
    const upstream = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body && body.length > 0 ? body : undefined,
      redirect: "manual",
    });
    const payload = Buffer.from(await upstream.arrayBuffer());
    res.statusCode = upstream.status;
    const contentType = upstream.headers.get("content-type");
    if (contentType) res.setHeader("Content-Type", contentType);
    const cacheControl = upstream.headers.get("cache-control");
    if (cacheControl) res.setHeader("Cache-Control", cacheControl);
    res.setHeader("Content-Length", payload.length);
    res.end(payload);
  } catch {
    sendJson(res, 502, {
      error: "api-proxy-unreachable",
      message: "The signaling server could not be reached through the API proxy.",
    });
  }
}
