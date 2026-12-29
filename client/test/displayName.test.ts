import { afterEach, describe, expect, it } from "vitest";
import {
  DISPLAY_NAME_STORAGE_KEY,
  EMPTY_DISPLAY_NAME_MESSAGE,
  LONG_DISPLAY_NAME_MESSAGE,
  MAX_DISPLAY_NAME_LENGTH,
  countCharacters,
  loadSavedDisplayName,
  normalizeDisplayName,
  saveDisplayName,
  validateDisplayName,
} from "../src/lib/displayName";

afterEach(() => {
  window.sessionStorage.clear();
});

describe("validateDisplayName", () => {
  it("accepts a normal name and returns it trimmed", () => {
    expect(validateDisplayName("Ada")).toEqual({ ok: true, name: "Ada" });
    expect(validateDisplayName("  Ada Lovelace  ")).toEqual({ ok: true, name: "Ada Lovelace" });
    expect(validateDisplayName("\tGrace\n")).toEqual({ ok: true, name: "Grace" });
  });

  it("keeps inner spacing exactly as typed", () => {
    expect(validateDisplayName("  Ada  Byron  ")).toEqual({ ok: true, name: "Ada  Byron" });
  });

  it.each(["", " ", "   ", "\t", "\n\t  \n"])("rejects whitespace-only input %j", (input) => {
    expect(validateDisplayName(input)).toEqual({ ok: false, message: EMPTY_DISPLAY_NAME_MESSAGE });
  });

  it("accepts exactly 40 characters and rejects 41", () => {
    const forty = "a".repeat(MAX_DISPLAY_NAME_LENGTH);
    const fortyOne = "a".repeat(MAX_DISPLAY_NAME_LENGTH + 1);

    expect(validateDisplayName(forty)).toEqual({ ok: true, name: forty });
    expect(validateDisplayName(fortyOne)).toEqual({
      ok: false,
      message: LONG_DISPLAY_NAME_MESSAGE,
    });
  });

  it("trims before measuring the length", () => {
    const forty = "a".repeat(MAX_DISPLAY_NAME_LENGTH);
    expect(validateDisplayName(`  ${forty}  `)).toEqual({ ok: true, name: forty });
  });

  it("counts Unicode code points like the server (emoji count as one character)", () => {
    const emojiName = "😀".repeat(MAX_DISPLAY_NAME_LENGTH);
    expect(emojiName.length).toBe(80); // UTF-16 code units
    expect(countCharacters(emojiName)).toBe(40);
    expect(validateDisplayName(emojiName)).toEqual({ ok: true, name: emojiName });
    expect(validateDisplayName("😀".repeat(41))).toEqual({
      ok: false,
      message: LONG_DISPLAY_NAME_MESSAGE,
    });
  });

  it("reports distinct messages for empty and too-long names", () => {
    expect(EMPTY_DISPLAY_NAME_MESSAGE).toMatch(/enter your name/i);
    expect(LONG_DISPLAY_NAME_MESSAGE).toContain("40");
  });
});

describe("normalizeDisplayName", () => {
  it("trims surrounding whitespace", () => {
    expect(normalizeDisplayName("  hi there  ")).toBe("hi there");
    expect(normalizeDisplayName("   ")).toBe("");
  });
});

describe("saved display name (sessionStorage)", () => {
  it("saves to and loads from the current tab's sessionStorage under a namespaced key", () => {
    expect(DISPLAY_NAME_STORAGE_KEY).toMatch(/displayName/i);
    expect(loadSavedDisplayName()).toBe("");

    saveDisplayName("Ada Lovelace");
    expect(window.sessionStorage.getItem(DISPLAY_NAME_STORAGE_KEY)).toBe("Ada Lovelace");
    expect(window.localStorage.getItem(DISPLAY_NAME_STORAGE_KEY)).toBeNull();
    expect(loadSavedDisplayName()).toBe("Ada Lovelace");
  });

  it("returns a trimmed value and an empty string for missing or whitespace-only entries", () => {
    window.sessionStorage.setItem(DISPLAY_NAME_STORAGE_KEY, "  Grace  ");
    expect(loadSavedDisplayName()).toBe("Grace");

    window.sessionStorage.setItem(DISPLAY_NAME_STORAGE_KEY, "   ");
    expect(loadSavedDisplayName()).toBe("");

    window.localStorage.clear();
  });

  it("tolerates storage that throws or is missing", () => {
    const throwingStorage = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(loadSavedDisplayName(throwingStorage)).toBe("");
    expect(() => saveDisplayName("Ada", throwingStorage)).not.toThrow();

    expect(loadSavedDisplayName(null)).toBe("");
    expect(() => saveDisplayName("Ada", null)).not.toThrow();
  });

  it("uses the provided storage object", () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
    };
    saveDisplayName("Linus", storage);
    expect(data.get(DISPLAY_NAME_STORAGE_KEY)).toBe("Linus");
    expect(loadSavedDisplayName(storage)).toBe("Linus");
  });
});
