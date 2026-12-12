import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { decodeJwt, decodeProtectedHeader } from "jose";
import {
  buildBugBody,
  buildFeatureBody,
  buildReporter,
  createGithubIssue,
  getInstallationToken,
  mintAppJwt,
} from "../src/feedback/github-app.js";

function testKeyPairPkcs1(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  // export as PKCS#1 ("BEGIN RSA PRIVATE KEY") — what GitHub generates.
  return privateKey.export({ type: "pkcs1", format: "pem" }).toString();
}

function testKeyPairPkcs8(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

const CREDS = {
  appId: "123456",
  privateKeyPem: "",
  installationId: "456",
  repo: "nyancol/1001-restaurants",
};

function okResponse(payload: unknown, status = 201): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("mintAppJwt", () => {
  it("signs RS256 with the expected issuer and claims", async () => {
    const jwt = await mintAppJwt("123456", testKeyPairPkcs1(), 1_800_000_000);
    expect(decodeProtectedHeader(jwt).alg).toBe("RS256");
    const claims = decodeJwt(jwt);
    expect(claims.iss).toBe("123456");
    expect(claims.iat).toBe(1_800_000_000 - 60);
    expect(claims.exp).toBe(1_800_000_000 + 9 * 60);
  });

  it("accepts PKCS#1 keys (GitHub generates them) and PKCS#8 pass-through", async () => {
    const pkcs1 = await mintAppJwt("123456", testKeyPairPkcs1());
    const pkcs8 = await mintAppJwt("123456", testKeyPairPkcs8());
    expect(typeof pkcs1).toBe("string");
    expect(typeof pkcs8).toBe("string");
    expect(pkcs1.split(".")).toHaveLength(3);
    expect(pkcs8.split(".")).toHaveLength(3);
  });

  it("rejects a non-key PEM", async () => {
    await expect(mintAppJwt("123456", "not-a-key")).rejects.toThrow();
  });
});

describe("getInstallationToken", () => {
  it("POSTs to the installation access_tokens endpoint with the App JWT", async () => {
    const creds = { ...CREDS, privateKeyPem: testKeyPairPkcs1() };
    const seen: { url: string; init?: RequestInit }[] = [];
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), init });
      return okResponse({ token: "tok-abc" });
    }) as unknown as typeof fetch;
    const token = await getInstallationToken(creds, mockFetch, 2000);
    expect(token).toBe("tok-abc");
    expect(seen[0].url).toBe("https://api.github.com/app/installations/456/access_tokens");
    expect(seen[0].init?.method).toBe("POST");
    const headers = new Headers(seen[0].init?.headers);
    const auth = headers.get("Authorization") ?? "";
    expect(auth.startsWith("Bearer ")).toBe(true);
    expect(auth.length).toBeGreaterThan("Bearer ".length + 100); // a real JWT
    expect(headers.get("Accept")).toBe("application/vnd.github+json");
  });

  it("throws on non-2xx and on a token-less payload", async () => {
    const creds = { ...CREDS, privateKeyPem: testKeyPairPkcs1() };
    const fail = (async () => okResponse({ message: "nope" }, 404)) as unknown as typeof fetch;
    await expect(getInstallationToken(creds, fail, 2000)).rejects.toThrow(/404/);
    const empty = (async () => okResponse({})) as unknown as typeof fetch;
    await expect(getInstallationToken(creds, empty, 2000)).rejects.toThrow(/missing/);
  });

  it("aborts after the timeout", async () => {
    const creds = { ...CREDS, privateKeyPem: testKeyPairPkcs1() };
    const hang = ((_url: unknown, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("aborted: " + (init?.signal?.reason ?? ""))),
        );
      });
    }) as unknown as typeof fetch;
    await expect(getInstallationToken(creds, hang, 20)).rejects.toThrow(/aborted/i);
  });
});

