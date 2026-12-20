import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  approleLogin,
  bootstrapState,
  DEFAULT_BAO_ADDR,
  fetchKvSub,
  loadVaultEnv,
  REQUIRED_ENVS,
  revokeSelf,
  VaultError,
} from "../docker/prod-entrypoint.mjs";

const ENTRYPOINT = new URL("../docker/prod-entrypoint.mjs", import.meta.url).pathname;

// Vault-shaped fixtures (field names mirror preprod-secrets.sh).
const FIXTURES: Record<string, Record<string, unknown>> = {
  app: {
    app_origin: "https://places.patates.club",
    session_secret: "super-secret-session-32-chars-minimum-ok",
  },
  "pocketid/client_u2m": {
    issuer: "https://id.patates.club",
    client_id: "places-prod",
    client_secret: "pocketid-secret",
  },
  google: {
    api_key: "places-google-key",
  },
  "github-app": {
    app_id: "123456",
    private_key: "-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----\n",
    installation_id: "187225657",
    repo: "nyancol/1001-restaurants",
  },
  // OPTIONAL snapshot hook mapping (zerobyte webhook token).
  backup: {
    hook_secret: "hook-token-value",
  },
};

interface Seen {
  loginBody?: unknown;
  loginToken?: string | null;
  revokeToken?: string | null;
  revokeCalls: number;
}

