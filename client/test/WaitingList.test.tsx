import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { WaitingList, type WaitingListProps } from "../src/components/WaitingList";
import { waitingInfo } from "./fakes/meeting";

function setup(overrides: Partial<WaitingListProps> = {}) {
  const props: WaitingListProps = {
    waiting: [waitingInfo("w1", "Grace"), waitingInfo("w2", "Linus")],
    onAdmit: vi.fn(),
    onReject: vi.fn(),
    ...overrides,
  };
  const result = render(<WaitingList {...props} />);
  return { ...result, props };
}

describe("WaitingList", () => {
  it("lists waiting visitors in arrival order with a pending count", () => {
    setup();
    expect(screen.getByRole("heading", { name: "Waiting to join" })).toBeInTheDocument();
    expect(screen.getByLabelText("2 waiting")).toHaveTextContent("2");

    const items = screen.getAllByRole("listitem");
    expect(items.map((item) => item.getAttribute("data-testid"))).toEqual([
      "waiting-w1",
      "waiting-w2",
    ]);
    expect(items[0]).toHaveTextContent("Grace");
    expect(items[1]).toHaveTextContent("Linus");
  });

  it("shows an empty state and a zero count when nobody is waiting", () => {
    setup({ waiting: [] });
    expect(screen.getByLabelText("0 waiting")).toHaveTextContent("0");
    expect(screen.getByText("No one is waiting right now.")).toBeInTheDocument();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });

  it("offers accessible Admit and Reject buttons per visitor and forwards the waiter id", async () => {
    const user = userEvent.setup();
    const { props } = setup();

    const grace = screen.getByTestId("waiting-w1");
    const linus = screen.getByTestId("waiting-w2");
    expect(within(grace).getByRole("button", { name: "Admit Grace" })).toHaveTextContent(
      "Admit",
    );
    expect(within(grace).getByRole("button", { name: "Reject Grace" })).toHaveTextContent(
      "Reject",
    );

    await user.click(within(grace).getByRole("button", { name: "Admit Grace" }));
    expect(props.onAdmit).toHaveBeenCalledWith("w1");
    await user.click(within(linus).getByRole("button", { name: "Reject Linus" }));
    expect(props.onReject).toHaveBeenCalledWith("w2");
    expect(props.onAdmit).toHaveBeenCalledTimes(1);
    expect(props.onReject).toHaveBeenCalledTimes(1);
  });

  it("shows a single waiter with a count of one", () => {
    setup({ waiting: [waitingInfo("w9", "Margaret")] });
    expect(screen.getByLabelText("1 waiting")).toHaveTextContent("1");
    expect(screen.getByRole("button", { name: "Admit Margaret" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Reject Margaret" })).toBeEnabled();
  });
});
