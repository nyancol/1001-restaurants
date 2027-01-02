import { describe, expect, it } from "vitest";
import {
  mapsOpenUrlFor,
  mergeDuplicateRating,
  parseDetails,
  prettifyVenueType,
  venueTypeLabelFromDetails,
  type Place,
} from "./api";

describe("prettifyVenueType", () => {
  it("prettifies snake_case codes", () => {
    expect(prettifyVenueType("indian_restaurant")).toBe("Indian Restaurant");
  });
  it("filters generic types and non-strings", () => {
    expect(prettifyVenueType("point_of_interest")).toBeNull();
    expect(prettifyVenueType("establishment")).toBeNull();
    expect(prettifyVenueType(null)).toBeNull();
    expect(prettifyVenueType("")).toBeNull();
  });
});

describe("venueTypeLabelFromDetails", () => {
  it("prefers primaryTypeDisplayName.text verbatim", () => {
    expect(
      venueTypeLabelFromDetails({ primaryTypeDisplayName: { text: "Indian restaurant" } }),
    ).toBe("Indian restaurant");
  });
  it("falls back to prettified primaryType", () => {
    expect(venueTypeLabelFromDetails({ primaryType: "indian_restaurant" })).toBe(
      "Indian Restaurant",
    );
  });
  it("falls back to first usable types entry, skipping generics", () => {
    expect(
      venueTypeLabelFromDetails({ types: ["point_of_interest", "establishment", "cafe"] }),
    ).toBe("Cafe");
  });
  it("returns null when no usable type data", () => {
    expect(venueTypeLabelFromDetails({})).toBeNull();
    expect(venueTypeLabelFromDetails({ types: ["point_of_interest"] })).toBeNull();
  });
});

describe("parseDetails venueTypeLabel", () => {
  it("plumbs the label through while still inferring the icon", () => {
    const d = parseDetails(
      {
        id: "p1",
        displayName: { text: "Taj" },
        primaryType: "indian_restaurant",
        primaryTypeDisplayName: { text: "Indian restaurant" },
        types: ["indian_restaurant", "restaurant"],
      },
      "p1",
      "Taj",
    );
    expect(d.venueTypeLabel).toBe("Indian restaurant");
    expect(d.icon).toBe("fork");
  });
});

describe("mergeDuplicateRating", () => {
  it("preserves stored rating when draft is null", () => {
    expect(mergeDuplicateRating(null, 4)).toBe(4);
  });
  it("applies explicit draft rating over stored", () => {
    expect(mergeDuplicateRating(5, 4)).toBe(5);
  });
  it("stays null when neither exists", () => {
    expect(mergeDuplicateRating(null, null)).toBeNull();
  });
});

function place(overrides: Partial<Place> = {}): Place {
  return {
    id: "p1",
    ownerId: "u1",
    googlePlaceId: null,
    name: "Le Servan",
    address: "32 Rue Saint-Maur, Paris",
    lat: null,
    lng: null,
    status: "WANT_TO_GO",
    icon: "fork",
    tags: [],
    rating: null,
    note: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("mapsOpenUrlFor", () => {
  it("builds a universal link from coordinates and Google place id", () => {
    expect(mapsOpenUrlFor(place({ googlePlaceId: "ChIJ123", lat: 48.865, lng: 2.3785 }))).toBe(
      "https://www.google.com/maps/search/?api=1&query=48.865%2C2.3785&query_place_id=ChIJ123",
    );
  });

  it("falls back to place id with the place name when coordinates are missing", () => {
    expect(mapsOpenUrlFor(place({ googlePlaceId: "ChIJ123" }))).toBe(
      "https://www.google.com/maps/search/?api=1&query=Le%20Servan&query_place_id=ChIJ123",
    );
  });

  it("uses coordinates alone when there is no Google place id", () => {
    expect(mapsOpenUrlFor(place({ lat: 48.865, lng: 2.3785 }))).toBe(
      "https://www.google.com/maps/search/?api=1&query=48.865%2C2.3785",
    );
  });

  it("falls back to a snapshotted Maps URL, then null", () => {
    expect(mapsOpenUrlFor(place({ googleMapsUri: "https://maps.google.com/?cid=42" }))).toBe(
      "https://maps.google.com/?cid=42",
    );
    expect(mapsOpenUrlFor(place())).toBeNull();
  });
});
