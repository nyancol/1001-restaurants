import Database from "better-sqlite3";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import {
  assertSnapshotIntegrity,
  createBackupSnapshot,
  SNAPSHOT_FILENAME,
  SNAPSHOT_TIMEOUT_MS,
  SNAPSHOT_TEMP_PREFIX,
  SnapshotError,
} from "../src/backup/snapshot.js";
import { bearerToken, SNAPSHOT_ROUTE, snapshotDir, tokensMatch } from "../src/backup/routes.js";

const TOKEN = "hook-token-3f9a2c";
const BEARER = `Bearer ${TOKEN}`;

// FEEDBACK_GITHUB_* is a hard requirement in loadConfig (throws without it),
// so every test env carries the quartet.
const FEEDBACK_ENV = {
  FEEDBACK_GITHUB_APP_ID: "123456",
  FEEDBACK_GITHUB_PRIVATE_KEY: "test-only-key",
  FEEDBACK_GITHUB_INSTALLATION_ID: "456",
  FEEDBACK_GITHUB_REPO: "nyancol/1001-restaurants",
};

function testConfig(extra: Record<string, string>, databasePath: string) {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3232",
    APP_ORIGIN: "http://localhost:3232",
    DATABASE_PATH: databasePath,
    SESSION_SECRET: "test-only-secret-32-chars-minimum!!",
    // Default to disabled; tests that need the endpoint pass the token.
    BACKUP_HOOK_TOKEN: "",
    ...FEEDBACK_ENV,
    ...extra,
  } as NodeJS.ProcessEnv);
}

function seedUser(app: FastifyInstance, sub: string): void {
  app.sqlite
    .prepare(
      "INSERT INTO users (id, sub, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(`u-${sub}`, sub, sub, Date.now(), Date.now());
}

/** Read the final snapshot the way a restore would: readonly + integrity.
 * The readonly open of a WAL-flagged file makes SQLite create empty
 * -wal/-shm sidecars — remove them afterwards so directory assertions stay
 * meaningful. */
function readSnapshot(file: string): { integrity: string; subs: string[] } {
  const db = new Database(file, { readonly: true });
  try {
    const integrity = (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string })
      .integrity_check;
    const subs = (
      db.prepare("SELECT sub FROM users ORDER BY sub").all() as Array<{ sub: string }>
    ).map((r) => r.sub);
    return { integrity, subs };
  } finally {
    db.close();
    for (const sidecar of [`${file}-wal`, `${file}-shm`]) {
      fs.rmSync(sidecar, { force: true });
    }
  }
}

function postSnapshot(app: FastifyInstance, authorization?: string) {
  return app.inject({
    method: "POST",
    url: SNAPSHOT_ROUTE,
    headers: authorization === undefined ? {} : { authorization },
  });
}

function tempFilesIn(dir: string): string[] {
  return fs.readdirSync(dir).filter((f) => f.startsWith(SNAPSHOT_TEMP_PREFIX));
}

