import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { EndedReason } from "../src/call/callSession";
import { EndedScreen } from "../src/components/EndedScreen";

function renderEnded(
  reason: EndedReason,
  options: { message?: string | null; onRejoin?: () => void } = {},
) {
  const onRejoin = options.onRejoin ?? vi.fn();
  const result = render(
    <MemoryRouter initialEntries={["/room/AbCdEfGhIjKlMnOpQrStUv"]}>
      <EndedScreen reason={reason} message={options.message} onRejoin={onRejoin} />
    </MemoryRouter>,
  );
  return { ...result, onRejoin };
}

describe("EndedScreen", () => {
  it("shows You left with working Rejoin and Home actions after leaving", async () => {
    const user = userEvent.setup();
    const { onRejoin } = renderEnded("left");

    expect(screen.getByRole("heading", { level: 1, name: "You left" })).toBeInTheDocument();
    expect(screen.getByText(/camera and microphone were released/i)).toBeInTheDocument();

    const home = screen.getByRole("link", { name: "Home" });
    expect(home).toHaveAttribute("href", "/");

    await user.click(screen.getByRole("button", { name: "Rejoin" }));
    expect(onRejoin).toHaveBeenCalledTimes(1);
  });

  it("shows Connection lost for an unexpected disconnect, with Rejoin and Home", async () => {
    const user = userEvent.setup();
    const { onRejoin } = renderEnded("connection-lost");

    expect(
      screen.getByRole("heading", { level: 1, name: "Connection lost" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/connection to the meeting was lost/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");

    await user.click(screen.getByRole("button", { name: "Rejoin" }));
    expect(onRejoin).toHaveBeenCalledTimes(1);
  });

  it("shows the kicked title with the moderator's message and no Rejoin action", () => {
    renderEnded("kicked", { message: "Grace removed you from the meeting" });

    expect(
      screen.getByRole("heading", { level: 1, name: "You were removed from the meeting" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Grace removed you from the meeting")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rejoin" })).not.toBeInTheDocument();
    // Home is the primary action when there is nowhere to rejoin.
    expect(screen.getByRole("link", { name: "Home" })).toHaveClass("btn--primary");
  });

  it("uses a neutral fallback body for a kicked removal without a message", () => {
    renderEnded("kicked");
    expect(
      screen.getByRole("heading", { level: 1, name: "You were removed from the meeting" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/host or co-host removed you/i)).toBeInTheDocument();
  });

  it("shows the host's own meeting-ended message as the headline", () => {
    renderEnded("meeting-ended", { message: "You ended the meeting for everyone" });

    expect(
      screen.getByRole("heading", { level: 1, name: "You ended the meeting for everyone" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/room link no longer works/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rejoin" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
  });

  it("shows another host's meeting-ended message as the headline", () => {
    renderEnded("meeting-ended", { message: "Grace ended the meeting for everyone" });

    expect(
      screen.getByRole("heading", { level: 1, name: "Grace ended the meeting for everyone" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rejoin" })).not.toBeInTheDocument();
  });

  it("falls back to a generic meeting-ended headline without a message", () => {
    renderEnded("meeting-ended");
    expect(
      screen.getByRole("heading", { level: 1, name: "The meeting has ended" }),
    ).toBeInTheDocument();
  });

  it("shows the waiting-rejected title with the moderator's message and no Rejoin action", () => {
    renderEnded("waiting-rejected", { message: "Grace declined your request to join" });

    expect(
      screen.getByRole("heading", { level: 1, name: "Your join request was declined" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Grace declined your request to join")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rejoin" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
  });

  it("uses a neutral fallback body for a declined request without a message", () => {
    renderEnded("waiting-rejected");
    expect(
      screen.getByRole("heading", { level: 1, name: "Your join request was declined" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/declined your request to join/i)).toBeInTheDocument();
  });
});