describe("createGithubIssue", () => {
  it("mints the installation token then posts the issue with auth + payload", async () => {
    const creds = { ...CREDS, privateKeyPem: testKeyPairPkcs1() };
    const calls: { url: string; init?: RequestInit }[] = [];
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith("/access_tokens")) return okResponse({ token: "tok-xyz" });
      return okResponse({
        number: 42,
        html_url: "https://github.com/nyancol/1001-restaurants/issues/42",
      });
    }) as unknown as typeof fetch;
    const issue = await createGithubIssue(
      creds,
      { title: "[bug] t", body: "b", labels: ["bug", "needs-discussion"] },
      mockFetch,
      2000,
    );
    expect(issue).toEqual({
      number: 42,
      url: "https://github.com/nyancol/1001-restaurants/issues/42",
    });
    expect(calls).toHaveLength(2);
    expect(calls[1].url).toBe("https://api.github.com/repos/nyancol/1001-restaurants/issues");
    const headers = new Headers(calls[1].init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer tok-xyz");
    const body = JSON.parse(String(calls[1].init?.body));
    expect(body).toEqual({
      title: "[bug] t",
      body: "b",
      labels: ["bug", "needs-discussion"],
    });
  });

  it("throws on non-2xx responses", async () => {
    const creds = { ...CREDS, privateKeyPem: testKeyPairPkcs1() };
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/access_tokens")) return okResponse({ token: "tok-xyz" });
      return okResponse({ message: "validation failed" }, 422);
    }) as unknown as typeof fetch;
    await expect(
      createGithubIssue(creds, { title: "t", body: "b", labels: [] }, mockFetch, 2000),
    ).rejects.toThrow(/422/);
  });

  it("throws when the response payload lacks number or html_url", async () => {
    const creds = { ...CREDS, privateKeyPem: testKeyPairPkcs1() };
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/access_tokens")) return okResponse({ token: "tok-xyz" });
      return okResponse({ number: 42 });
    }) as unknown as typeof fetch;
    await expect(
      createGithubIssue(creds, { title: "t", body: "b", labels: [] }, mockFetch, 2000),
    ).rejects.toThrow(/bad payload/);
  });

  it("aborts after the timeout", async () => {
    const creds = { ...CREDS, privateKeyPem: testKeyPairPkcs1() };
    const hang = ((_url: unknown, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    }) as unknown as typeof fetch;
    await expect(
      createGithubIssue(creds, { title: "t", body: "b", labels: [] }, hang, 20),
    ).rejects.toThrow(/aborted/i);
  });

  it("never includes the installation token in thrown error messages", async () => {
    const creds = { ...CREDS, privateKeyPem: testKeyPairPkcs1() };
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/access_tokens")) return okResponse({ token: "tok-super-secret" });
      return okResponse({ message: "boom" }, 500);
    }) as unknown as typeof fetch;
    let caught: Error | undefined;
    try {
      await createGithubIssue(creds, { title: "t", body: "b", labels: [] }, mockFetch, 2000);
    } catch (err) {
      caught = err as Error;
    }
    expect(caught).toBeDefined();
    expect(String(caught)).not.toContain("tok-super-secret");
  });
});

describe("body builders", () => {
  it("builds the bug body with typed sections and a reporter block", () => {
    const body = buildBugBody({
      observed: "it broke",
      expected: "it works",
      repro: "click the thing",
      reporter: buildReporter({ displayName: "Alice", userId: "u-1", version: "0.3.0" }),
    });
    expect(body).toContain("## Observed behavior\n\nit broke");
    expect(body).toContain("## Expected behavior\n\nit works");
    expect(body).toContain("## Reproduction steps\n\nclick the thing");
    expect(body).toContain("### Reporter");
    expect(body).toContain("- user: Alice");
    expect(body).toContain("- app version: 0.3.0");
    expect(body).toMatch(/- at: \d{4}-\d{2}-\d{2}T/);
  });

  it("falls back to the user id when no display name is set", () => {
    const reporter = buildReporter({ displayName: null, userId: "u-42", version: "0.3.0" });
    expect(reporter).toContain("- user: u-42");
  });

  it("builds the idea body with Problem / Done looks like", () => {
    const body = buildFeatureBody({
      problem: "p",
      done: "d",
      reporter: buildReporter({ displayName: "Bob", userId: "u-2", version: "0.3.0" }),
    });
    expect(body).toContain("## Problem\n\np");
    expect(body).toContain("## Done looks like\n\nd");
    expect(body).toContain("- user: Bob");
  });
});
