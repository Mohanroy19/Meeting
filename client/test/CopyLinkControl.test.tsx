import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COPIED_MESSAGE,
  COPY_FAILED_MESSAGE,
  CopyLinkControl,
} from "../src/components/CopyLinkControl";

const URL = "https://meet.example.test/room/AbCdEfGhIjKlMnOpQrStUv";
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value });
}

afterEach(() => {
  if (originalClipboard !== undefined) {
    Object.defineProperty(navigator, "clipboard", originalClipboard);
  } else {
    Reflect.deleteProperty(navigator, "clipboard");
  }
});

describe("CopyLinkControl", () => {
  it("shows the meeting link in a read-only, labelled field with a copy button", () => {
    render(<CopyLinkControl url={URL} />);

    const input = screen.getByLabelText("Meeting link");
    expect(input).toHaveValue(URL);
    expect(input).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "Copy link" })).toBeEnabled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("supports a custom label", () => {
    render(<CopyLinkControl url={URL} label="Invite link" />);
    expect(screen.getByLabelText("Invite link")).toHaveValue(URL);
  });

  it("copies the link to the clipboard and confirms with a status message", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    render(<CopyLinkControl url={URL} />);

    await user.click(screen.getByRole("button", { name: "Copy link" }));

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(URL);
    expect(await screen.findByRole("status")).toHaveTextContent(COPIED_MESSAGE);
    expect(screen.getByRole("button", { name: "Copy link" })).toHaveTextContent("Copied");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the failure fallback and focuses/selects the selectable link when copying rejects", async () => {
    const user = userEvent.setup();
    const writeText = vi
      .fn()
      .mockRejectedValue(new DOMException("Clipboard blocked", "NotAllowedError"));
    setClipboard({ writeText });
    render(<CopyLinkControl url={URL} />);
    const input = screen.getByLabelText("Meeting link") as HTMLInputElement;

    await user.click(screen.getByRole("button", { name: "Copy link" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(COPY_FAILED_MESSAGE);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(input).toHaveFocus();
    expect(input).toHaveValue(URL);
    expect(input).toHaveAttribute("readonly");
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(URL.length);
  });

  it("uses the same fallback when the Clipboard API is unavailable", async () => {
    const user = userEvent.setup();
    setClipboard(undefined);
    render(<CopyLinkControl url={URL} />);

    await user.click(screen.getByRole("button", { name: "Copy link" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(COPY_FAILED_MESSAGE);
    expect(screen.getByLabelText("Meeting link")).toHaveValue(URL);
  });

  it("clears previous feedback when the URL changes", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    const { rerender } = render(<CopyLinkControl url={URL} />);

    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(await screen.findByRole("status")).toBeInTheDocument();

    const nextUrl = "https://meet.example.test/room/ZyXwVuTsRqPoNmLkJiHgFe";
    rerender(<CopyLinkControl url={nextUrl} />);

    expect(screen.getByLabelText("Meeting link")).toHaveValue(nextUrl);
    await waitFor(() =>
      expect(screen.queryByRole("status")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "Copy link" })).toHaveTextContent("Copy link");
  });
});
