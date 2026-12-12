import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { loadConfig } from "../src/config.js";

// Throwaway RSA key generated at runtime (no key material literal).
const TEST_PEM = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

const BASE = {
  NODE_ENV: "production",
  SESSION_SECRET: "test-secret-12345678901234567890",
  // Hard-required feedback creds (Invalid config otherwise).
  FEEDBACK_GITHUB_APP_ID: "123456",
  FEEDBACK_GITHUB_PRIVATE_KEY: TEST_PEM,
  FEEDBACK_GITHUB_INSTALLATION_ID: "456",
  FEEDBACK_GITHUB_REPO: "nyancol/1001-restaurants",
};

describe("otel config gating", () => {
  it("disables telemetry when endpoint unset (preprod/dev behavior)", () => {
    const c = loadConfig({ ...BASE } as any);
    expect(c.otelEnabled).toBe(false);
    expect(c.otelEndpoint).toBe("");
    expect(c.otelServiceName).toBe("places");
  });

  it("enables telemetry with prod-like env", () => {
    const c = loadConfig({
      ...BASE,
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://lgtm:4318",
      OTEL_SERVICE_NAME: "places",
      DEPLOYMENT_ENVIRONMENT: "production",
      OTEL_SERVICE_VERSION: "abc123",
    } as any);
    expect(c.otelEnabled).toBe(true);
    expect(c.otelEndpoint).toBe("http://lgtm:4318");
    expect(c.otelEnvironment).toBe("production");
    expect(c.otelServiceVersion).toBe("abc123");
  });

  it("disables telemetry on invalid endpoint without throwing", () => {
    const c = loadConfig({ ...BASE, OTEL_EXPORTER_OTLP_ENDPOINT: "not-a-url" } as any);
    expect(c.otelEnabled).toBe(false);
    expect(c.otelEndpoint).toBe("");
  });

  it("trims trailing slashes from endpoint", () => {
    const c = loadConfig({ ...BASE, OTEL_EXPORTER_OTLP_ENDPOINT: "http://lgtm:4318///" } as any);
    expect(c.otelEndpoint).toBe("http://lgtm:4318");
    expect(c.otelEnabled).toBe(true);
  });

  it("defaults service version to package.json", () => {
    const c = loadConfig({ ...BASE } as any);
    expect(c.otelServiceVersion).toMatch(/^\d+\.\d+\.\d+/);
    const e = loadConfig({ ...BASE, OTEL_SERVICE_VERSION: "9.9.9" } as any);
    expect(e.otelServiceVersion).toBe("9.9.9");
    const u = loadConfig({ ...BASE, OTEL_SERVICE_VERSION: "unknown" } as any);
    expect(u.otelServiceVersion).toMatch(/^\d+\.\d+\.\d+/);
  });
});
