import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { EndedScreen } from "../src/components/EndedScreen";

function renderEnded(reason: "left" | "connection-lost", onRejoin = vi.fn()) {
  const result = render(
    <MemoryRouter initialEntries={["/room/AbCdEfGhIjKlMnOpQrStUv"]}>
      <EndedScreen reason={reason} onRejoin={onRejoin} />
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
});
