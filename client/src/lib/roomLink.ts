/** Room identifiers are URL-safe and 16–64 characters long (the server issues 22). */
export const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

export const EMPTY_ROOM_INPUT_MESSAGE = "Enter a meeting link or room code to join.";
export const FOREIGN_LINK_MESSAGE =
  "That link isn't a meeting room link. Paste the full meeting link or enter the room code.";
export const INVALID_ROOM_CODE_MESSAGE =
  "That meeting code doesn't look right. Room codes are 16–64 letters, digits, hyphens, or underscores.";

export type ParseRoomInputResult =
  | { ok: true; roomId: string }
  | { ok: false; message: string };

export function isValidRoomId(value: string): boolean {
  return ROOM_ID_PATTERN.test(value);
}

/** App path for a room, e.g. `/room/<roomId>`. */
export function roomPath(roomId: string): string {
  return `/room/${encodeURIComponent(roomId)}`;
}

/** Absolute shareable link for a room, always ending in `/room/<roomId>`. */
export function roomShareUrl(roomId: string, origin: string = window.location.origin): string {
  return `${origin.replace(/\/+$/, "")}${roomPath(roomId)}`;
}

function validateCode(rawSegment: string): ParseRoomInputResult {
  let roomId: string;
  try {
    roomId = decodeURIComponent(rawSegment);
  } catch {
    return { ok: false, message: INVALID_ROOM_CODE_MESSAGE };
  }
  return isValidRoomId(roomId)
    ? { ok: true, roomId }
    : { ok: false, message: INVALID_ROOM_CODE_MESSAGE };
}

function fromUrl(url: URL): ParseRoomInputResult {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, message: FOREIGN_LINK_MESSAGE };
  }
  const match = /^\/room\/([^/]+)\/?$/.exec(url.pathname);
  if (!match) return { ok: false, message: FOREIGN_LINK_MESSAGE };
  return validateCode(match[1]);
}

/**
 * Interpret landing-page input: a full `http(s)://…/room/<id>` link (trailing
 * slash and query/hash allowed), a root-relative `/room/<id>` path, or a bare
 * room code.
 */
export function parseRoomInput(raw: string): ParseRoomInputResult {
  const input = raw.trim();
  if (input === "") return { ok: false, message: EMPTY_ROOM_INPUT_MESSAGE };

  // Anything with a URL scheme (including scheme-relative junk) must parse as
  // an http(s) room link; other schemes such as javascript: are rejected.
  if (input.includes("://")) {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      return { ok: false, message: FOREIGN_LINK_MESSAGE };
    }
    return fromUrl(url);
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(input)) {
    return { ok: false, message: FOREIGN_LINK_MESSAGE };
  }

  if (input.startsWith("/")) {
    const match = /^\/room\/([^/?#]+)\/?(?:[?#].*)?$/.exec(input);
    if (!match) return { ok: false, message: FOREIGN_LINK_MESSAGE };
    return validateCode(match[1]);
  }

  if (isValidRoomId(input)) return { ok: true, roomId: input };
  return { ok: false, message: INVALID_ROOM_CODE_MESSAGE };
}
