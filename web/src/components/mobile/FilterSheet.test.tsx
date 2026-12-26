// @vitest-environment jsdom
import React, { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import FilterSheet from "./FilterSheet";
import { invalidateTagCache } from "../TagCombobox";
import { LanguageProvider } from "../../i18n/LanguageContext";
import * as api from "../../lib/api";

vi.mock("../../lib/api", async (orig) => {
  const actual: any = await orig();
  return { ...actual, getTags: vi.fn(), patchTag: vi.fn(), deleteTag: vi.fn(), createTag: vi.fn() };
});

const TAGS = [
  { tag: "japonais", color: "#D64545", count: 8 },
  { tag: "italien", color: "#0090FF", count: 5 },
  { tag: "bistrot", color: "#2FA84F", count: 3 },
];

function renderEn(ui: React.ReactElement) {
  try {
    localStorage.setItem("oyster-lang", "en");
  } catch {
    /* ignore */
  }
  document.documentElement.lang = "en";
  return render(<LanguageProvider>{ui}</LanguageProvider>);
}

function Harness({ onChange }: { onChange?: (tags: string[]) => void }) {
  const [tags, setTags] = useState<string[]>([]);
  return (
    <FilterSheet
      open
      onClose={() => {}}
      tags={tags}
      setTags={(next) => {
        onChange?.(next);
        setTags(next);
      }}
      openEnabled={false}
      setOpenEnabled={() => {}}
      openAt=""
      setOpenAt={() => {}}
      price=""
      setPrice={() => {}}
      status=""
      setStatus={() => {}}
      counts={{ all: 3, want: 1, been: 2 }}
      resultCount={3}
    />
  );
}

describe("FilterSheet tag autocomplete", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    invalidateTagCache();
    (api.getTags as any).mockResolvedValue(TAGS);
  });
  afterEach(() => cleanup());

  it("shows matching tag suggestions while typing without creating tags", async () => {
    renderEn(<Harness />);
    await screen.findByRole("option", { name: "add filter japonais (8 places)" });
    fireEvent.change(screen.getByLabelText("search tags"), { target: { value: "ita" } });
    expect(screen.queryByRole("option", { name: "add filter japonais (8 places)" })).toBeNull();
    expect(screen.getByRole("option", { name: "add filter italien (5 places)" })).toBeTruthy();
    expect(screen.queryByText(/Create/)).toBeNull();
  });

  it("toggles the active filter when tapping a suggestion and shows a removable chip", async () => {
    const onChange = vi.fn();
    renderEn(<Harness onChange={onChange} />);
    const option = await screen.findByRole("option", { name: "add filter italien (5 places)" });
    fireEvent.click(option);
    expect(onChange).toHaveBeenCalledWith(["italien"]);
    const remove = await screen.findByRole("button", { name: "Remove italien filter" });
    expect(screen.getByText("italien")).toBeTruthy();
    fireEvent.click(remove);
    expect(onChange).toHaveBeenLastCalledWith([]);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Remove italien filter" })).toBeNull(),
    );
    expect(screen.getByRole("option", { name: "add filter italien (5 places)" })).toBeTruthy();
  });

  it("shows no-matches for unknown text and Enter adds no tag", async () => {
    const onChange = vi.fn();
    renderEn(<Harness onChange={onChange} />);
    await screen.findByRole("option", { name: "add filter japonais (8 places)" });
    const input = screen.getByLabelText("search tags");
    fireEvent.change(input, { target: { value: "zzz" } });
    expect(screen.getByText("No matches.")).toBeTruthy();
    expect(screen.queryByText(/Create/)).toBeNull();
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Remove zzz filter" })).toBeNull();
  });
});
