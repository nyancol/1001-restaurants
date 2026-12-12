import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import config from "../vite.config";

// Provenance contract: the Vite build must inject the app version from the
// repo-root package.json (the same source release.yml enforces against v*
// tags) as import.meta.env.VITE_APP_VERSION, consumed by the footer.
describe("vite.config VITE_APP_VERSION injection", () => {
  it("injects the root package.json version as VITE_APP_VERSION", () => {
    const pkg = JSON.parse(readFileSync(path.resolve("package.json"), "utf8")) as {
      version: string;
    };
    const define = (config as { define?: Record<string, string> }).define ?? {};
    expect(define["import.meta.env.VITE_APP_VERSION"]).toBe(JSON.stringify(pkg.version));
  });

  it("injects a non-empty version", () => {
    const define = (config as { define?: Record<string, string> }).define ?? {};
    const raw = define["import.meta.env.VITE_APP_VERSION"];
    expect(typeof raw).toBe("string");
    expect(JSON.parse(raw ?? '""')).toBeTruthy();
  });
});
