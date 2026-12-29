import type { Role } from "./protocol";

/**
 * Client-side mirror of the server permission matrix (design D5).
 * UI components consume these helpers instead of reimplementing the rules;
 * the server remains authoritative and rejects anything it does not permit.
 */

export interface Actor {
  id: string;
  role: Role;
}

export interface Target {
  id: string;
  role: Role;
}

/** Target-scoped moderation actions: mute/camera/chat/kick. */
export type TargetModerationAction =
  | "mute"
  | "ask-unmute"
  | "camera-off"
  | "ask-camera-on"
  | "chat-block"
  | "chat-unblock"
  | "kick";

/** Host-only co-host management action. */
export type CohostAction = "set-cohost";

export type TargetAction = TargetModerationAction | CohostAction;

/** Room-wide moderation/settings actions. */
export type SessionAction =
  | "lock"
  | "waiting-room"
  | "chat-enabled"
  | "admit"
  | "reject"
  | "mute-all"
  | "end-meeting";

export function isModeratorRole(role: Role): boolean {
  return role === "host" || role === "co-host";
}

/**
 * True when `actor` may apply target-scoped moderation (mute/ask-unmute,
 * camera off/ask on, chat block/unblock, kick) to `target`.
 *
 * - Host: any admitted non-self target, including co-hosts.
 * - Co-host: only regular `participant`-role targets.
 * - Participant: none.
 * - Nobody may target themselves; the host can never be moderated by others.
 */
export function canModerateTarget(actor: Actor, target: Target): boolean {
  if (actor.id === target.id) return false;
  if (actor.role === "host") return target.role !== "host";
  if (actor.role === "co-host") return target.role === "participant";
  return false;
}

/** Host-only co-host grant/revoke: any admitted non-self, non-host target. */
export function canManageCohost(actor: Actor, target: Target): boolean {
  return actor.role === "host" && actor.id !== target.id && target.role !== "host";
}

/** Whether `actor` may apply a specific target-scoped action to `target`. */
export function canPerformTargetAction(
  actor: Actor,
  target: Target,
  action: TargetAction,
): boolean {
  if (action === "set-cohost") return canManageCohost(actor, target);
  return canModerateTarget(actor, target);
}

/** Whether `actor` may use a room-wide moderation/settings action. */
export function canPerformSessionAction(actor: Actor, action: SessionAction): boolean {
  switch (action) {
    case "mute-all":
    case "end-meeting":
      return actor.role === "host";
    case "lock":
    case "waiting-room":
    case "chat-enabled":
    case "admit":
    case "reject":
      return isModeratorRole(actor.role);
    default:
      return false;
  }
}
