import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { loadConfig } from "../src/config.js";

// Owner decision (binding): the GitHub App creds are a HARD requirement.
// Absent or partial FEEDBACK_GITHUB_* fails the boot via the existing
// `Invalid config:` pattern; FEEDBACK_GITHUB_REPO must look like owner/name.

// Throwaway RSA key generated at runtime — no key material literal in
// the fixture (betterleaks scans the source; a real key is harmless).
const TEST_PEM = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

const GOOD = {
  FEEDBACK_GITHUB_APP_ID: "123456",
  FEEDBACK_GITHUB_PRIVATE_KEY: TEST_PEM,
  FEEDBACK_GITHUB_INSTALLATION_ID: "456",
  FEEDBACK_GITHUB_REPO: "nyancol/1001-restaurants",
};

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { NODE_ENV: "test", SESSION_SECRET: "test-secret-12345678901234567890", ...extra } as any;
}

describe("feedback config wiring (hard requirement)", () => {
  it("boots with all four set and feedbackEnabled true", () => {
    const c = loadConfig(env({ ...GOOD }));
    expect(c.feedbackEnabled).toBe(true);
    expect(c.feedbackGithubAppId).toBe("123456");
    expect(c.feedbackGithubInstallationId).toBe("456");
    expect(c.feedbackGithubRepo).toBe("nyancol/1001-restaurants");
  });

  it("fails the boot when every FEEDBACK_GITHUB_* variable is unset", () => {
    expect(() => loadConfig(env())).toThrow(/Invalid config: FEEDBACK_GITHUB_\*/);
  });

  it("fails the boot on a partial set (each variant)", () => {
    const variants = Object.keys(GOOD).map((k) => ({ ...GOOD, [k]: undefined }));
    for (const v of variants) {
      expect(() => loadConfig(env(v as any))).toThrow(/Invalid config: FEEDBACK_GITHUB_\*/);
    }
    expect(() =>
      loadConfig(
        env({
          FEEDBACK_GITHUB_APP_ID: "123456",
          FEEDBACK_GITHUB_PRIVATE_KEY: TEST_PEM,
          FEEDBACK_GITHUB_INSTALLATION_ID: "456",
        } as any),
      ),
    ).toThrow(/Invalid config: FEEDBACK_GITHUB_\*/);
  });

  it("trims whitespace-only values to empty (same fail closed)", () => {
    expect(() =>
      loadConfig(env({ ...GOOD, FEEDBACK_GITHUB_INSTALLATION_ID: "   " } as any)),
    ).toThrow(/Invalid config: FEEDBACK_GITHUB_\*/);
  });

  it("fails the boot when FEEDBACK_GITHUB_REPO does not look like owner/name", () => {
    for (const repo of ["just-owner", "/noname", "owner/", "owner/mid/name"]) {
      expect(() => loadConfig(env({ ...GOOD, FEEDBACK_GITHUB_REPO: repo } as any))).toThrow(
        /Invalid config: FEEDBACK_GITHUB_REPO must look like owner\/name/,
      );
    }
  });

  it("never includes secret values in the error message", () => {
    let message = "";
    try {
      loadConfig(env({ ...GOOD, FEEDBACK_GITHUB_PRIVATE_KEY: "   " } as any));
    } catch (err: any) {
      message = String(err.message);
    }
    expect(message).toContain("Invalid config:");
    expect(message).not.toContain("KEY-");
  });
});
