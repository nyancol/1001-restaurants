import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";
import { signSession } from "../src/auth/session.js";

const SECRET = "test-secret-12345678901234567890";

// Fake GitHub transport: records every call, replays canned responses.
// No network, no real credentials — secret values here are obviously fake.
let githubCalls: { url: string; init?: RequestInit }[] = [];
let githubResponses: { urlSuffix: string; status: number; payload: unknown }[] = [];

const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url);
  githubCalls.push({ url: u, init });
  const hit = githubResponses.find((r) => u.endsWith(r.urlSuffix));
  if (!hit) throw new Error("unexpected github call: " + u);
  return new Response(JSON.stringify(hit.payload), { status: hit.status });
}) as unknown as typeof fetch;

function testKeyPem(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return privateKey.export({ type: "pkcs1", format: "pem" }).toString();
}

const FAKE_PEM = testKeyPem();

function makeConfig(feedbackEnabled = true): AppConfig {
  return {
    port: 0,
    host: "127.0.0.1",
    nodeEnv: "test",
    databasePath: ":memory:",
    sessionSecret: SECRET,
    cookieSecure: false,
    devLoginEnabled: false,
    oidcIssuer: "",
    oidcClientId: "",
    oidcClientSecret: "",
    oidcRedirectUri: "http://localhost:3000/api/auth/callback",
    oidcEnabled: false,
    googlePlacesKey: "test-key",
    feedbackGithubAppId: feedbackEnabled ? "123456" : "",
    feedbackGithubPrivateKey: feedbackEnabled ? FAKE_PEM : "",
    feedbackGithubInstallationId: feedbackEnabled ? "456" : "",
    feedbackGithubRepo: feedbackEnabled ? "nyancol/1001-restaurants" : "",
    feedbackEnabled,
    placesApiResource: "",
    trustProxy: false,
    otelEndpoint: "",
    otelServiceName: "places",
    otelEnvironment: "test",
    otelServiceVersion: "0.0.0-test",
    otelEnabled: false,
  } as any;
}

function issuePayload(): { urlSuffix: string; status: number; payload: unknown }[] {
  return [
    { urlSuffix: "/access_tokens", status: 201, payload: { token: "tok-test-123" } },
    {
      urlSuffix: "/issues",
      status: 201,
      payload: {
        number: 42,
        html_url: "https://github.com/nyancol/1001-restaurants/issues/42",
      },
    },
  ];
}

