// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LanguageProvider } from "../i18n/LanguageContext";
import AppFooter, { REPO_URL, REPO_NAME } from "./AppFooter";

afterEach(() => {
  vi.unstubAllEnvs();
  cleanup();
});

function renderFooter() {
  return render(
    <LanguageProvider>
      <AppFooter />
    </LanguageProvider>,
  );
}

describe("AppFooter version rendering", () => {
  it("renders v<version> when VITE_APP_VERSION is injected", () => {
    vi.stubEnv("VITE_APP_VERSION", "1.2.3");
    renderFooter();
    expect(screen.getByText("v1.2.3")).toBeTruthy();
  });

  it("falls back to 'dev' when VITE_APP_VERSION is empty", () => {
    vi.stubEnv("VITE_APP_VERSION", "");
    renderFooter();
    expect(screen.getByText("dev")).toBeTruthy();
  });

  it("falls back to 'dev' when VITE_APP_VERSION is unset", () => {
    vi.stubEnv("VITE_APP_VERSION", undefined);
    renderFooter();
    expect(screen.getByText("dev")).toBeTruthy();
  });

  it("renders an accessible version label", () => {
    vi.stubEnv("VITE_APP_VERSION", "0.2.0");
    renderFooter();
    expect(screen.getByLabelText("Application version").textContent).toBe("v0.2.0");
  });
});

describe("AppFooter repository link", () => {
  it("links to the public repo in a new tab", () => {
    renderFooter();
    const link = screen.getByRole("link") as HTMLAnchorElement;
    expect(link.href).toBe(REPO_URL);
    expect(link.textContent).toBe(REPO_NAME);
    expect(link.target).toBe("_blank");
    expect(link.rel).toContain("noreferrer");
    expect(link.getAttribute("aria-label")).toBe("Open the source repository on GitHub");
  });

  it("renders the app title and language switcher", () => {
    renderFooter();
    expect(screen.getByText("In my Belly")).toBeTruthy();
    expect(screen.getByRole("group")).toBeTruthy();
  });
});

describe("AppFooter Send feedback entry point", () => {
  it("renders a Send feedback button and opens the Bug/Idea dialog on click", () => {
    renderFooter();
    const button = screen.getByRole("button", { name: "Send feedback about the app" });
    expect(button.textContent).toBe("Send feedback");
    fireEvent.click(button);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Send feedback" })).toBeTruthy();
    expect(screen.getByLabelText("Observed behavior")).toBeTruthy();
    // Not-configured/error surfaces are handled inside the dialog; the
    // footer itself reveals no configuration details.
  });

  it("closes the dialog without leaving it stuck", () => {
    renderFooter();
    fireEvent.click(screen.getByRole("button", { name: "Send feedback about the app" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