describe("backup snapshot config + helpers", () => {
  it("loadConfig maps BACKUP_HOOK_TOKEN (trimmed, optional, empty = disabled)", () => {
    const base = {
      NODE_ENV: "test",
      PORT: "3232",
      DATABASE_PATH: ":memory:",
      SESSION_SECRET: "test-only-secret-32-chars-minimum!!",
      ...FEEDBACK_ENV,
    } as NodeJS.ProcessEnv;
    expect(loadConfig(base).backupHookToken).toBe("");
    const set = loadConfig({
      ...base,
      BACKUP_HOOK_TOKEN: "  secret-token  ",
    } as NodeJS.ProcessEnv);
    expect(set.backupHookToken).toBe("secret-token");
  });

  it("fails the boot in production when a non-empty token is too weak (mirrors SESSION_SECRET)", () => {
    const base = {
      NODE_ENV: "production",
      PORT: "3232",
      DATABASE_PATH: ":memory:",
      SESSION_SECRET: "production-session-secret-32-chars!!",
      ...FEEDBACK_ENV,
    };
    // Short non-empty token = brute-forceable credential on a session-gate-
    // bypassing route: fail the boot rather than arm the endpoint silently.
    expect(() => loadConfig({ ...base, BACKUP_HOOK_TOKEN: "short" } as NodeJS.ProcessEnv)).toThrow(
      /BACKUP_HOOK_TOKEN/,
    );
    // Absent/empty stays free (endpoint disabled, boot unaffected).
    expect(
      loadConfig({ ...base, BACKUP_HOOK_TOKEN: "" } as NodeJS.ProcessEnv).backupHookToken,
    ).toBe("");
    // A full-strength token boots.
    expect(
      loadConfig({
        ...base,
        BACKUP_HOOK_TOKEN: "hook-token-with-32-characters-minimum-ok!!",
      } as NodeJS.ProcessEnv).backupHookToken,
    ).toBe("hook-token-with-32-characters-minimum-ok!!");
  });

  it("snapshotDir targets the database directory; :memory: falls back to tmpdir", () => {
    const base = {
      NODE_ENV: "test",
      PORT: "3232",
      SESSION_SECRET: "test-only-secret-32-chars-minimum!!",
      ...FEEDBACK_ENV,
    } as NodeJS.ProcessEnv;
    expect(
      snapshotDir(loadConfig({ ...base, DATABASE_PATH: "/data/app.db" } as NodeJS.ProcessEnv)),
    ).toBe("/data");
    expect(
      snapshotDir(loadConfig({ ...base, DATABASE_PATH: ":memory:" } as NodeJS.ProcessEnv)),
    ).toBe(os.tmpdir());
  });

  it("tokensMatch compares in constant time (any lengths, no throw)", () => {
    expect(tokensMatch(TOKEN, TOKEN)).toBe(true);
    expect(tokensMatch(TOKEN, "hook-token-3f9a2d")).toBe(false);
    expect(tokensMatch("short", "a-much-longer-expected-token-value")).toBe(false);
    expect(tokensMatch("", "")).toBe(true);
  });

  it("bearerToken parses the Authorization header strictly", () => {
    const req = (authorization?: string) => ({ headers: { authorization } }) as never;
    expect(bearerToken(req(`Bearer ${TOKEN}`))).toBe(TOKEN);
    expect(bearerToken(req(`bearer ${TOKEN}`))).toBe(TOKEN); // scheme is case-insensitive
    expect(bearerToken(req("Bearer"))).toBeNull();
    expect(bearerToken(req("Bearer  "))).toBeNull();
    expect(bearerToken(req("Basic dXNlcjpwYXNz"))).toBeNull();
    expect(bearerToken(req(undefined))).toBeNull();
  });
});

describe("assertSnapshotIntegrity", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), "places-snap-unit-"));
  });
  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it("accepts a healthy sqlite file", async () => {
    const file = path.join(dir, "good.db");
    const db = new Database(file);
    db.exec("CREATE TABLE t (a)");
    db.close();
    await expect(assertSnapshotIntegrity(file)).resolves.toBeUndefined();
  });

  it("rejects a file that is not a sqlite database", async () => {
    const file = path.join(dir, "garbage.db");
    fs.writeFileSync(file, "this is definitely not a sqlite database");
    await expect(assertSnapshotIntegrity(file)).rejects.toBeInstanceOf(SnapshotError);
  });

  it("rejects rows integrity_check reports as not ok (wrapper contract)", async () => {
    const file = path.join(dir, "healthy.db");
    const db = new Database(file);
    db.exec("CREATE TABLE t (a)");
    db.close();
    // Feed failing/empty rows directly instead of handing SQLite a corrupt
    // file: its recovery behavior on corrupt input is environment-dependent
    // (a readonly scan of a deliberately corrupted file stalled the CI
    // runner through the 5s busy timeout — twice). Healthy files, which is
    // all this feature ever checks, are unaffected; the endpoint-level
    // corrupt-copy path is covered by the garbage file and the 500 tests.
    const original = (Database as unknown as { prototype: { prepare: (sql: string) => unknown } })
      .prototype.prepare;
    const stubPrepare = (rows: Array<{ integrity_check: string }>) => {
      (
        Database as unknown as { prototype: { prepare: (sql: string) => unknown } }
      ).prototype.prepare = function (this: unknown, sql: string) {
        if (sql === "PRAGMA integrity_check") {
          return { all: () => rows };
        }
        return (original as (this: unknown, sql: string) => unknown).call(this, sql);
      };
    };
    try {
      stubPrepare([{ integrity_check: "database disk image is malformed" }]);
      await expect(assertSnapshotIntegrity(file)).rejects.toBeInstanceOf(SnapshotError);
      stubPrepare([]); // no rows at all is also not "ok"
      await expect(assertSnapshotIntegrity(file)).rejects.toBeInstanceOf(SnapshotError);
    } finally {
      (
        Database as unknown as { prototype: { prepare: (sql: string) => unknown } }
      ).prototype.prepare = original;
    }
  });
});

