// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import PlaceActionBar from "./PlaceActionBar";
import { LanguageProvider } from "../i18n/LanguageContext";
import type { Place } from "../lib/api";

const PLACE: Place = {
  id: "p1",
  ownerId: "u1",
  googlePlaceId: "ChIJ123",
  name: "Le Servan",
  address: "32 Rue Saint-Maur, Paris",
  lat: 48.865,
  lng: 2.3785,
  status: "WANT_TO_GO",
  icon: "fork",
  tags: [],
  rating: null,
  note: null,
  createdAt: 1,
  updatedAt: 1,
};

function mockViewport(isDesktop: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: isDesktop,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function renderEn(ui: React.ReactElement) {
  try {
    localStorage.setItem("oyster-lang", "en");
  } catch {
    /* ignore */
  }
  document.documentElement.lang = "en";
  return render(<LanguageProvider>{ui}</LanguageProvider>);
}

describe("PlaceActionBar Open on Google Maps button", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });
  afterEach(() => cleanup());

  it("shows a mobile universal Google Maps link built from coordinates and place id", () => {
    mockViewport(false);
    renderEn(<PlaceActionBar place={PLACE} onEdit={() => {}} onRefresh={async () => {}} />);
    const link = screen.getByRole("link", { name: "Open on Google Maps" }) as HTMLAnchorElement;
    expect(link.href).toBe(
      "https://www.google.com/maps/search/?api=1&query=48.865%2C2.3785&query_place_id=ChIJ123",
    );
    expect(link.target).toBe("_blank");
    expect(link.rel).toContain("noopener");
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "copy Google Maps link" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "refresh place from Google" })).toBeTruthy();
  });

  it("is hidden on desktop web while the other actions remain", () => {
    mockViewport(true);
    renderEn(<PlaceActionBar place={PLACE} onEdit={() => {}} onRefresh={async () => {}} />);
    expect(screen.queryByRole("link", { name: "Open on Google Maps" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "copy Google Maps link" })).toBeTruthy();
  });

  it("still shows the Maps link in read-only mode on mobile", () => {
    mockViewport(false);
    renderEn(<PlaceActionBar place={PLACE} onEdit={() => {}} readOnly />);
    expect(screen.getByRole("link", { name: "Open on Google Maps" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("hides the Maps link when the place has no coordinates, place id or Maps URL", () => {
    mockViewport(false);
    renderEn(
      <PlaceActionBar
        place={{ ...PLACE, googlePlaceId: null, lat: null, lng: null }}
        onEdit={() => {}}
      />,
    );
    expect(screen.queryByRole("link", { name: "Open on Google Maps" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
  });
});
