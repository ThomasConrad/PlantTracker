import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlantHearts } from "./PlantHearts";

const mocks = vi.hoisted(() => ({
  getMessages: vi.fn(),
  navigate: vi.fn(),
  request: vi.fn(),
}));

vi.mock("@solidjs/router", () => ({
  useNavigate: () => mocks.navigate,
}));

vi.mock("@/api/client", () => ({
  apiClient: {
    request: mocks.request,
  },
}));

vi.mock("@/api/coach", () => ({
  coachApi: {
    getMessages: mocks.getMessages,
  },
}));

afterEach(() => {
  cleanup();
  mocks.getMessages.mockReset();
  mocks.navigate.mockReset();
  mocks.request.mockReset();
});

describe("PlantHearts", () => {
  it("opens documented health details without triggering its parent card", async () => {
    const parentClick = vi.fn();
    mocks.request.mockResolvedValue({
      hearts: 3.5,
      score: 0.7,
      scoredAt: "2026-06-06T10:00:00Z",
      reasoning: "Yellow lower leaves and one overdue watering task.",
    });
    mocks.getMessages.mockResolvedValue({
      conversationId: "conversation-1",
      messages: [
        {
          id: "message-1",
          role: "assistant",
          content:
            "Plant is at 3.5/5 hearts.\nWhy: Yellow leaves.\nNudge: Complete the overdue watering task. Why: Restoring documented care adherence removes that source of lost hearts.",
          suggestions: [],
          createdAt: "2026-06-06T10:00:00Z",
        },
      ],
    });

    render(() => (
      <div onClick={parentClick}>
        <PlantHearts plantId="plant-1" />
      </div>
    ));

    const heartButton = await screen.findByRole("button", {
      name: /plant health: 3.5 out of 5 hearts/i,
    });
    fireEvent.click(heartButton);

    expect(parentClick).not.toHaveBeenCalled();
    expect(screen.getByText("What seems wrong")).toBeTruthy();
    expect(
      screen.getByText("Yellow lower leaves and one overdue watering task."),
    ).toBeTruthy();
    expect(screen.getByText("What can be done")).toBeTruthy();
    expect(
      await screen.findByText("Complete the overdue watering task."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Why: Restoring documented care adherence removes that source of lost hearts.",
      ),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Open coach" }),
    );
    expect(mocks.navigate).toHaveBeenCalledWith("/plants/plant-1/coach");
  });
});
