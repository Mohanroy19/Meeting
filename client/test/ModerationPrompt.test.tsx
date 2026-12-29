import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ModerationPrompt } from "../src/components/ModerationPrompt";
import { StatusNotice } from "../src/components/StatusNotice";

describe("ModerationPrompt", () => {
  it("renders an ask-unmute prompt naming the moderator with Unmute and Dismiss", async () => {
    const user = userEvent.setup();
    const onAccept = vi.fn();
    const onDismiss = vi.fn();
    render(
      <ModerationPrompt
        prompt={{
          action: "ask-unmute",
          byName: "Grace",
          message: "Grace asked you to unmute",
        }}
        onAccept={onAccept}
        onDismiss={onDismiss}
      />,
    );

    const dialog = screen.getByRole("alertdialog", { name: "Grace asked you to unmute" });
    expect(dialog).toHaveAccessibleDescription(/microphone is muted/i);
    expect(screen.getByText("Grace asked you to unmute")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Unmute" }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("renders an ask-camera-on prompt with Turn on camera and Dismiss", async () => {
    const user = userEvent.setup();
    const onAccept = vi.fn();
    const onDismiss = vi.fn();
    render(
      <ModerationPrompt
        prompt={{
          action: "ask-camera-on",
          byName: "Ada",
          message: "Ada asked you to turn on your camera",
        }}
        onAccept={onAccept}
        onDismiss={onDismiss}
      />,
    );

    const dialog = screen.getByRole("alertdialog", {
      name: "Ada asked you to turn on your camera",
    });
    expect(dialog).toHaveAccessibleDescription(/camera is off/i);
    expect(screen.queryByRole("button", { name: "Unmute" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Turn on camera" }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe("StatusNotice", () => {
  it("renders nothing without a notice", () => {
    const { container } = render(<StatusNotice notice={null} onDismiss={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders a dismissible role=status banner", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(<StatusNotice notice="Grace is now a co-host" onDismiss={onDismiss} />);

    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("Grace is now a co-host");
    const dismiss = screen.getByRole("button", { name: "Dismiss notification" });
    expect(dismiss).toHaveTextContent("Dismiss");
    await user.click(dismiss);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
