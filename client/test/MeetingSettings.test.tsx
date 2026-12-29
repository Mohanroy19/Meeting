import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Role } from "../src/call/protocol";
import {
  MeetingSettings,
  type MeetingSettingsProps,
} from "../src/components/MeetingSettings";
import { DEFAULT_SETTINGS, selfInfo } from "./fakes/meeting";

function setup(overrides: Partial<MeetingSettingsProps> = {}) {
  const props: MeetingSettingsProps = {
    self: selfInfo({ id: "p1", name: "Ada", role: "host" }),
    settings: { ...DEFAULT_SETTINGS },
    onSetLocked: vi.fn(),
    onSetWaitingRoom: vi.fn(),
    onSetChatEnabled: vi.fn(),
    onMuteAll: vi.fn(),
    onEndMeeting: vi.fn(),
    ...overrides,
  };
  const result = render(<MeetingSettings {...props} />);
  return { ...result, props };
}

describe("MeetingSettings", () => {
  it("renders nothing for a regular participant", () => {
    const { container } = setup({
      self: selfInfo({ id: "p3", name: "Linus", role: "participant" }),
    });
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("heading", { name: "Meeting settings" })).not.toBeInTheDocument();
  });

  it.each<Role>(["host", "co-host"])(
    "shows the settings heading and the three toggles for a %s",
    (role) => {
      setup({ self: selfInfo({ role }) });
      expect(screen.getByRole("heading", { name: "Meeting settings" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Lock meeting" })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      expect(screen.getByRole("button", { name: "Waiting room" })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      expect(screen.getByRole("button", { name: "Disable chat" })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    },
  );

  it("shows Mute all and End meeting for everyone only to the host", () => {
    setup({ self: selfInfo({ role: "host" }) });
    expect(screen.getByRole("button", { name: "Mute all" })).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "End meeting for everyone" }),
    ).toBeEnabled();
  });

  it("hides host-only actions from a co-host", () => {
    setup({ self: selfInfo({ id: "p2", name: "Grace", role: "co-host" }) });
    expect(screen.getByRole("button", { name: "Lock meeting" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Mute all" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "End meeting for everyone" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "Confirm ending the meeting" }),
    ).not.toBeInTheDocument();
  });

  it("reflects current settings in labels and aria-pressed, and toggles each setting", async () => {
    const user = userEvent.setup();
    const { props } = setup({
      settings: { locked: true, waitingRoomEnabled: true, chatEnabled: false },
    });

    const unlock = screen.getByRole("button", { name: "Unlock meeting" });
    const waiting = screen.getByRole("button", { name: "Waiting room" });
    const enableChat = screen.getByRole("button", { name: "Enable chat" });
    expect(unlock).toHaveAttribute("aria-pressed", "true");
    expect(waiting).toHaveAttribute("aria-pressed", "true");
    expect(enableChat).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "Disable chat" })).not.toBeInTheDocument();

    await user.click(unlock);
    expect(props.onSetLocked).toHaveBeenCalledWith(false);
    await user.click(waiting);
    expect(props.onSetWaitingRoom).toHaveBeenCalledWith(false);
    await user.click(enableChat);
    expect(props.onSetChatEnabled).toHaveBeenCalledWith(true);
  });

  it("toggles from the default state in the opposite direction", async () => {
    const user = userEvent.setup();
    const { props } = setup();

    await user.click(screen.getByRole("button", { name: "Lock meeting" }));
    expect(props.onSetLocked).toHaveBeenCalledWith(true);
    await user.click(screen.getByRole("button", { name: "Waiting room" }));
    expect(props.onSetWaitingRoom).toHaveBeenCalledWith(true);
    await user.click(screen.getByRole("button", { name: "Disable chat" }));
    expect(props.onSetChatEnabled).toHaveBeenCalledWith(false);
  });

  it("calls onMuteAll from Mute all", async () => {
    const user = userEvent.setup();
    const { props } = setup();
    await user.click(screen.getByRole("button", { name: "Mute all" }));
    expect(props.onMuteAll).toHaveBeenCalledTimes(1);
    expect(props.onEndMeeting).not.toHaveBeenCalled();
  });

  it("requires confirmation before ending the meeting for everyone, and Cancel backs out", async () => {
    const user = userEvent.setup();
    const { props } = setup();

    // First click only opens the confirmation step.
    await user.click(screen.getByRole("button", { name: "End meeting for everyone" }));
    expect(props.onEndMeeting).not.toHaveBeenCalled();
    const confirm = screen.getByRole("group", { name: "Confirm ending the meeting" });
    expect(
      within(confirm).getByText(/Everyone will be disconnected/i),
    ).toBeInTheDocument();
    expect(within(confirm).getByRole("button", { name: "End for everyone" })).toBeEnabled();
    // The trigger is replaced by the confirmation group while confirming.
    expect(
      screen.queryByRole("button", { name: "End meeting for everyone" }),
    ).not.toBeInTheDocument();

    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(props.onEndMeeting).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("group", { name: "Confirm ending the meeting" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "End meeting for everyone" }),
    ).toBeInTheDocument();

    // Confirm path: sends end-meeting exactly once and closes the confirmation.
    await user.click(screen.getByRole("button", { name: "End meeting for everyone" }));
    const secondConfirm = screen.getByRole("group", { name: "Confirm ending the meeting" });
    await user.click(within(secondConfirm).getByRole("button", { name: "End for everyone" }));
    expect(props.onEndMeeting).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("group", { name: "Confirm ending the meeting" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "End meeting for everyone" }),
    ).toBeInTheDocument();
  });
});
