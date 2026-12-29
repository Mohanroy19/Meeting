import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  API_ERROR_MESSAGES,
  ApiError,
  createRoom,
  getRoom,
  type RoomInfo,
} from "../src/lib/api";
import RoomPage from "../src/pages/RoomPage";

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return { ...actual, createRoom: vi.fn(), getRoom: vi.fn() };
});

const getRoomMock = vi.mocked(getRoom);
const createRoomMock = vi.mocked(createRoom);

const ROOM_ID = "AbCdEfGhIjKlMnOpQrStUv";
const NEW_ROOM_ID = "ZyXwVuTsRqPoNmLkJiHgFe";

function roomInfo(overrides: Partial<RoomInfo> = {}): RoomInfo {
  return {
    roomId: ROOM_ID,
    participantCount: 0,
    maxParticipants: null,
    full: false,
    locked: false,
    waitingRoomEnabled: false,
    ...overrides,
  };
}

function renderRoom(roomId = ROOM_ID) {
  return render(
    <MemoryRouter initialEntries={[`/room/${roomId}`]}>
      <Routes>
        <Route path="/" element={<div data-testid="landing-route">Landing page</div>} />
        <Route path="/room/:roomId" element={<RoomPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

function roomNotFound(): ApiError {
  return new ApiError("room-not-found", "Meeting not found", 404);
}

beforeEach(() => {
  getRoomMock.mockReset();
  createRoomMock.mockReset();
});

describe("RoomPage entry states", () => {
  it("shows a checking spinner while the room lookup is pending", () => {
    getRoomMock.mockReturnValue(new Promise<RoomInfo>(() => {}));
    renderRoom();

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Checking meeting…");
    expect(status.querySelector(".spinner")).not.toBeNull();
    expect(getRoomMock).toHaveBeenCalledTimes(1);
    expect(getRoomMock).toHaveBeenCalledWith(ROOM_ID);
  });

  it("shows Meeting not found with Home and New meeting actions when the room does not exist", async () => {
    getRoomMock.mockRejectedValue(roomNotFound());
    renderRoom();

    expect(
      await screen.findByRole("heading", { name: "Meeting not found" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/doesn.t exist or has already ended/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("button", { name: "New meeting" })).toBeEnabled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Ready to join?" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/display name/i)).not.toBeInTheDocument();
  });

  it("treats any unknown room ID as not found without accepting a name entry", async () => {
    getRoomMock.mockRejectedValue(roomNotFound());
    renderRoom("totally-unknown");

    expect(
      await screen.findByRole("heading", { name: "Meeting not found" }),
    ).toBeInTheDocument();
    expect(getRoomMock).toHaveBeenCalledWith("totally-unknown");
    expect(screen.queryByRole("button", { name: /join/i })).not.toBeInTheDocument();
  });

  it("navigates back to the landing page from the not-found screen", async () => {
    getRoomMock.mockRejectedValue(roomNotFound());
    const user = userEvent.setup();
    renderRoom();

    await screen.findByRole("heading", { name: "Meeting not found" });
    await user.click(screen.getByRole("link", { name: "Home" }));

    expect(await screen.findByTestId("landing-route")).toBeInTheDocument();
  });

  it("shows Meeting is full with the configured limit when the advisory check reports a full room, with a way Home", async () => {
    getRoomMock.mockResolvedValue(
      roomInfo({ participantCount: 2, maxParticipants: 2, full: true }),
    );
    const user = userEvent.setup();
    renderRoom();

    expect(
      await screen.findByRole("heading", { name: "Meeting is full" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/limit of 2 participants/i)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Ready to join?" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/display name/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "Home" }));
    expect(await screen.findByTestId("landing-route")).toBeInTheDocument();
  });

  it("shows Meeting is full without a specific limit when the server only reports full", async () => {
    getRoomMock.mockResolvedValue(roomInfo({ participantCount: 5, full: true }));
    renderRoom();

    expect(
      await screen.findByRole("heading", { name: "Meeting is full" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/reached its participant limit/i)).toBeInTheDocument();
  });

  it("shows Meeting is locked for a locked room when the visitor has no host token", async () => {
    sessionStorage.clear();
    getRoomMock.mockResolvedValue(roomInfo({ locked: true }));
    renderRoom();

    expect(
      await screen.findByRole("heading", { name: "Meeting is locked" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/locked, so new guests/i)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Ready to join?" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("button", { name: "New meeting" })).toBeEnabled();
  });

  it("lets a visitor with the stored host token reach the lobby of a locked room", async () => {
    sessionStorage.setItem(`meeting:hostToken:${ROOM_ID}`, "host-secret");
    getRoomMock.mockResolvedValue(roomInfo({ locked: true }));
    renderRoom();

    expect(
      await screen.findByRole("heading", { name: "Ready to join?" }),
    ).toBeInTheDocument();
    sessionStorage.clear();
  });

  it("shows the lobby for a room with the waiting room enabled (the decision happens at join)", async () => {
    getRoomMock.mockResolvedValue(roomInfo({ waitingRoomEnabled: true }));
    renderRoom();

    expect(
      await screen.findByRole("heading", { name: "Ready to join?" }),
    ).toBeInTheDocument();
  });

  it("shows the lobby once the room check reports an available room", async () => {
    getRoomMock.mockResolvedValue(roomInfo());
    renderRoom();

    expect(
      await screen.findByRole("heading", { name: "Ready to join?" }),
    ).toBeInTheDocument();
    expect(screen.getByText(ROOM_ID)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Checking meeting…" })).not.toBeInTheDocument();
    expect(getRoomMock).toHaveBeenCalledTimes(1);
    expect(getRoomMock).toHaveBeenCalledWith(ROOM_ID);
  });

  it("passes the full advisory snapshot through as not full when a seat is free", async () => {
    getRoomMock.mockResolvedValue(roomInfo({ participantCount: 1, full: false }));
    renderRoom();

    expect(
      await screen.findByRole("heading", { name: "Ready to join?" }),
    ).toBeInTheDocument();
  });
});

describe("RoomPage recovery actions", () => {
  it("creates a new room and opens its page from the not-found screen", async () => {
    getRoomMock.mockImplementation(async (roomId: string) => {
      if (roomId === NEW_ROOM_ID) {
        return roomInfo({ roomId: NEW_ROOM_ID });
      }
      throw roomNotFound();
    });
    createRoomMock.mockResolvedValue({ roomId: NEW_ROOM_ID, hostToken: "new-host-token" });
    const user = userEvent.setup();
    renderRoom();

    await screen.findByRole("heading", { name: "Meeting not found" });
    await user.click(screen.getByRole("button", { name: "New meeting" }));

    expect(await screen.findByRole("heading", { name: "Ready to join?" })).toBeInTheDocument();
    expect(createRoomMock).toHaveBeenCalledTimes(1);
    expect(getRoomMock).toHaveBeenCalledWith(NEW_ROOM_ID);
    expect(screen.getByText(NEW_ROOM_ID)).toBeInTheDocument();
    // The new host token is stored for this room.
    expect(sessionStorage.getItem(`meeting:hostToken:${NEW_ROOM_ID}`)).toBe("new-host-token");
    sessionStorage.clear();
  });

  it("shows the failure message and stays on the not-found screen when creating a new room fails", async () => {
    getRoomMock.mockRejectedValue(roomNotFound());
    createRoomMock.mockRejectedValue(
      new ApiError("capacity", API_ERROR_MESSAGES.capacity, 503),
    );
    const user = userEvent.setup();
    renderRoom();

    await screen.findByRole("heading", { name: "Meeting not found" });
    await user.click(screen.getByRole("button", { name: "New meeting" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(API_ERROR_MESSAGES.capacity);
    expect(screen.getByRole("heading", { name: "Meeting not found" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New meeting" })).toBeEnabled();
  });

  it("shows a connection message when the room check fails and recovers on Retry", async () => {
    getRoomMock
      .mockRejectedValueOnce(new ApiError("network", API_ERROR_MESSAGES.network))
      .mockResolvedValueOnce(roomInfo());
    const user = userEvent.setup();
    renderRoom();

    expect(
      await screen.findByRole("heading", { name: /couldn.t check this meeting/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(API_ERROR_MESSAGES.network);
    expect(getRoomMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(
      await screen.findByRole("heading", { name: "Ready to join?" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(getRoomMock).toHaveBeenCalledTimes(2));
    expect(getRoomMock).toHaveBeenNthCalledWith(2, ROOM_ID);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("uses a generic message when the room check fails with a non-API error", async () => {
    getRoomMock.mockRejectedValue(new Error("boom"));
    renderRoom();

    expect(
      await screen.findByRole("heading", { name: /couldn.t check this meeting/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not check this meeting right now");
  });
});
