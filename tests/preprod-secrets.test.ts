import { describe, expect, it } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = new URL("../.agents/skills/ops-preview/scripts/preprod-secrets.sh", import.meta.url)
  .pathname;

// Throwaway RSA key generated at runtime (multi-line PEM, like the real
// vault value; no key material literal in the source).
const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

// The stub OpenBao must be a separate process: spawnSync blocks this test's
// event loop, so an in-process http server could never answer the script's
// curl (deadlock). The child prints its port on one line when listening.
const SERVER_CODE = `
import { createServer } from "node:http";
const PEM = process.env.STUB_PEM;
const FIXTURES = {
  app: {
    app_origin: "https://places.patates.club",
    session_secret: "super-secret-session-32-chars-minimum-ok",
  },
  "pocketid/client_u2m": {
    issuer: "https://id.patates.club",
    client_id: "places-preprod",
    client_secret: "pocketid-secret",
  },
  google: { api_key: "places-google-key" },
  "github-app": {
    app_id: "123456",
    private_key: PEM,
    installation_id: "456",
    repo: "nyancol/1001-restaurants",
  },
};
// Optional hook entry only when the scenario asks for it: without it the
// stub 404s the backup sub-secret (absent-entry path).
if (process.env.STUB_BACKUP) FIXTURES.backup = { hook_secret: process.env.STUB_BACKUP };
const server = createServer((req, res) => {
  const prefix = "/v1/secret/data/places/preprod/";
  if (req.url?.startsWith(prefix)) {
    const sub = req.url.slice(prefix.length);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: { data: FIXTURES[sub] } }));
    return;
  }
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ errors: ["not found"] }));
});
server.listen(0, "127.0.0.1", () => {
  console.log("LISTENING:" + server.address().port);
});
`;

describe("preprod-secrets.sh fetcher (multi-line vault values)", () => {
  it("delivers the multi-line PEM private key intact through .env.preprod", async () => {
    const stub = spawn(process.execPath, ["-e", SERVER_CODE], {
      env: { ...process.env, STUB_PEM: PEM },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const addr = await new Promise<string>((resolve, reject) => {
      let buf = "";
      stub.stdout!.on("data", (chunk: Buffer) => {
        buf += chunk.toString();
        const line = buf.split("\n").find((l) => l.startsWith("LISTENING:"));
        if (line) resolve(line.slice("LISTENING:".length));
      });
      stub.once("exit", (code) => reject(new Error("stub exited: " + code)));
    });

    const dir = mkdtempSync(join(tmpdir(), "preprod-secrets-"));
    const out = join(dir, ".env.preprod");
    try {
      const run = spawnSync("bash", [SCRIPT, out], {
        env: { ...process.env, BAO_TOKEN: "stub-token", BAO_ADDR: `http://127.0.0.1:${addr}` },
        encoding: "utf8",
      });
      expect(run.status, run.stderr).toBe(0);
      const assembled = readFileSync(out, "utf8");

      // The whole PEM, newlines included — the regression here: the old
      // fetcher truncated the value to its first line (31 chars). The
      // trailing newline is stripped by command substitution, which is
      // harmless for OpenSSL.
      const keyMatch = assembled.match(/^FEEDBACK_GITHUB_PRIVATE_KEY="([\s\S]*?)"$/m);
      expect(keyMatch).not.toBeNull();
      expect(keyMatch![1]).toBe(PEM.replace(/\n+$/, ""));
      expect(keyMatch![1]).toContain("-----END PRIVATE KEY-----");
      expect(keyMatch![1].split("\n").length).toBeGreaterThan(2);

      // Single-line values still arrive verbatim.
      expect(assembled).toContain("FEEDBACK_GITHUB_APP_ID=123456");
      expect(assembled).toContain("FEEDBACK_GITHUB_REPO=nyancol/1001-restaurants");
      expect(assembled).toContain("GOOGLE_PLACES_KEY=places-google-key");
      expect(assembled).toContain("APP_ORIGIN=https://places.patates.club");
      expect(assembled).toContain("PORT=5173");

      // OPTIONAL hook: absent vault entry (the stub 404s the backup sub) →
      // present but EMPTY value → the endpoint stays disabled (fail closed),
      // and the absence stays silent (no python traceback noise).
      expect(assembled).toContain("BACKUP_HOOK_TOKEN=");
      expect(assembled).toMatch(/^BACKUP_HOOK_TOKEN=$/m);
      expect(run.stderr).not.toContain("Traceback");

      // Secret hygiene: nothing secret on stdout/stderr — names only.
      expect(run.stdout).not.toContain("super-secret-session");
      expect(run.stdout).not.toContain("pocketid-secret");
      expect(run.stderr).not.toContain("BEGIN PRIVATE KEY");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      stub.kill("SIGKILL");
    }
  }, 30000);

  it("delivers an optional hook token when the vault entry exists", async () => {
    const stub = spawn(process.execPath, ["-e", SERVER_CODE], {
      env: { ...process.env, STUB_PEM: PEM, STUB_BACKUP: "preprod-hook-token-value" },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const addr = await new Promise<string>((resolve, reject) => {
      let buf = "";
      stub.stdout!.on("data", (chunk: Buffer) => {
        buf += chunk.toString();
        const line = buf.split("\n").find((l) => l.startsWith("LISTENING:"));
        if (line) resolve(line.slice("LISTENING:".length));
      });
      stub.once("exit", (code) => reject(new Error("stub exited: " + code)));
    });

    const dir = mkdtempSync(join(tmpdir(), "preprod-secrets-hook-"));
    const out = join(dir, ".env.preprod");
    try {
      const run = spawnSync("bash", [SCRIPT, out], {
        env: { ...process.env, BAO_TOKEN: "stub-token", BAO_ADDR: `http://127.0.0.1:${addr}` },
        encoding: "utf8",
      });
      expect(run.status, run.stderr).toBe(0);
      const assembled = readFileSync(out, "utf8");
      expect(assembled).toContain("BACKUP_HOOK_TOKEN=preprod-hook-token-value");
      // The value never leaks to the process output.
      expect(run.stdout).not.toContain("preprod-hook-token-value");
      expect(run.stderr).not.toContain("preprod-hook-token-value");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      stub.kill("SIGKILL");
    }
  }, 30000);
});
