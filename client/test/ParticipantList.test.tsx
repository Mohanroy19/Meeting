import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Role } from "../src/call/protocol";
import { ParticipantList, type ParticipantListProps } from "../src/components/ParticipantList";
import { MEDIA_OFF, MEDIA_ON, peerInfo, selfInfo } from "./fakes/meeting";

function setup(overrides: Partial<ParticipantListProps> = {}) {
  const props: ParticipantListProps = {
    self: selfInfo({ id: "p1", name: "Ada", role: "host" }),
    selfMediaState: MEDIA_ON,
    selfAudioLocked: false,
    selfVideoLocked: false,
    selfChatBlocked: false,
    peers: [peerInfo("p2", "Grace")],
    onMute: vi.fn(),
    onAskUnmute: vi.fn(),
    onCameraOff: vi.fn(),
    onAskCameraOn: vi.fn(),
    onChatBlock: vi.fn(),
    onSetCohost: vi.fn(),
    onKick: vi.fn(),
    ...overrides,
  };
  const result = render(<ParticipantList {...props} />);
  return { ...result, props };
}

function buttonsFor(participantId: string): string[] {
  const row = screen.getByTestId(`participant-${participantId}`);
  return within(row)
    .queryAllByRole("button")
    .map((button) => button.getAttribute("aria-label") ?? "");
}

describe("ParticipantList: roster and indicators", () => {
  it("lists the local participant first with You tag and Host badge, then peers in order", () => {
    setup({
      peers: [
        peerInfo("p2", "Grace", { role: "co-host" }),
        peerInfo("p3", "Linus"),
      ],
    });

    const items = screen.getAllByRole("listitem");
    expect(items.map((item) => item.getAttribute("data-testid"))).toEqual([
      "participant-p1",
      "participant-p2",
      "participant-p3",
    ]);
    expect(screen.getByRole("heading", { name: "Participants" })).toBeInTheDocument();
    expect(screen.getByLabelText("3 in the meeting")).toHaveTextContent("3");

    const selfRow = screen.getByTestId("participant-p1");
    expect(selfRow).toHaveAccessibleName("Ada (you)");
    expect(within(selfRow).getByText("You")).toBeInTheDocument();
    expect(within(selfRow).getByText("Host")).toBeInTheDocument();
    expect(within(selfRow).queryAllByRole("button")).toHaveLength(0);

    const graceRow = screen.getByTestId("participant-p2");
    expect(graceRow).toHaveAccessibleName("Grace");
    expect(within(graceRow).getByText("Co-host")).toBeInTheDocument();
    expect(within(graceRow).queryByText("You")).not.toBeInTheDocument();

    const linusRow = screen.getByTestId("participant-p3");
    expect(within(linusRow).queryByText("Host")).not.toBeInTheDocument();
    expect(within(linusRow).queryByText("Co-host")).not.toBeInTheDocument();
  });

  it("shows muted, camera-off, and chat-blocked indicators from the signaled state", () => {
    setup({
      peers: [
        peerInfo("p2", "Grace", {
          mediaState: MEDIA_OFF,
          chatBlocked: true,
        }),
      ],
      selfMediaState: MEDIA_OFF,
    });

    const grace = screen.getByTestId("participant-p2");
    expect(within(grace).getByTestId("participant-muted")).toHaveAccessibleName("Muted");
    expect(within(grace).getByTestId("participant-camera-off")).toHaveAccessibleName("Camera off");
    expect(within(grace).getByTestId("participant-chat-blocked")).toHaveTextContent("Chat blocked");

    const self = screen.getByTestId("participant-p1");
    expect(within(self).getByTestId("participant-muted")).toBeInTheDocument();
    expect(within(self).getByTestId("participant-camera-off")).toBeInTheDocument();
    expect(within(self).queryByTestId("participant-chat-blocked")).not.toBeInTheDocument();
  });

  it("shows self chat-blocked indicator and no indicators for a fully enabled peer", () => {
    setup({ selfChatBlocked: true });
    expect(
      within(screen.getByTestId("participant-p1")).getByTestId("participant-chat-blocked"),
    ).toBeInTheDocument();
    const grace = screen.getByTestId("participant-p2");
    expect(within(grace).queryByTestId("participant-muted")).not.toBeInTheDocument();
    expect(within(grace).queryByTestId("participant-camera-off")).not.toBeInTheDocument();
    expect(within(grace).queryByTestId("participant-chat-blocked")).not.toBeInTheDocument();
  });
});

