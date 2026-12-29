/**
 * Host-token storage (design D4).
 *
 * `POST /api/rooms` returns a secret `hostToken` exactly once; the creator's
 * tab keeps it in `sessionStorage` so a refresh keeps host authority. A shared
 * link opened elsewhere has no token and joins as a guest.
 */

export const HOST_TOKEN_STORAGE_PREFIX = "meeting:hostToken:";

/** `sessionStorage` key for the host token of a room. */
export function hostTokenKey(roomId: string): string {
  return `${HOST_TOKEN_STORAGE_PREFIX}${roomId}`;
}

function getStorage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.sessionStorage ?? null;
  } catch {
    // Storage can be unavailable (privacy modes, sandboxed frames).
    return null;
  }
}

/** Read the stored host token for a room, or null when absent/unavailable. */
export function loadHostToken(roomId: string): string | null {
  try {
    const value = getStorage()?.getItem(hostTokenKey(roomId));
    return typeof value === "string" && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

/**
 * Save the host token for a room. Storage failures (quota, disabled storage)
 * are swallowed: the meeting still works, the creator just loses host reclaim
 * after this tab's session ends.
 */
export function saveHostToken(roomId: string, token: string): void {
  if (token.length === 0) return;
  try {
    getStorage()?.setItem(hostTokenKey(roomId), token);
  } catch {
    // Ignore unavailable or full storage.
  }
}

/** Remove the stored host token for a room (meeting ended or not found). */
export function clearHostToken(roomId: string): void {
  try {
    getStorage()?.removeItem(hostTokenKey(roomId));
  } catch {
    // Ignore storage failures.
  }
}
