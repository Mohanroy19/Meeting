import { describe, expect, it } from "vitest";
import {
  canManageCohost,
  canModerateTarget,
  canPerformSessionAction,
  canPerformTargetAction,
  isModeratorRole,
  type Actor,
  type SessionAction,
  type TargetModerationAction,
} from "../src/call/permissions";
import type { Role } from "../src/call/protocol";

const ROLES: Role[] = ["host", "co-host", "participant"];

const MODERATION_ACTIONS: TargetModerationAction[] = [
  "mute",
  "ask-unmute",
  "camera-off",
  "ask-camera-on",
  "chat-block",
  "chat-unblock",
  "kick",
];

function actor(role: Role, id = "actor"): Actor {
  return { id, role };
}

function target(role: Role, id = "target"): Actor {
  return { id, role };
}

describe("permissions: role helpers", () => {
  it("treats hosts and co-hosts as moderators", () => {
    expect(isModeratorRole("host")).toBe(true);
    expect(isModeratorRole("co-host")).toBe(true);
    expect(isModeratorRole("participant")).toBe(false);
  });
});

describe("permissions: target-scoped moderation matrix", () => {
  // [actorRole, targetRole, expected]
  const matrix: Array<[Role, Role, boolean]> = [
    // Host moderates any other admitted participant, including co-hosts.
    ["host", "participant", true],
    ["host", "co-host", true],
    ["host", "host", false],
    // Co-hosts moderate only plain participants, never hosts or other co-hosts.
    ["co-host", "participant", true],
    ["co-host", "co-host", false],
    ["co-host", "host", false],
    // Participants moderate nobody.
    ["participant", "participant", false],
    ["participant", "co-host", false],
    ["participant", "host", false],
  ];

  it.each(matrix)(
    "%s actor → %s target: %s",
    (actorRole, targetRole, expected) => {
      expect(canModerateTarget(actor(actorRole), target(targetRole))).toBe(expected);
      for (const action of MODERATION_ACTIONS) {
        expect(canPerformTargetAction(actor(actorRole), target(targetRole), action)).toBe(
          expected,
        );
      }
    },
  );

  it.each(ROLES)("nobody can moderate themselves (%s)", (role) => {
    const self = actor(role, "same");
    const me = target(role, "same");
    expect(canModerateTarget(self, me)).toBe(false);
    for (const action of MODERATION_ACTIONS) {
      expect(canPerformTargetAction(self, me, action)).toBe(false);
    }
  });
});

describe("permissions: co-host management", () => {
  it("only the host can grant or revoke co-host for a non-self, non-host target", () => {
    expect(canManageCohost(actor("host"), target("participant"))).toBe(true);
    expect(canManageCohost(actor("host"), target("co-host"))).toBe(true);
    expect(canManageCohost(actor("host"), target("host"))).toBe(false);
    expect(canManageCohost(actor("co-host"), target("participant"))).toBe(false);
    expect(canManageCohost(actor("co-host"), target("co-host"))).toBe(false);
    expect(canManageCohost(actor("participant"), target("participant"))).toBe(false);
  });

  it.each(ROLES)("nobody can change their own co-host status (%s)", (role) => {
    const self = actor(role, "same");
    expect(canManageCohost(self, target(role, "same"))).toBe(false);
    expect(
      canPerformTargetAction(self, target(role, "same"), "set-cohost"),
    ).toBe(false);
  });

  it("canPerformTargetAction delegates set-cohost to canManageCohost", () => {
    expect(canPerformTargetAction(actor("host"), target("participant"), "set-cohost")).toBe(
      true,
    );
    expect(canPerformTargetAction(actor("host"), target("co-host"), "set-cohost")).toBe(
      true,
    );
    expect(canPerformTargetAction(actor("co-host"), target("participant"), "set-cohost")).toBe(
      false,
    );
    expect(
      canPerformTargetAction(actor("participant"), target("participant"), "set-cohost"),
    ).toBe(false);
  });
});

describe("permissions: session-wide actions", () => {
  const matrix: Array<[Role, SessionAction, boolean]> = [
    ["host", "lock", true],
    ["host", "waiting-room", true],
    ["host", "chat-enabled", true],
    ["host", "admit", true],
    ["host", "reject", true],
    ["host", "mute-all", true],
    ["host", "end-meeting", true],
    ["co-host", "lock", true],
    ["co-host", "waiting-room", true],
    ["co-host", "chat-enabled", true],
    ["co-host", "admit", true],
    ["co-host", "reject", true],
    ["co-host", "mute-all", false],
    ["co-host", "end-meeting", false],
    ["participant", "lock", false],
    ["participant", "waiting-room", false],
    ["participant", "chat-enabled", false],
    ["participant", "admit", false],
    ["participant", "reject", false],
    ["participant", "mute-all", false],
    ["participant", "end-meeting", false],
  ];

  it.each(matrix)("%s → %s: %s", (role, action, expected) => {
    expect(canPerformSessionAction(actor(role), action)).toBe(expected);
  });
});