describe("createBackupSnapshot", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), "places-snap-core-"));
  });
  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it("aborts and cleans the temp file when the copy exceeds the timeout", async () => {
    const fake = {
      // Faithful to better-sqlite3's contract (lib/methods/backup.js): tick
      // the progress callback via setImmediate until it throws (the abort),
      // then reject. The timeout race rejects first; the cleanup must wait
      // for this settlement before unlinking the temp file.
      backup: (dest: string, opts: { progress: (info: unknown) => void }) => {
        fs.writeFileSync(dest, "partial garbage");
        return new Promise<never>((_resolve, reject) => {
          const tick = () => {
            try {
              opts.progress({ totalPages: 1, remainingPages: 1 });
              setImmediate(tick);
            } catch (err) {
              reject(err);
            }
          };
          setImmediate(tick);
        });
      },
    } as unknown as Database.Database;
    await expect(createBackupSnapshot(fake, { dir, timeoutMs: 30 })).rejects.toBeInstanceOf(
      SnapshotError,
    );
    expect(tempFilesIn(dir)).toEqual([]);
    expect(fs.existsSync(path.join(dir, SNAPSHOT_FILENAME))).toBe(false);
  });

  it("aborts a large copy at the timeout via the progress guard", async () => {
    const file = path.join(dir, "big.db");
    const db = new Database(file);
    db.pragma("journal_mode = WAL");
    db.exec("CREATE TABLE pad (v TEXT)");
    const insert = db.prepare("INSERT INTO pad VALUES (?)");
    for (let i = 0; i < 4000; i++) insert.run("x".repeat(2000)); // ~8MB, several ticks
    db.close();
    const sqlite = new Database(file, { readonly: true });
    try {
      await expect(createBackupSnapshot(sqlite, { dir, timeoutMs: 0 })).rejects.toBeInstanceOf(
        SnapshotError,
      );
    } finally {
      sqlite.close();
    }
    expect(tempFilesIn(dir)).toEqual([]);
  });

  it("keeps the internal stall guard at double the zerobyte 60s webhook budget", () => {
    expect(SNAPSHOT_TIMEOUT_MS).toBe(120_000);
  });

  it("sweeps temp files left by a previous crashed run before copying", async () => {
    const file = path.join(dir, "live.db");
    const db = new Database(file);
    db.pragma("journal_mode = WAL");
    db.exec("CREATE TABLE t (a)");
    db.close();
    // Stale temp trio from a crashed run, plus one from another (also dead)
    // process — every temp-prefix name is sweepable.
    fs.writeFileSync(path.join(dir, `${SNAPSHOT_TEMP_PREFIX}999`), "stale");
    fs.writeFileSync(path.join(dir, `${SNAPSHOT_TEMP_PREFIX}999-wal`), "stale");
    fs.writeFileSync(path.join(dir, `${SNAPSHOT_TEMP_PREFIX}999-shm`), "stale");
    const sqlite = new Database(file);
    try {
      const result = await createBackupSnapshot(sqlite, { dir });
      expect(fs.existsSync(result.file)).toBe(true);
      expect(tempFilesIn(dir)).toEqual([]);
    } finally {
      sqlite.close();
    }
  });
});

