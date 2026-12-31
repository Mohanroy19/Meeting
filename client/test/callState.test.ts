import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANSWERER_RESTART_DELAY_MS,
  CONNECTION_LOST_MS,
  ConnectionRecovery,
  INITIATOR_DISCONNECTED_DEBOUNCE_MS,
  INITIAL_CONNECTION_LOST_MS,
  RESTART_MIN_INTERVAL_MS,
  signalFromPeerStates,
  type CallStatus,
  type RecoveryRole,
} from "../src/call/callState";

interface HarnessOptions {
  role?: RecoveryRole;
}

function setup(options: HarnessOptions = {}) {
  const statuses: CallStatus[] = [];
  const restarts: number[] = [];
  const recovery = new ConnectionRecovery({
    role: options.role ?? "initiator",
    onStatusChange: (status) => statuses.push(status),
    onInitiatorRestart: () => restarts.push(Date.now()),
    onAnswererRestartRequest: () => restarts.push(Date.now()),
  });
  return { recovery, statuses, restarts };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("signalFromPeerStates", () => {
  it.each([
    ["connected", "connected", "connected"],
    ["connected", "completed", "connected"],
    ["connecting", "connected", "connected"],
    [undefined, "completed", "connected"],
    ["disconnected", "connected", "disconnected"],
    ["connected", "disconnected", "disconnected"],
    ["failed", "connected", "failed"],
    ["connected", "failed", "failed"],
    ["disconnected", "failed", "failed"],
    ["closed", "connected", "closed"],
    ["connected", "closed", "closed"],
    ["new", "new", "connecting"],
    ["connecting", "checking", "connecting"],
    [undefined, undefined, "connecting"],
  ] as const)("maps (%s, %s) to %s", (pc, ice, expected) => {
    expect(signalFromPeerStates(pc, ice)).toBe(expected);
  });
});

describe("ConnectionRecovery: status flow", () => {
  it("starts in connecting and becomes connected with no callbacks", () => {
    const { recovery, statuses, restarts } = setup();
    expect(recovery.status).toBe("connecting");

    recovery.update("connected");
    expect(recovery.status).toBe("connected");
    expect(statuses).toEqual(["connected"]);
    expect(restarts).toEqual([]);
  });

  it("connected → interrupted → connected clears the 15 s lost timer", () => {
    const { recovery, statuses } = setup();
    recovery.update("connected");
    recovery.update("disconnected");
    expect(recovery.status).toBe("interrupted");

    vi.advanceTimersByTime(10_000);
    recovery.update("connected");
    expect(recovery.status).toBe("connected");

    vi.advanceTimersByTime(60_000);
    expect(recovery.status).toBe("connected");
    expect(statuses).toEqual(["connected", "interrupted", "connected"]);
  });

  it("interrupted → lost after exactly 15 seconds without reconnecting", () => {
    const { recovery, statuses } = setup();
    recovery.update("connected");
    recovery.update("failed");
    vi.advanceTimersByTime(CONNECTION_LOST_MS - 1);
    expect(recovery.status).toBe("interrupted");

    vi.advanceTimersByTime(1);
    expect(recovery.status).toBe("lost");
    expect(statuses).toEqual(["connected", "interrupted", "lost"]);
  });

  it("a disconnected signal does not restart the lost window measured from the first interruption", () => {
    const { recovery } = setup();
    recovery.update("disconnected");
    vi.advanceTimersByTime(8_000);
    recovery.update("disconnected");
    vi.advanceTimersByTime(INITIAL_CONNECTION_LOST_MS - 8_000 - 1);
    expect(recovery.status).toBe("interrupted");
    vi.advanceTimersByTime(1);
    expect(recovery.status).toBe("lost");
  });

  it("events after lost do not change status until retry or reconnect", () => {
    const { recovery } = setup();
    recovery.update("disconnected");
    vi.advanceTimersByTime(INITIAL_CONNECTION_LOST_MS);
    expect(recovery.status).toBe("lost");

    recovery.update("disconnected");
    recovery.update("failed");
    expect(recovery.status).toBe("lost");
    recovery.update("connected");
    expect(recovery.status).toBe("connected");
  });

  it("ignores connecting signals while waiting for connectivity", () => {
    const { recovery, statuses } = setup();
    recovery.update("connected");
    recovery.update("connecting");
    expect(recovery.status).toBe("connected");
    expect(statuses).toEqual(["connected"]);
  });
});

describe("ConnectionRecovery: initiator restart timing", () => {
  it("sends an ICE-restart offer 2 s after disconnected if still not connected", () => {
    const { recovery, restarts } = setup({ role: "initiator" });
    recovery.update("connected");

    recovery.update("disconnected");
    vi.advanceTimersByTime(INITIATOR_DISCONNECTED_DEBOUNCE_MS - 1);
    expect(restarts).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(restarts).toEqual([Date.now()]);
    expect(recovery.status).toBe("interrupted");
  });

  it("cancels a pending disconnected restart once the connection recovers", () => {
    const { recovery, restarts } = setup({ role: "initiator" });
    recovery.update("disconnected");
    vi.advanceTimersByTime(1_500);
    recovery.update("connected");

    vi.advanceTimersByTime(60_000);
    expect(restarts).toEqual([]);
    expect(recovery.status).toBe("connected");
  });

  it("restarts immediately on failed", () => {
    const { recovery, restarts } = setup({ role: "initiator" });
    recovery.update("failed");
    expect(restarts).toEqual([Date.now()]);
    expect(recovery.status).toBe("interrupted");
  });

  it("throttles repeated failed signals to at most one restart per 3 seconds", () => {
    const { recovery, restarts } = setup({ role: "initiator" });
    const start = Date.now();

    recovery.update("failed");
    expect(restarts).toEqual([start]);

    vi.advanceTimersByTime(1_000);
    recovery.update("failed");
    expect(restarts).toEqual([start]);

    vi.advanceTimersByTime(RESTART_MIN_INTERVAL_MS - 1_000 - 1);
    expect(restarts).toEqual([start]);

    vi.advanceTimersByTime(1);
    expect(restarts).toEqual([start, start + RESTART_MIN_INTERVAL_MS]);

    vi.advanceTimersByTime(500);
    recovery.update("failed");
    expect(restarts).toEqual([start, start + RESTART_MIN_INTERVAL_MS]);

    vi.advanceTimersByTime(RESTART_MIN_INTERVAL_MS);
    expect(restarts).toEqual([
      start,
      start + RESTART_MIN_INTERVAL_MS,
      start + 2 * RESTART_MIN_INTERVAL_MS,
    ]);
  });

  it("treats a delayed disconnected debounce as part of the same 3 s throttle", () => {
    const { recovery, restarts } = setup({ role: "initiator" });
    const start = Date.now();
    recovery.update("failed");
    expect(restarts).toEqual([start]);

    vi.advanceTimersByTime(200);
    recovery.update("disconnected");
    // Debounce (2 s) lands at t=2.2 s, inside the 3 s throttle window, so the
    // follow-up restart waits until t=3 s.
    vi.advanceTimersByTime(INITIATOR_DISCONNECTED_DEBOUNCE_MS);
    expect(restarts).toEqual([start]);

    vi.advanceTimersByTime(800);
    expect(restarts).toEqual([start, start + RESTART_MIN_INTERVAL_MS]);
  });

  it("does not fire a throttled restart after the connection has recovered", () => {
    const { recovery, restarts } = setup({ role: "initiator" });
    recovery.update("failed");
    vi.advanceTimersByTime(100);
    recovery.update("failed");
    recovery.update("connected");

    vi.advanceTimersByTime(60_000);
    expect(restarts).toHaveLength(1);
    expect(recovery.status).toBe("connected");
  });
});

describe("ConnectionRecovery: answerer restart-request timing", () => {
  it("sends restart-request 3 s after disconnected", () => {
    const { recovery, restarts } = setup({ role: "answerer" });
    recovery.update("connected");

    recovery.update("disconnected");
    vi.advanceTimersByTime(ANSWERER_RESTART_DELAY_MS - 1);
    expect(restarts).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(restarts).toEqual([Date.now()]);
  });

  it("sends restart-request immediately on failed and throttles repeats", () => {
    const { recovery, restarts } = setup({ role: "answerer" });
    const start = Date.now();

    recovery.update("failed");
    expect(restarts).toEqual([start]);

    recovery.update("failed");
    vi.advanceTimersByTime(1_000);
    expect(restarts).toEqual([start]);

    vi.advanceTimersByTime(2_000);
    expect(restarts).toEqual([start, start + RESTART_MIN_INTERVAL_MS]);
  });

  it("cancels a pending restart-request on reconnect", () => {
    const { recovery, restarts } = setup({ role: "answerer" });
    recovery.update("disconnected");
    vi.advanceTimersByTime(2_500);
    recovery.update("connected");
    vi.advanceTimersByTime(60_000);
    expect(restarts).toEqual([]);
  });

  it("never calls the initiator restart callback when it is the answerer", () => {
    const restarts: number[] = [];
    let initiatorCalls = 0;
    let answererCalls = 0;
    const recovery = new ConnectionRecovery({
      role: "answerer",
      onInitiatorRestart: () => {
        initiatorCalls += 1;
      },
      onAnswererRestartRequest: () => {
        answererCalls += 1;
        restarts.push(Date.now());
      },
    });
    recovery.update("failed");
    expect(initiatorCalls).toBe(0);
    expect(answererCalls).toBe(1);
    expect(restarts).toHaveLength(1);
  });
});

describe("ConnectionRecovery: manual retry", () => {
  it("initiator retry goes lost → connecting, restarts immediately, and loses again after 15 s", () => {
    const { recovery, statuses, restarts } = setup({ role: "initiator" });
    recovery.update("connected");
    recovery.update("failed");
    vi.advanceTimersByTime(CONNECTION_LOST_MS);
    expect(recovery.status).toBe("lost");
    expect(restarts).toHaveLength(1);

    recovery.retry();
    expect(recovery.status).toBe("connecting");
    expect(statuses).toEqual(["connected", "interrupted", "lost", "connecting"]);
    expect(restarts).toHaveLength(2);
    expect(restarts[1]).toBe(Date.now());

    vi.advanceTimersByTime(CONNECTION_LOST_MS - 1);
    expect(recovery.status).toBe("connecting");

    vi.advanceTimersByTime(1);
    expect(recovery.status).toBe("lost");
    expect(statuses).toEqual([
      "connected",
      "interrupted",
      "lost",
      "connecting",
      "lost",
    ]);
  });

  it("answerer retry sends restart-request", () => {
    const { recovery, restarts } = setup({ role: "answerer" });
    recovery.update("failed");
    vi.advanceTimersByTime(INITIAL_CONNECTION_LOST_MS);
    expect(recovery.status).toBe("lost");
    expect(restarts).toHaveLength(1);

    recovery.retry();
    expect(recovery.status).toBe("connecting");
    expect(restarts).toHaveLength(2);
    expect(restarts[1]).toBe(Date.now());
  });

  it("retry from interrupted restarts the lost window from the retry", () => {
    const { recovery, restarts } = setup({ role: "initiator" });
    recovery.update("disconnected");
    vi.advanceTimersByTime(10_000);
    // The automatic debounced restart fired at t=2 s; the manual retry adds
    // another one immediately at t=10 s.
    expect(restarts).toEqual([Date.now() - 8_000]);
    const retryAt = Date.now();
    recovery.retry();
    expect(recovery.status).toBe("connecting");
    expect(restarts).toEqual([retryAt - 8_000, retryAt]);

    // Never connected, so the fresh window is the initial-connect window.
    vi.advanceTimersByTime(INITIAL_CONNECTION_LOST_MS - 1);
    expect(recovery.status).toBe("connecting");
    vi.advanceTimersByTime(1);
    expect(recovery.status).toBe("lost");
    expect(restarts).toHaveLength(2);
  });

  it("retry during connecting still performs the recovery action", () => {
    const { recovery, restarts } = setup({ role: "initiator" });
    recovery.retry();
    expect(recovery.status).toBe("connecting");
    expect(restarts).toHaveLength(1);
  });

  it("does nothing when already connected", () => {
    const { recovery, statuses, restarts } = setup();
    recovery.update("connected");
    recovery.retry();
    expect(recovery.status).toBe("connected");
    expect(statuses).toEqual(["connected"]);
    expect(restarts).toEqual([]);
  });

  it("retry after lost reconnects when the connection comes back", () => {
    const { recovery, statuses } = setup();
    recovery.update("disconnected");
    vi.advanceTimersByTime(CONNECTION_LOST_MS);
    recovery.retry();
    vi.advanceTimersByTime(3_000);
    recovery.update("connected");

    const statusesBefore = statuses.length;
    vi.advanceTimersByTime(60_000);
    expect(recovery.status).toBe("connected");
    expect(statuses).toHaveLength(statusesBefore);
  });
});

describe("ConnectionRecovery: destroy", () => {
  it("clears all timers and ignores future signals and retries", () => {
    const { recovery, statuses, restarts } = setup({ role: "initiator" });
    recovery.update("failed");
    recovery.update("disconnected");
    expect(restarts).toHaveLength(1);
    const statusesBefore = statuses.length;

    recovery.destroy();
    vi.advanceTimersByTime(120_000);

    expect(statuses).toHaveLength(statusesBefore);
    expect(restarts).toHaveLength(1);
    expect(recovery.status).toBe("interrupted");

    recovery.update("connected");
    recovery.update("failed");
    recovery.retry();
    vi.advanceTimersByTime(120_000);
    expect(statuses).toHaveLength(statusesBefore);
    expect(restarts).toHaveLength(1);
  });

  it("is safe to call twice", () => {
    const { recovery } = setup();
    recovery.destroy();
    expect(() => recovery.destroy()).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no pending timers after a normal recovery cycle", () => {
    const { recovery } = setup({ role: "answerer" });
    recovery.update("disconnected");
    vi.advanceTimersByTime(ANSWERER_RESTART_DELAY_MS);
    recovery.update("connected");
    expect(vi.getTimerCount()).toBe(0);
  });
});