describe("ParticipantList: host actions", () => {
  it("offers every moderation action on another participant with accessible names", async () => {
    const user = userEvent.setup();
    const { props } = setup();

    expect(buttonsFor("p2")).toEqual([
      "Mute Grace",
      "Turn off Grace's camera",
      "Block Grace's chat",
      "Make Grace a co-host",
      "Remove Grace from the meeting",
    ]);
    expect(screen.getByRole("group", { name: "Actions for Grace" })).toBeInTheDocument();
    expect(buttonsFor("p1")).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Mute Grace" }));
    expect(props.onMute).toHaveBeenCalledWith("p2");
    await user.click(screen.getByRole("button", { name: "Turn off Grace's camera" }));
    expect(props.onCameraOff).toHaveBeenCalledWith("p2");
    await user.click(screen.getByRole("button", { name: "Block Grace's chat" }));
    expect(props.onChatBlock).toHaveBeenCalledWith("p2", true);
    await user.click(screen.getByRole("button", { name: "Make Grace a co-host" }));
    expect(props.onSetCohost).toHaveBeenCalledWith("p2", true);
    await user.click(screen.getByRole("button", { name: "Remove Grace from the meeting" }));
    expect(props.onKick).toHaveBeenCalledWith("p2");
    expect(props.onAskUnmute).not.toHaveBeenCalled();
    expect(props.onAskCameraOn).not.toHaveBeenCalled();
  });

  it("offers every moderation action on a co-host, including Remove as co-host", async () => {
    const user = userEvent.setup();
    const { props } = setup({
      peers: [peerInfo("p2", "Grace", { role: "co-host" })],
    });

    expect(buttonsFor("p2")).toEqual([
      "Mute Grace",
      "Turn off Grace's camera",
      "Block Grace's chat",
      "Remove Grace as co-host",
      "Remove Grace from the meeting",
    ]);

    await user.click(screen.getByRole("button", { name: "Remove Grace as co-host" }));
    expect(props.onSetCohost).toHaveBeenCalledWith("p2", false);
  });

  it("switches to ask/unblock actions while the target is locked or blocked", async () => {
    const user = userEvent.setup();
    const { props } = setup({
      peers: [
        peerInfo("p2", "Grace", {
          role: "co-host",
          mediaState: MEDIA_OFF,
          audioLocked: true,
          videoLocked: true,
          chatBlocked: true,
        }),
      ],
    });

    expect(buttonsFor("p2")).toEqual([
      "Ask Grace to unmute",
      "Ask Grace to turn on camera",
      "Unblock Grace's chat",
      "Remove Grace as co-host",
      "Remove Grace from the meeting",
    ]);

    await user.click(screen.getByRole("button", { name: "Ask Grace to unmute" }));
    expect(props.onAskUnmute).toHaveBeenCalledWith("p2");
    await user.click(screen.getByRole("button", { name: "Ask Grace to turn on camera" }));
    expect(props.onAskCameraOn).toHaveBeenCalledWith("p2");
    await user.click(screen.getByRole("button", { name: "Unblock Grace's chat" }));
    expect(props.onChatBlock).toHaveBeenCalledWith("p2", false);
    expect(props.onMute).not.toHaveBeenCalled();
    expect(props.onCameraOff).not.toHaveBeenCalled();
  });

  it("treats audio and video locks independently", () => {
    setup({
      peers: [
        peerInfo("p2", "Grace", {
          mediaState: { audioEnabled: false, videoEnabled: true },
          audioLocked: true,
        }),
      ],
    });
    expect(buttonsFor("p2")).toEqual([
      "Ask Grace to unmute",
      "Turn off Grace's camera",
      "Block Grace's chat",
      "Make Grace a co-host",
      "Remove Grace from the meeting",
    ]);
  });
});

describe("ParticipantList: role-scoped permissions mirror the server", () => {
  it("gives a co-host only participant-targeted moderation and no co-host management", () => {
    setup({
      self: selfInfo({ id: "p2", name: "Grace", role: "co-host" }),
      peers: [
        peerInfo("p1", "Ada", { role: "host" }),
        peerInfo("p3", "Linus", { role: "participant" }),
        peerInfo("p4", "Margaret", { role: "co-host" }),
      ],
    });

    expect(buttonsFor("p1")).toEqual([]);
    expect(buttonsFor("p2")).toEqual([]);
    expect(buttonsFor("p4")).toEqual([]);
    expect(buttonsFor("p3")).toEqual([
      "Mute Linus",
      "Turn off Linus's camera",
      "Block Linus's chat",
      "Remove Linus from the meeting",
    ]);
  });

  it("gives a participant no actions anywhere, including on other participants", () => {
    setup({
      self: selfInfo({ id: "p3", name: "Linus", role: "participant" }),
      peers: [
        peerInfo("p1", "Ada", { role: "host" }),
        peerInfo("p2", "Grace", { role: "co-host" }),
        peerInfo("p4", "Margaret"),
      ],
    });

    for (const id of ["p1", "p2", "p3", "p4"]) {
      expect(buttonsFor(id)).toEqual([]);
    }
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
  });

  it.each<Role>(["host", "co-host", "participant"])(
    "applies the same matrix for a %s actor on a muted/blocked target",
    (role) => {
      setup({
        self: selfInfo({ id: "actor", name: "Actor", role }),
        peers: [
          peerInfo("t", "Target", {
            mediaState: MEDIA_OFF,
            audioLocked: true,
            videoLocked: true,
            chatBlocked: true,
          }),
        ],
      });
      const expectedCount =
        role === "host" ? 5 : role === "co-host" ? 4 : 0;
      expect(buttonsFor("t")).toHaveLength(expectedCount);
    },
  );
});

describe("ParticipantList: names", () => {
  it("falls back to Guest for a blank peer name and You for a blank self name", () => {
    setup({
      self: selfInfo({ id: "p1", name: "  ", role: "participant" }),
      peers: [peerInfo("p2", "  ")],
    });
    expect(screen.getByTestId("participant-p1")).toHaveAccessibleName("You (you)");
    expect(screen.getByTestId("participant-p2")).toHaveAccessibleName("Guest");
  });
});