describe("POST /api/v1/backup/snapshot", () => {
  let dir: string;
  let dbPath: string;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), "places-snap-ep-"));
    dbPath = path.join(dir, "app.db");
  });
  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });

  async function build(extra: Record<string, string> = {}): Promise<FastifyInstance> {
    const { app } = await buildApp({
      config: testConfig(extra, dbPath),
      skipOidcDiscovery: true,
    });
    return app;
  }

  it("is disabled (404) when BACKUP_HOOK_TOKEN is unset/empty — fail closed", async () => {
    const app = await build({ BACKUP_HOOK_TOKEN: "" });
    try {
      const res = await postSnapshot(app, BEARER);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: "not_found" });
      expect(fs.existsSync(path.join(dir, SNAPSHOT_FILENAME))).toBe(false);
    } finally {
      await app.close();
    }
  });

  it("answers 404 for other methods on the snapshot path", async () => {
    const app = await build({ BACKUP_HOOK_TOKEN: TOKEN });
    try {
      const res = await app.inject({ method: "GET", url: SNAPSHOT_ROUTE });
      expect(res.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it("rejects a missing bearer token with 401 (no snapshot work)", async () => {
    const app = await build({ BACKUP_HOOK_TOKEN: TOKEN });
    try {
      const res = await postSnapshot(app);
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ error: "unauthorized" });
      expect(fs.existsSync(path.join(dir, SNAPSHOT_FILENAME))).toBe(false);
      expect(tempFilesIn(dir)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it("rejects a malformed Authorization header with 401", async () => {
    const app = await build({ BACKUP_HOOK_TOKEN: TOKEN });
    try {
      const res = await postSnapshot(app, "Basic dXNlcjpwYXNz");
      expect(res.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("rejects a wrong bearer token with 403 (no snapshot work)", async () => {
    const app = await build({ BACKUP_HOOK_TOKEN: TOKEN });
    try {
      const res = await postSnapshot(app, "Bearer wrong-token");
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ error: "forbidden" });
      expect(fs.existsSync(path.join(dir, SNAPSHOT_FILENAME))).toBe(false);
      expect(tempFilesIn(dir)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it("writes a consistent, integrity-checked, readable snapshot (2xx)", async () => {
    const app = await build({ BACKUP_HOOK_TOKEN: TOKEN });
    try {
      seedUser(app, "alice");
      const res = await postSnapshot(app, BEARER);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toMatchObject({ status: "ok", integrity: "ok" });
      expect(body.bytes).toBeGreaterThan(0);
      expect(body.durationMs).toBeGreaterThanOrEqual(0);

      const file = path.join(dir, SNAPSHOT_FILENAME);
      expect(fs.existsSync(file)).toBe(true);
      // Single self-contained file: no -wal/-shm sidecars for the snapshot
      // (asserted before any test-side readonly open could create them).
      const sidecars = fs
        .readdirSync(dir)
        .filter((f) => f.startsWith(SNAPSHOT_FILENAME) && f !== SNAPSHOT_FILENAME);
      expect(sidecars).toEqual([]);
      const snap = readSnapshot(file);
      expect(snap.integrity).toBe("ok");
      expect(snap.subs).toEqual(["alice"]);
      expect(tempFilesIn(dir)).toEqual([]);
      // The live app kept serving (online backup, not a stop-the-world copy).
      const health = await app.inject({ method: "GET", url: "/api/health" });
      expect(health.json()).toMatchObject({ status: "ok", db: "ok" });
    } finally {
      await app.close();
    }
  });

  it("accepts any request body (empty JSON, text/plain)", async () => {
    const app = await build({ BACKUP_HOOK_TOKEN: TOKEN });
    try {
      const emptyJson = await app.inject({
        method: "POST",
        url: SNAPSHOT_ROUTE,
        headers: { authorization: BEARER, "content-type": "application/json" },
      });
      expect(emptyJson.statusCode).toBe(200);
      const text = await app.inject({
        method: "POST",
        url: SNAPSHOT_ROUTE,
        headers: { authorization: BEARER, "content-type": "text/plain" },
        payload: "webhook ping",
      });
      expect(text.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("atomically replaces a previous snapshot and leaves no temp files", async () => {
    const app = await build({ BACKUP_HOOK_TOKEN: TOKEN });
    try {
      seedUser(app, "alice");
      const first = await postSnapshot(app, BEARER);
      expect(first.statusCode).toBe(200);
      const file = path.join(dir, SNAPSHOT_FILENAME);
      const firstBytes = fs.statSync(file).size;
      expect(readSnapshot(file).subs).toEqual(["alice"]);

      seedUser(app, "bob");
      const second = await postSnapshot(app, BEARER);
      expect(second.statusCode).toBe(200);
      expect(readSnapshot(file).subs).toEqual(["alice", "bob"]);
      expect(tempFilesIn(dir)).toEqual([]);
      expect(fs.statSync(file).size).toBeGreaterThanOrEqual(firstBytes);
    } finally {
      await app.close();
    }
  });

  it("returns 500 snapshot_failed, cleans the temp file and keeps the previous snapshot intact when the copy fails", async () => {
    const app = await build({ BACKUP_HOOK_TOKEN: TOKEN });
    try {
      seedUser(app, "alice");
      const first = await postSnapshot(app, BEARER);
      expect(first.statusCode).toBe(200);
      const file = path.join(dir, SNAPSHOT_FILENAME);

      // Inject a backup failure AFTER a good snapshot exists. New live data
      // (bob) must NOT reach the final file: the failed run never swaps.
      (app.sqlite as unknown as { backup: unknown }).backup = () =>
        Promise.reject(new Error("injected backup failure"));
      seedUser(app, "bob");
      const res = await postSnapshot(app, BEARER);
      expect(res.statusCode).toBe(500);
      expect(res.json()).toMatchObject({ error: "snapshot_failed" });

      expect(tempFilesIn(dir)).toEqual([]);
      expect(readSnapshot(file)).toMatchObject({ integrity: "ok", subs: ["alice"] });
    } finally {
      await app.close();
    }
  });

  it("returns 500 when the snapshot fails integrity_check, previous snapshot intact", async () => {
    const app = await build({ BACKUP_HOOK_TOKEN: TOKEN });
    try {
      seedUser(app, "alice");
      const first = await postSnapshot(app, BEARER);
      expect(first.statusCode).toBe(200);
      const file = path.join(dir, SNAPSHOT_FILENAME);

      // Inject a corrupt "backup": the copy completes but the integrity gate
      // must catch it before the swap.
      (app.sqlite as unknown as { backup: unknown }).backup = async (dest: string) => {
        fs.writeFileSync(dest, "this is definitely not a sqlite database");
        return { totalPages: 1, remainingPages: 0 };
      };
      const res = await postSnapshot(app, BEARER);
      expect(res.statusCode).toBe(500);
      expect(res.json()).toMatchObject({ error: "snapshot_failed" });

      expect(tempFilesIn(dir)).toEqual([]);
      expect(readSnapshot(file)).toMatchObject({ integrity: "ok", subs: ["alice"] });
    } finally {
      await app.close();
    }
  });

  it("rejects a concurrent snapshot with 409 (fail closed)", async () => {
    const app = await build({ BACKUP_HOOK_TOKEN: TOKEN });
    try {
      let release: () => void = () => {};
      let entered: () => void = () => {};
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      (app.sqlite as unknown as { backup: unknown }).backup = async (dest: string) => {
        // Write a real (valid) file so the post-copy steps can pass.
        const tmp = new Database(dest);
        tmp.exec("CREATE TABLE gated (a)");
        tmp.close();
        entered();
        await gate;
        return { totalPages: 1, remainingPages: 0 };
      };

      const first = postSnapshot(app, BEARER);
      await enteredPromise; // first request is now inside the snapshot
      const second = await postSnapshot(app, BEARER);
      expect(second.statusCode).toBe(409);
      expect(second.json()).toMatchObject({ error: "snapshot_in_progress" });

      release();
      const firstRes = await first;
      expect(firstRes.statusCode).toBe(200);
      expect(tempFilesIn(dir)).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
