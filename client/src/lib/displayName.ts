/** Display-name rules, mirroring the server: trimmed, 1–40 Unicode code points. */
export const MAX_DISPLAY_NAME_LENGTH = 40;

/** `sessionStorage` key holding the last name used on this tab. */
export const DISPLAY_NAME_STORAGE_KEY = "meeting.displayName";

export const EMPTY_DISPLAY_NAME_MESSAGE =
  "Enter your name so the other participant knows who you are.";

export const LONG_DISPLAY_NAME_MESSAGE = `Names can be at most ${MAX_DISPLAY_NAME_LENGTH} characters.`;

export type DisplayNameValidation =
  | { ok: true; name: string }
  | { ok: false; message: string };

/** Names are stored and displayed trimmed (leading/trailing whitespace removed). */
export function normalizeDisplayName(raw: string): string {
  return raw.trim();
}

/** Number of Unicode code points, matching the server's length check. */
export function countCharacters(value: string): number {
  return Array.from(value).length;
}

/** Validate lobby name input. On success `name` is the trimmed display name. */
export function validateDisplayName(raw: string): DisplayNameValidation {
  const name = normalizeDisplayName(raw);
  const length = countCharacters(name);
  if (length === 0) return { ok: false, message: EMPTY_DISPLAY_NAME_MESSAGE };
  if (length > MAX_DISPLAY_NAME_LENGTH) {
    return { ok: false, message: LONG_DISPLAY_NAME_MESSAGE };
  }
  return { ok: true, name };
}

function defaultSessionStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    // Storage can be inaccessible (privacy modes, sandboxed frames).
    return null;
  }
}

/** Read the saved display name for this tab, or "" when absent/unavailable. */
export function loadSavedDisplayName(
  storage: Pick<Storage, "getItem"> | null = defaultSessionStorage(),
): string {
  if (storage === null) return "";
  try {
    return normalizeDisplayName(storage.getItem(DISPLAY_NAME_STORAGE_KEY) ?? "");
  } catch {
    return "";
  }
}

/** Remember the display name for this tab (best-effort; never throws). */
export function saveDisplayName(
  name: string,
  storage: Pick<Storage, "setItem"> | null = defaultSessionStorage(),
): void {
  if (storage === null) return;
  try {
    storage.setItem(DISPLAY_NAME_STORAGE_KEY, name);
  } catch {
    // Quota exceeded or storage disabled: the name simply is not remembered.
  }
}
