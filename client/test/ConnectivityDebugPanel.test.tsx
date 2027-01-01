import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import ConnectivityDebugPanel, {
  isConnectivityDebugEnabled,
} from "../src/components/ConnectivityDebugPanel";

describe("ConnectivityDebugPanel", () => {
  it("shows resolved endpoints, config status, and probe results", async () => {
    render(
      <ConnectivityDebugPanel
        apiBase="https://signal.example.com"
        wsUrlValue="wss://signal.example.com/ws"
        configError={null}
        probeHttp={async () => ({ status: 200, error: null })}
        probeWs={async () => "connected"}
      />,
    );

    expect(screen.getByTestId("debug-api-base")).toHaveTextContent(
      "https://signal.example.com",
    );
    expect(screen.getByTestId("debug-ws-url")).toHaveTextContent("wss://signal.example.com/ws");
    expect(screen.getByTestId("debug-config-error")).toHaveTextContent("ok");
    expect(await screen.findByTestId("debug-http-probe")).toHaveTextContent("HTTP 200");
    expect(await screen.findByTestId("debug-ws-probe")).toHaveTextContent("connected");
  });

  it("surfaces HTTP failure status and error text", async () => {
    render(
      <ConnectivityDebugPanel
        apiBase="(same-origin)"
        wsUrlValue="wss://meet.example.com/ws"
        configError='Invalid VITE_SERVER_URL "bogus"'
        probeHttp={async () => ({ status: null, error: "Failed to fetch" })}
        probeWs={async () => "failed"}
      />,
    );

    expect(screen.getByTestId("debug-config-error")).toHaveTextContent(
      'Invalid VITE_SERVER_URL "bogus"',
    );
    expect(await screen.findByTestId("debug-http-probe")).toHaveTextContent(
      "failed: Failed to fetch",
    );
    expect(await screen.findByTestId("debug-ws-probe")).toHaveTextContent("failed");
  });

  it("shows ICE/TURN server counts from the HTTP probe", async () => {
    render(
      <ConnectivityDebugPanel
        apiBase="https://signal.example.com"
        wsUrlValue="wss://signal.example.com/ws"
        configError={null}
        probeHttp={async () => ({ status: 200, error: null, totalServers: 3, turnServers: 2 })}
        probeWs={async () => "connected"}
      />,
    );
    expect(await screen.findByTestId("debug-http-probe")).toHaveTextContent(
      "HTTP 200 (3 ICE servers, 2 TURN)",
    );
  });

  it("re-runs probes when Run check is clicked", async () => {
    const user = userEvent.setup();
    const probeHttp = vi.fn(async () => ({ status: 503, error: "HTTP 503" }));
    const probeWs = vi.fn(async () => "reconnecting");
    render(
      <ConnectivityDebugPanel
        apiBase="(same-origin)"
        wsUrlValue="wss://meet.example.com/ws"
        configError={null}
        probeHttp={probeHttp}
        probeWs={probeWs}
      />,
    );

    expect(await screen.findByTestId("debug-http-probe")).toHaveTextContent("HTTP 503");
    await user.click(screen.getByRole("button", { name: "Run check" }));
    expect(await screen.findByTestId("debug-ws-probe")).toHaveTextContent("reconnecting");
    expect(probeHttp).toHaveBeenCalledTimes(2);
    expect(probeWs).toHaveBeenCalledTimes(2);
  });
});

describe("isConnectivityDebugEnabled", () => {
  it("is enabled by ?debug=1 in production and disabled otherwise", () => {
    expect(isConnectivityDebugEnabled("?debug=1", false)).toBe(true);
    expect(isConnectivityDebugEnabled("?room=x&debug=1", false)).toBe(true);
    expect(isConnectivityDebugEnabled("", false)).toBe(false);
    expect(isConnectivityDebugEnabled("?debug=0", false)).toBe(false);
    expect(isConnectivityDebugEnabled("?other=1", false)).toBe(false);
  });

  it("is enabled in dev builds regardless of the query", () => {
    expect(isConnectivityDebugEnabled("", true)).toBe(true);
  });
});
