// @vitest-environment jsdom
import React from "react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import FeedbackDialog from "./FeedbackDialog";
import { LanguageProvider } from "../i18n/LanguageContext";
import { ApiError } from "../lib/api";

import * as api from "../lib/api";

vi.mock("../lib/api", async (orig) => {
  const actual: any = await orig();
  return { ...actual, apiFetch: vi.fn() };
});

function renderEn(ui: React.ReactElement) {
  try {
    localStorage.setItem("oyster-lang", "en");
  } catch {
    /* ignore */
  }
  document.documentElement.lang = "en";
  return render(<LanguageProvider>{ui}</LanguageProvider>);
}

function openDialog() {
  return renderEn(<FeedbackDialog open onClose={() => {}} />);
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

const LABELS_BUG = ["Title", "Observed behavior", "Expected behavior", "Reproduction steps"];

describe("FeedbackDialog", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });
  afterEach(() => cleanup());

  it("renders the bug form by default with typed fields and counters", () => {
    openDialog();
    expect(screen.getByText("Send feedback")).toBeTruthy();
    expect(screen.getByText("Bug")).toBeTruthy();
    expect(screen.getByText("Idea")).toBeTruthy();
    for (const label of LABELS_BUG) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    expect(screen.queryByLabelText("Problem")).toBeNull();
    expect(screen.getByText("0/140")).toBeTruthy();
    // Submit disabled while the form is empty.
    const submit = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
  });

  it("toggles to the idea form and back", () => {
    openDialog();
    fireEvent.click(screen.getByRole("radio", { name: "Idea" }));
    expect(screen.getByLabelText("Problem")).toBeTruthy();
    expect(screen.getByLabelText("Done looks like")).toBeTruthy();
    expect(screen.queryByLabelText("Observed behavior")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Bug" }));
    expect(screen.getByLabelText("Observed behavior")).toBeTruthy();
  });

  it("shows field-level validation and keeps submit disabled for over-length input", () => {
    openDialog();
    fill("Title", "x".repeat(141));
    fill("Observed behavior", "o");
    fill("Expected behavior", "e");
    fill("Reproduction steps", "r");
    fireEvent.blur(screen.getByLabelText("Title"));
    expect(screen.getByText("Keep it under 140 characters.")).toBeTruthy();
    const submit = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(api.apiFetch as any).not.toHaveBeenCalled();
  });

  it("submits the bug payload and shows the success state with the issue link", async () => {
    (api.apiFetch as any).mockResolvedValue({
      number: 42,
      url: "https://github.com/nyancol/1001-restaurants/issues/42",
    });
    openDialog();
    fill("Title", "Map is blank");
    fill("Observed behavior", "no tiles");
    fill("Expected behavior", "tiles");
    fill("Reproduction steps", "open /");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByText("Thank you!")).toBeTruthy());
    expect(api.apiFetch as any).toHaveBeenCalledWith("/api/v1/feedback", expect.anything());
    const link = screen.getByRole("link", {
      name: /View your report on GitHub/,
    }) as HTMLAnchorElement;
    expect(link.href).toBe("https://github.com/nyancol/1001-restaurants/issues/42");
  });

  it("sends the idea payload shape", async () => {
    (api.apiFetch as any).mockResolvedValue({ number: 7, url: "https://x/issues/7" });
    openDialog();
    fireEvent.click(screen.getByRole("radio", { name: "Idea" }));
    fill("Title", "idea t");
    fill("Problem", "p");
    fill("Done looks like", "d");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByText("Thank you!")).toBeTruthy());
    const [, init] = (api.apiFetch as any).mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({
      type: "idea",
      title: "idea t",
      problem: "p",
      done: "d",
    });
  });

  it("maps a 422 to the validation notice", async () => {
    (api.apiFetch as any).mockRejectedValue(
      new ApiError("validation_error", 422, { error: "validation_error" }),
    );
    openDialog();
    fill("Title", "t");
    fill("Observed behavior", "o");
    fill("Expected behavior", "e");
    fill("Reproduction steps", "r");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByText(/Check the highlighted fields/)).toBeTruthy());
  });

  it("maps a 429 to the rate-limit notice", async () => {
    (api.apiFetch as any).mockRejectedValue(
      new ApiError("rate_limited", 429, { error: "rate_limited" }),
    );
    openDialog();
    fill("Title", "t");
    fill("Observed behavior", "o");
    fill("Expected behavior", "e");
    fill("Reproduction steps", "r");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByText(/Too many submissions/)).toBeTruthy());
  });

  it("maps a 503 to the not-available notice without exposing internals", async () => {
    (api.apiFetch as any).mockRejectedValue(
      new ApiError("feedback_not_configured", 503, { error: "feedback_not_configured" }),
    );
    openDialog();
    fill("Title", "t");
    fill("Observed behavior", "o");
    fill("Expected behavior", "e");
    fill("Reproduction steps", "r");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(
        screen.getByText("Feedback is not available right now. Try again later."),
      ).toBeTruthy(),
    );
    expect(screen.queryByText(/config/i)).toBeNull();
  });

  it("maps a 500 to the generic failure notice", async () => {
    (api.apiFetch as any).mockRejectedValue(
      new ApiError("internal_error", 500, { error: "internal_error" }),
    );
    openDialog();
    fill("Title", "t");
    fill("Observed behavior", "o");
    fill("Expected behavior", "e");
    fill("Reproduction steps", "r");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByText("Submission failed — try again.")).toBeTruthy());
  });
});