describe("POST /api/v1/feedback", () => {
  let app: any;

  beforeEach(() => {
    githubCalls = [];
    githubResponses = issuePayload();
  });

  afterEach(async () => {
    await app?.close();
  });

  async function boot(feedbackEnabled = true) {
    ({ app } = await buildApp({
      config: makeConfig(feedbackEnabled),
      feedbackFetch: fakeFetch,
      skipOidcDiscovery: true,
    }));
    const userId = "feedbacker-id";
    app.sqlite
      .prepare(
        `INSERT INTO users (id, sub, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(userId, "sub-" + userId, "Fiona Fielder", 0, 0);
    const cookie = `oyster_session=${await signSession(SECRET, userId)}`;
    return cookie;
  }

  it("rejects anonymous requests with 401 and creates no issue", async () => {
    await boot();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/feedback",
      payload: { type: "bug", title: "t", observed: "o", expected: "e", repro: "r" },
    });
    expect(res.statusCode).toBe(401);
    expect(githubCalls).toHaveLength(0);
  });

  it("responds 503 feedback_not_configured when feedback is disabled (defensive branch)", async () => {
    await boot(false);
    const cookie = `oyster_session=${await signSession(SECRET, "x")}`;
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/feedback",
      headers: { cookie },
      payload: { type: "bug", title: "t", observed: "o", expected: "e", repro: "r" },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "feedback_not_configured" });
    expect(githubCalls).toHaveLength(0);
  });

  it("422 on unknown type, missing fields, over-length title, and over-length fields", async () => {
    // The route limiter counts every request (submissions), so a single
    // boot is capped at 5 in-flight requests before the 429 branch — split
    // the validation matrix across two boots.
    let cookie = await boot();
    const post = (payload: unknown) =>
      app.inject({ method: "POST", url: "/api/v1/feedback", headers: { cookie }, payload });
    expect((await post({ type: "praise" })).statusCode).toBe(422);
    expect((await post({ type: "bug", title: "t" })).statusCode).toBe(422);
    expect((await post({ type: "idea", title: "t", problem: "p" })).statusCode).toBe(422);
    expect(
      (await post({ type: "bug", title: "t", observed: "o", expected: "e", repro: "" })).statusCode,
    ).toBe(422);
    expect(
      (
        await post({
          type: "bug",
          title: "x".repeat(141),
          observed: "o",
          expected: "e",
          repro: "r",
        })
      ).statusCode,
    ).toBe(422);
    // Nothing was created.
    expect(githubCalls).toHaveLength(0);
    await app.close();

    cookie = await boot();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/feedback",
      headers: { cookie },
      payload: { type: "idea", title: "t", problem: "x".repeat(1001), done: "d" },
    });
    expect(res.statusCode).toBe(422);
    expect(githubCalls).toHaveLength(0);
  });

  it("creates a bug issue with [bug] prefix, labels, typed body and reporter", async () => {
    const cookie = await boot();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/feedback",
      headers: { cookie },
      payload: {
        type: "bug",
        title: "Map tiles missing",
        observed: "The map is blank",
        expected: "Tiles render",
        repro: "Open /",
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({
      number: 42,
      url: "https://github.com/nyancol/1001-restaurants/issues/42",
    });
    // Token endpoint hit with the App JWT; issue endpoint carries the token.
    expect(githubCalls[0].url).toBe("https://api.github.com/app/installations/456/access_tokens");
    expect(githubCalls[1].url).toBe("https://api.github.com/repos/nyancol/1001-restaurants/issues");
    const issueInit = githubCalls[1].init as RequestInit;
    expect(new Headers(issueInit.headers).get("Authorization")).toBe("Bearer tok-test-123");
    const body = JSON.parse(String(issueInit.body));
    expect(body.title).toBe("[bug] Map tiles missing");
    expect(body.labels).toEqual(["bug", "needs-discussion"]);
    expect(body.body).toContain("## Observed behavior\n\nThe map is blank");
    expect(body.body).toContain("## Expected behavior\n\nTiles render");
    expect(body.body).toContain("## Reproduction steps\n\nOpen /");
    expect(body.body).toContain("### Reporter");
    expect(body.body).toContain("- user: Fiona Fielder");
    expect(body.body).toMatch(/- app version: \d/);
    expect(body.body).toMatch(/- at: \d{4}-\d{2}-\d{2}T/);
  });

  it("creates an idea issue with [idea] prefix and enhancement labels", async () => {
    const cookie = await boot();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/feedback",
      headers: { cookie },
      payload: {
        type: "idea",
        title: "Night theme for lists",
        problem: "Lists glare at night",
        done: "Lists follow the theme",
      },
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(String(githubCalls[1].init?.body));
    expect(body.title).toBe("[idea] Night theme for lists");
    expect(body.labels).toEqual(["enhancement", "needs-discussion"]);
    expect(body.body).toContain("## Problem\n\nLists glare at night");
    expect(body.body).toContain("## Done looks like\n\nLists follow the theme");
  });

  it("falls back to the user id when the reporter has no display name", async () => {
    const cookie = await boot();
    app.sqlite.prepare(`UPDATE users SET display_name = NULL WHERE id = ?`).run("feedbacker-id");
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/feedback",
      headers: { cookie },
      payload: { type: "bug", title: "t", observed: "o", expected: "e", repro: "r" },
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(String(githubCalls[1].init?.body));
    expect(body.body).toContain("- user: feedbacker-id");
  });

  it("rate limits to 5 per user per minute (6th call is 429, no issue for it)", async () => {
    const cookie = await boot();
    for (let i = 0; i < 5; i++) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/feedback",
        headers: { cookie },
        payload: { type: "bug", title: "t" + i, observed: "o", expected: "e", repro: "r" },
      });
      expect(res.statusCode).toBe(201);
    }
    expect(githubCalls.filter((c) => c.url.endsWith("/issues"))).toHaveLength(5);
    const sixth = await app.inject({
      method: "POST",
      url: "/api/v1/feedback",
      headers: { cookie },
      payload: { type: "bug", title: "t6", observed: "o", expected: "e", repro: "r" },
    });
    expect(sixth.statusCode).toBe(429);
    expect(githubCalls.filter((c) => c.url.endsWith("/issues"))).toHaveLength(5);
  });

  it("maps a GitHub failure to 500 internal_error without leaking the token or key", async () => {
    const cookie = await boot();
    githubResponses = [{ urlSuffix: "/access_tokens", status: 404, payload: { message: "nope" } }];
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/feedback",
      headers: { cookie },
      payload: { type: "bug", title: "t", observed: "o", expected: "e", repro: "r" },
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "internal_error" });
    const text = JSON.stringify(res.json());
    expect(text).not.toContain("tok-test");
    expect(text).not.toContain("PRIVATE KEY");
  });
});