function startStub(
  overrides: Record<string, Record<string, unknown> | null> = {},
  loginStatus = 200,
) {
  const seen: Seen = { revokeCalls: 0 };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (req.url === "/v1/auth/approle/login" && req.method === "POST") {
        seen.loginBody = JSON.parse(body || "{}");
        if (loginStatus !== 200) return send(loginStatus, { errors: ["forbidden"] });
        return send(200, { auth: { client_token: "test-token" } });
      }
      if (req.url === "/v1/auth/token/revoke-self" && req.method === "POST") {
        seen.revokeCalls += 1;
        seen.revokeToken = req.headers["x-vault-token"] ?? null;
        return send(200, {});
      }
      const prefix = "/v1/secret/data/places/prod/";
      if (req.url?.startsWith(prefix) && req.method === "GET") {
        seen.loginToken = req.headers["x-vault-token"] ?? null;
        const sub = req.url.slice(prefix.length);
        if (sub in overrides) {
          const data = overrides[sub];
          return data === null
            ? send(404, { errors: ["not found"] })
            : send(200, { data: { data } });
        }
        return send(200, { data: { data: FIXTURES[sub] ?? {} } });
      }
      return send(404, { errors: ["not found"] });
    });
  });
  return new Promise<{ url: string; seen: Seen; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        seen,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

let closer: (() => Promise<void>) | null = null;
afterEach(async () => {
  if (closer) {
    await closer();
    closer = null;
  }
});

const BOOTSTRAP = { BAO_ROLE_ID: "role-id", BAO_SECRET_ID: "secret-id" };

describe("prod entrypoint (OpenBao AppRole boot loader)", () => {
  it("maps every vault field to its env var and revokes the token", async () => {
    const { url, seen, close } = await startStub();
    closer = close;
    const overlay = await loadVaultEnv({ ...BOOTSTRAP, BAO_ADDR: url });
    expect(overlay).toMatchObject({
      APP_ORIGIN: "https://places.patates.club",
      SESSION_SECRET: "super-secret-session-32-chars-minimum-ok",
      OIDC_ISSUER: "https://id.patates.club",
      OIDC_CLIENT_ID: "places-prod",
      OIDC_CLIENT_SECRET: "pocketid-secret",
      GOOGLE_PLACES_KEY: "places-google-key",
      FEEDBACK_GITHUB_APP_ID: "123456",
      FEEDBACK_GITHUB_PRIVATE_KEY: expect.stringContaining("BEGIN PRIVATE KEY"),
      FEEDBACK_GITHUB_INSTALLATION_ID: "187225657",
      FEEDBACK_GITHUB_REPO: "nyancol/1001-restaurants",
      BACKUP_HOOK_TOKEN: "hook-token-value",
    });
    // Token used for reads, then revoked immediately (with-places-dev model).
    expect(seen.loginToken).toBe("test-token");
    expect(seen.revokeCalls).toBe(1);
    expect(seen.revokeToken).toBe("test-token");
    expect(seen.loginBody).toEqual({ role_id: "role-id", secret_id: "secret-id" });
  });

  it("treats whitespace-only required values as missing (fail closed)", async () => {
    const { url, close } = await startStub({ google: { api_key: "   " } });
    closer = close;
    // GOOGLE_PLACES_KEY is required, so a blank vault value must fail
    // closed — and the failure names the variable, not the value.
    const err = await loadVaultEnv({ ...BOOTSTRAP, BAO_ADDR: url }).catch((e) => e);
    expect(err).toBeInstanceOf(VaultError);
    expect(String(err)).toContain("GOOGLE_PLACES_KEY");
  });

  it("maps the optional backup hook token but never requires it", () => {
    // OPTIONAL = not in REQUIRED_ENVS: an absent vault entry must never
    // abort the boot, only leave the endpoint disabled.
    expect(REQUIRED_ENVS).not.toContain("BACKUP_HOOK_TOKEN");
  });

  it("absent backup secret leaves BACKUP_HOOK_TOKEN unset without failing the boot", async () => {
    // Vault without the backup entry (KV 404): optional read resolves null.
    const { url, close } = await startStub({ backup: null });
    closer = close;
    const overlay = await loadVaultEnv({ ...BOOTSTRAP, BAO_ADDR: url });
    expect(overlay).not.toHaveProperty("BACKUP_HOOK_TOKEN");
    expect(overlay.SESSION_SECRET).toBe("super-secret-session-32-chars-minimum-ok");
  });

  it("empty backup secret leaves BACKUP_HOOK_TOKEN unset (endpoint disabled)", async () => {
    const { url, close } = await startStub({ backup: { hook_secret: "" } });
    closer = close;
    const overlay = await loadVaultEnv({ ...BOOTSTRAP, BAO_ADDR: url });
    expect(overlay).not.toHaveProperty("BACKUP_HOOK_TOKEN");
  });

  it("optional sub: a 403 policy error still fails loudly (never silently disabled)", async () => {
    const forbiddenFetch = async () =>
      new Response(JSON.stringify({ errors: ["permission denied"] }), { status: 403 });
    await expect(
      fetchKvSub(
        "http://x",
        "tok",
        "secret",
        "places/prod",
        "backup",
        forbiddenFetch as typeof fetch,
        {
          optional: true,
        },
      ),
    ).rejects.toThrow(VaultError);
  });

  it("optional sub: an empty data envelope resolves null instead of throwing", async () => {
    const emptyFetch = async () =>
      new Response(JSON.stringify({ data: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    await expect(
      fetchKvSub("http://x", "tok", "secret", "places/prod", "backup", emptyFetch as typeof fetch, {
        optional: true,
      }),
    ).resolves.toBeNull();
  });

  it("fails closed when the github-app block is present but empty (required)", async () => {
    // Owner decision: the GitHub App is a hard requirement — empty fields
    // are a misconfiguration and must abort the boot, naming the variables
    // (never the values).
    const { url, close } = await startStub({
      "github-app": { app_id: "", private_key: "", installation_id: "", repo: "" },
    });
    closer = close;
    const err = await loadVaultEnv({ ...BOOTSTRAP, BAO_ADDR: url }).catch((e) => e);
    expect(err).toBeInstanceOf(VaultError);
    expect(String(err)).toContain("FEEDBACK_GITHUB_APP_ID");
    expect(String(err)).not.toContain("fake");
  });

  it("fails closed on an absent github-app sub-secret (404, required)", async () => {
    // The sub-secret was never imported: 404 on a required sub fails closed.
    const { url, seen, close } = await startStub({ "github-app": null });
    closer = close;
    const err = await loadVaultEnv({ ...BOOTSTRAP, BAO_ADDR: url }).catch((e) => e);
    expect(err).toBeInstanceOf(VaultError);
    expect(String(err)).toContain("secret/data/places/prod/github-app");
    expect(seen.revokeCalls).toBe(1);
  });

  it("fails closed on a missing required value without leaking secrets", async () => {
    const { url, close } = await startStub({ app: { ...FIXTURES.app, session_secret: "" } });
    closer = close;
    const err = await loadVaultEnv({ ...BOOTSTRAP, BAO_ADDR: url }).catch((e) => e);
    expect(err).toBeInstanceOf(VaultError);
    expect(String(err)).toContain("SESSION_SECRET");
    expect(String(err)).not.toContain("super-secret");
    expect(String(err)).not.toContain("places-google-key");
  });

  it("fails closed on a missing google sub-secret without leaking secrets", async () => {
    const { url, close } = await startStub({ google: null });
    closer = close;
    const err = await loadVaultEnv({ ...BOOTSTRAP, BAO_ADDR: url }).catch((e) => e);
    expect(err).toBeInstanceOf(VaultError);
    expect(String(err)).toContain("secret/data/places/prod/google");
    expect(String(err)).not.toContain("places-google-key");
  });

  it("fails closed on AppRole login failure", async () => {
    const { url, seen, close } = await startStub({}, 403);
    closer = close;
    await expect(loadVaultEnv({ ...BOOTSTRAP, BAO_ADDR: url })).rejects.toThrow(VaultError);
    expect(seen.revokeCalls).toBe(0);
  });

  it("fails closed on an unreachable OpenBao", async () => {
    await expect(loadVaultEnv({ ...BOOTSTRAP, BAO_ADDR: "http://127.0.0.1:1" })).rejects.toThrow(
      /Cannot reach OpenBao/,
    );
  });

  it("defaults BAO_ADDR to the container name on the shared network", () => {
    expect(DEFAULT_BAO_ADDR).toBe("http://openbao:8200");
  });

  it("approleLogin rejects a token-less response", async () => {
    const { url, close } = await startStub();
    closer = close;
    // Point at a path that returns {} for login by using a stub-less fetch.
    const fakeFetch = async () =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    await expect(approleLogin(url, "r", "s", fakeFetch as typeof fetch)).rejects.toThrow(
      /no client token/,
    );
  });

  it("fetchKvSub rejects an empty data envelope", async () => {
    const fakeFetch = async () =>
      new Response(JSON.stringify({ data: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    await expect(
      fetchKvSub("http://x", "tok", "secret", "places/prod", "app", fakeFetch as typeof fetch),
    ).rejects.toThrow(/no data/);
  });

  it("revokeSelf failure only warns (values are already in RAM)", async () => {
    const failingFetch = async () => new Response("nope", { status: 500 });
    await expect(
      revokeSelf("http://x", "tok", failingFetch as typeof fetch),
    ).resolves.toBeUndefined();
  });

  it("bootstrapState: absent pair disables, half pair throws", () => {
    expect(bootstrapState({})).toEqual({ enabled: false });
    expect(bootstrapState({ BAO_ROLE_ID: "", BAO_SECRET_ID: "" })).toEqual({ enabled: false });
    expect(bootstrapState({ BAO_ROLE_ID: "  ", BAO_SECRET_ID: "" })).toEqual({ enabled: false });
    expect(bootstrapState(BOOTSTRAP).enabled).toBe(true);
    expect(() => bootstrapState({ BAO_ROLE_ID: "r" })).toThrow(VaultError);
    expect(() => bootstrapState({ BAO_SECRET_ID: "s" })).toThrow(VaultError);
  });

  // Async spawn (never spawnSync): the stub OpenBao server lives in this
  // process, and a sync spawn would block the event loop so the stub could
  // never answer the child — a guaranteed deadlock.
  function runEntrypoint(args: string[], env: Record<string, string | undefined>) {
    return new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn("node", [ENTRYPOINT, ...args], { env: env as never });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => (stdout += d));
        child.stderr.on("data", (d) => (stderr += d));
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error(`entrypoint timed out. stdout=${stdout} stderr=${stderr}`));
        }, 15000);
        child.on("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          resolve({ code, stdout, stderr });
        });
      },
    );
  }

  it("e2e: vault mode injects secrets and scrubs the SecretID", async () => {
    const { url, close } = await startStub();
    closer = close;
    const probe =
      "console.log(JSON.stringify({o:process.env.APP_ORIGIN,s:process.env.SESSION_SECRET,g:process.env.GOOGLE_PLACES_KEY,b:process.env.BAO_SECRET_ID,r:process.env.BAO_ROLE_ID}))";
    const { code, stdout, stderr } = await runEntrypoint(["node", "-e", probe], {
      ...process.env,
      BAO_ADDR: url,
      BAO_ROLE_ID: "role-id",
      BAO_SECRET_ID: "secret-id",
    });
    expect(stderr).not.toContain("VaultError");
    expect(code).toBe(0);
    const out = JSON.parse(stdout.trim().split("\n").at(-1) as string);
    expect(out).toMatchObject({
      o: "https://places.patates.club",
      s: "super-secret-session-32-chars-minimum-ok",
      g: "places-google-key",
    });
    expect(out.b).toBeUndefined();
    expect(out.r).toBe("role-id");
  });

  it("e2e: without bootstrap credentials it passes through untouched", async () => {
    const probe = "console.log('passthrough:'+process.env.APP_ORIGIN)";
    const { code, stdout } = await runEntrypoint(["node", "-e", probe], {
      ...process.env,
      APP_ORIGIN: "kept",
      BAO_ROLE_ID: "",
      BAO_SECRET_ID: "",
    });
    expect(code).toBe(0);
    expect(stdout).toContain("passthrough:kept");
  });

  it("e2e: vault mode is authoritative — an ambient optional target the vault did not provide is scrubbed", async () => {
    // Vault without the backup entry (404): BACKUP_HOOK_TOKEN must end up
    // UNSET even if the orchestrator env carried a stale value, so the
    // fail-closed contract holds ("absent vault entry => endpoint disabled").
    const { url, close } = await startStub({ backup: null });
    closer = close;
    const probe = "console.log(JSON.stringify({t:process.env.BACKUP_HOOK_TOKEN}))";
    const { code, stdout } = await runEntrypoint(["node", "-e", probe], {
      ...process.env,
      BAO_ADDR: url,
      BAO_ROLE_ID: "role-id",
      BAO_SECRET_ID: "secret-id",
      BACKUP_HOOK_TOKEN: "stale-ambient-value",
    });
    expect(code).toBe(0);
    const out = JSON.parse(stdout.trim().split("\n").at(-1) as string);
    expect(out.t).toBeUndefined();
  });

  it("e2e: vault mode passes through a provided optional target", async () => {
    const { url, close } = await startStub();
    closer = close;
    const probe = "console.log(JSON.stringify({t:process.env.BACKUP_HOOK_TOKEN}))";
    const { code, stdout } = await runEntrypoint(["node", "-e", probe], {
      ...process.env,
      BAO_ADDR: url,
      BAO_ROLE_ID: "role-id",
      BAO_SECRET_ID: "secret-id",
    });
    expect(code).toBe(0);
    const out = JSON.parse(stdout.trim().split("\n").at(-1) as string);
    expect(out.t).toBe("hook-token-value");
  });
});
