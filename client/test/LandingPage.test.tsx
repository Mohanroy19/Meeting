import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation, useParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, createRoom, type CreatedRoom } from "../src/lib/api";
import { hostTokenKey, loadHostToken } from "../src/lib/hostToken";
import {
  EMPTY_ROOM_INPUT_MESSAGE,
  FOREIGN_LINK_MESSAGE,
  INVALID_ROOM_CODE_MESSAGE,
} from "../src/lib/roomLink";
import LandingPage from "../src/pages/LandingPage";

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return { ...actual, createRoom: vi.fn() };
});

const createRoomMock = vi.mocked(createRoom);
const ROOM_ID = "AbCdEfGhIjKlMnOpQrStUv";

function RoomRouteProbe() {
  const { roomId } = useParams();
  const location = useLocation();
  return (
    <div data-testid="room-route">
      room:{roomId}|path:{location.pathname}|search:{location.search}
    </div>
  );
}

function renderLanding() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/room/:roomId" element={<RoomRouteProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  createRoomMock.mockReset();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LandingPage: New meeting", () => {
  it("creates a room, saves its host token, and navigates to its page", async () => {
    createRoomMock.mockResolvedValue({ roomId: ROOM_ID, hostToken: "host-secret-token" });
    const user = userEvent.setup();
    renderLanding();

    await user.click(screen.getByRole("button", { name: "New meeting" }));

    expect(await screen.findByTestId("room-route")).toHaveTextContent(
      `room:${ROOM_ID}|path:/room/${ROOM_ID}|search:`,
    );
    expect(createRoomMock).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(hostTokenKey(ROOM_ID))).toBe("host-secret-token");
    expect(loadHostToken(ROOM_ID)).toBe("host-secret-token");
  });

  it("shows a pending state and ignores repeat clicks while creating", async () => {
    let resolveRoom!: (value: CreatedRoom) => void;
    createRoomMock.mockReturnValue(
      new Promise((resolve) => {
        resolveRoom = resolve;
      }),
    );
    const user = userEvent.setup();
    renderLanding();

    await user.click(screen.getByRole("button", { name: "New meeting" }));

    const pendingButton = screen.getByRole("button", { name: "Creating meeting…" });
    expect(pendingButton).toBeDisabled();
    expect(pendingButton).toHaveAttribute("aria-busy", "true");
    await user.click(pendingButton);
    expect(createRoomMock).toHaveBeenCalledTimes(1);

    resolveRoom({ roomId: ROOM_ID, hostToken: "host-secret-token" });
    expect(await screen.findByTestId("room-route")).toHaveTextContent(ROOM_ID);
    expect(loadHostToken(ROOM_ID)).toBe("host-secret-token");
  });

  it.each([
    [
      "network failure",
      new ApiError("network", "Can't reach the meeting server. Check your connection and try again."),
      "Can't reach the meeting server. Check your connection and try again.",
    ],
    [
      "rate limit",
      new ApiError("rate-limited", "Too many meetings were started from this network.", 429),
      "Too many meetings were started from this network.",
    ],
    [
      "unexpected error",
      new Error("boom"),
      "Could not start a meeting right now. Please try again.",
    ],
  ])("shows an error banner and stays put on %s", async (_label, failure, expectedMessage) => {
    createRoomMock.mockRejectedValue(failure);
    const user = userEvent.setup();
    renderLanding();

    await user.click(screen.getByRole("button", { name: "New meeting" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(expectedMessage);
    expect(screen.queryByTestId("room-route")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /meet face to face/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New meeting" })).toBeEnabled();
  });
});

describe("LandingPage: Join a meeting", () => {
  it("navigates to the room page when a full link is pasted", async () => {
    const user = userEvent.setup();
    renderLanding();

    await user.type(
      screen.getByLabelText("Meeting link or room code"),
      `https://meet.example.com/room/${ROOM_ID}`,
    );
    await user.click(screen.getByRole("button", { name: "Join" }));

    expect(await screen.findByTestId("room-route")).toHaveTextContent(
      `room:${ROOM_ID}|path:/room/${ROOM_ID}|search:`,
    );
    expect(createRoomMock).not.toHaveBeenCalled();
  });

  it("accepts a link with a trailing slash and query string", async () => {
    const user = userEvent.setup();
    renderLanding();

    await user.type(
      screen.getByLabelText("Meeting link or room code"),
      `https://meet.example.com/room/${ROOM_ID}/?utm_source=chat`,
    );
    await user.click(screen.getByRole("button", { name: "Join" }));

    expect(await screen.findByTestId("room-route")).toHaveTextContent(
      `room:${ROOM_ID}|path:/room/${ROOM_ID}|search:`,
    );
  });

  it("navigates to the room page when a bare room code is entered", async () => {
    const user = userEvent.setup();
    renderLanding();

    await user.type(screen.getByLabelText("Meeting link or room code"), `  ${ROOM_ID}  `);
    await user.click(screen.getByRole("button", { name: "Join" }));

    expect(await screen.findByTestId("room-route")).toHaveTextContent(
      `room:${ROOM_ID}|path:/room/${ROOM_ID}|search:`,
    );
  });

  it("rejects an empty submission with a validation message", async () => {
    const user = userEvent.setup();
    renderLanding();

    await user.click(screen.getByRole("button", { name: "Join" }));

    expect(screen.getByRole("alert")).toHaveTextContent(EMPTY_ROOM_INPUT_MESSAGE);
    expect(screen.getByLabelText("Meeting link or room code")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.queryByTestId("room-route")).not.toBeInTheDocument();
  });

  it.each([
    ["unrecognized text", "join my meeting please", INVALID_ROOM_CODE_MESSAGE],
    ["a too-short code", "abc123", INVALID_ROOM_CODE_MESSAGE],
    ["a malformed URL", "https://exa mple.com/room/x", FOREIGN_LINK_MESSAGE],
    ["a foreign meeting link", "https://zoom.us/j/12345678901", FOREIGN_LINK_MESSAGE],
  ])("shows inline validation for %s without navigating", async (_label, input, message) => {
    const user = userEvent.setup();
    renderLanding();

    await user.type(screen.getByLabelText("Meeting link or room code"), input);
    await user.click(screen.getByRole("button", { name: "Join" }));

    expect(screen.getByRole("alert")).toHaveTextContent(message);
    const field = screen.getByLabelText("Meeting link or room code");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(message);
    expect(screen.queryByTestId("room-route")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /meet face to face/i })).toBeInTheDocument();
  });

  it("clears the validation message after editing and then navigates with valid input", async () => {
    const user = userEvent.setup();
    renderLanding();
    const input = screen.getByLabelText("Meeting link or room code");

    await user.type(input, "abc");
    await user.click(screen.getByRole("button", { name: "Join" }));
    expect(screen.getByRole("alert")).toHaveTextContent(INVALID_ROOM_CODE_MESSAGE);

    await user.clear(input);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute("aria-invalid");

    await user.type(input, ROOM_ID);
    await user.click(screen.getByRole("button", { name: "Join" }));
    expect(await screen.findByTestId("room-route")).toHaveTextContent(ROOM_ID);
  });
});
