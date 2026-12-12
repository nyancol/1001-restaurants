#!/usr/bin/env node
// Prod boot loader: fetch secrets from OpenBao with the places-prod AppRole,
// then exec the app with secrets in process memory only.
//
// Same trust model as the dev launcher (with-places-dev): AppRole login,
// fetch KV values, revoke the token immediately, exec. The token never
// outlives the fetch, and secret values are never logged (names only).
//
// Activation: runs the vault path only when AppRole bootstrap credentials
// are present (BAO_ROLE_ID + BAO_SECRET_ID). Without
// them it execs the wrapped command untouched — that is the preprod/dev
// path, where secrets arrive via the container environment (.env.preprod /
// launcher-injected env). With half a credential pair (only one side set)
// it fails closed.
//
// Vault layout (places-prod is read-only on these, mirrors preprod):
//   secret/places/prod/app                 { app_origin, session_secret }
//   secret/places/prod/pocketid/client_u2m { issuer, client_id, client_secret }
//   secret/places/prod/google              { api_key }
//   secret/places/prod/github-app           { app_id, private_key,
//                                             installation_id, repo }
//
// Env inputs (all optional except the bootstrap pair in prod):
//   BAO_ADDR            OpenBao base URL (default http://openbao:8200 — the
//                       container name on the shared openbao_default network)
//   BAO_ROLE_ID / BAO_SECRET_ID (the only two Arcane-held values in prod)
//   VAULT_KV_MOUNT      KV mount (default secret)
//   VAULT_PREFIX        key prefix under the mount (default places/prod)
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const DEFAULT_BAO_ADDR = "http://openbao:8200";
export const DEFAULT_KV_MOUNT = "secret";
export const DEFAULT_PREFIX = "places/prod";

// [kv sub-path, vault field, target env var]
// The github-app rows feed the feedback feature (POST /api/v1/feedback,
// src/feedback/). Owner decision: the GitHub App is a hard requirement —
// all four FEEDBACK_GITHUB_* values are listed in REQUIRED_ENVS, so a
// vault-mode boot without them fails closed.
export const SECRET_MAP = [
  ["app", "app_origin", "APP_ORIGIN"],
  ["app", "session_secret", "SESSION_SECRET"],
  ["pocketid/client_u2m", "issuer", "OIDC_ISSUER"],
  ["pocketid/client_u2m", "client_id", "OIDC_CLIENT_ID"],
  ["pocketid/client_u2m", "client_secret", "OIDC_CLIENT_SECRET"],
  ["google", "api_key", "GOOGLE_PLACES_KEY"],
  ["github-app", "app_id", "FEEDBACK_GITHUB_APP_ID"],
  ["github-app", "private_key", "FEEDBACK_GITHUB_PRIVATE_KEY"],
  ["github-app", "installation_id", "FEEDBACK_GITHUB_INSTALLATION_ID"],
  ["github-app", "repo", "FEEDBACK_GITHUB_REPO"],
];

// Missing/empty values for these abort the boot (fail closed). This is
// every mapped value: GOOGLE_PLACES_KEY is required because the server-side
// Google proxy is a places capability, and FEEDBACK_GITHUB_* is required
// because the feedback feature hard-requires a fully configured GitHub App
// (a half-configured integration is a misconfiguration, not a degraded
// mode). A vault-mode boot with any of them missing never starts.
export const REQUIRED_ENVS = [
  "APP_ORIGIN",
  "SESSION_SECRET",
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "GOOGLE_PLACES_KEY",
  "FEEDBACK_GITHUB_APP_ID",
  "FEEDBACK_GITHUB_PRIVATE_KEY",
  "FEEDBACK_GITHUB_INSTALLATION_ID",
  "FEEDBACK_GITHUB_REPO",
];

// Sub-secrets that may be absent entirely: a 404 on these is tolerated
// (treated as empty) instead of failing the boot. Empty today — every mapped
// sub-secret carries required values (feedback made github-app required; if
// a future purely-optional sub is added, list it here AND keep its vars out
// of REQUIRED_ENVS).
export const OPTIONAL_SUBS = new Set();

export class VaultError extends Error {}

/** True when a full bootstrap pair is present; throws when only half is. */
export function bootstrapState(env) {
  const roleId = (env.BAO_ROLE_ID ?? "").trim();
  const secretId = (env.BAO_SECRET_ID ?? "").trim();
  if (roleId && secretId) return { enabled: true, roleId, secretId };
  if (roleId || secretId) {
    throw new VaultError(
      "Invalid config: BAO_ROLE_ID and BAO_SECRET_ID must be set together (or neither, for the env-file path).",
    );
  }
  return { enabled: false };
}

async function requestJson(addr, path, { method = "GET", token, body } = {}, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl(`${addr.replace(/\/+$/, "")}${path}`, {
      method,
      headers: {
        ...(token ? { "X-Vault-Token": token } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (err) {
    throw new VaultError(`Cannot reach OpenBao at ${addr}${path}: ${err.message}`);
  }
  if (!res.ok) {
    throw new VaultError(`OpenBao ${method} ${path} failed with status ${res.status}.`);
  }
  return res.json();
}

/** AppRole login → client token. */
export async function approleLogin(addr, roleId, secretId, fetchImpl = fetch) {
  const data = await requestJson(
    addr,
    "/v1/auth/approle/login",
    { method: "POST", body: { role_id: roleId, secret_id: secretId } },
    fetchImpl,
  );
  const token = data?.auth?.client_token;
  if (!token) throw new VaultError("OpenBao AppRole login returned no client token.");
  return token;
}

/** Read one KV v2 sub-path → its data map (values coerced to string). */
export async function fetchKvSub(addr, token, mount, prefix, sub, fetchImpl = fetch) {
  const data = await requestJson(addr, `/v1/${mount}/data/${prefix}/${sub}`, { token }, fetchImpl);
  const fields = data?.data?.data;
  if (!fields || typeof fields !== "object") {
    throw new VaultError(`OpenBao has no data at ${mount}/${prefix}/${sub}.`);
  }
  return fields;
}

/** Best-effort self-revoke (mirrors with-places-dev: values are already in RAM). */
export async function revokeSelf(addr, token, fetchImpl = fetch) {
  try {
    await requestJson(addr, "/v1/auth/token/revoke-self", { method: "POST", token }, fetchImpl);
  } catch (err) {
    console.warn(`OpenBao token revoke failed (ignoring): ${err.message}`);
  }
}

/**
 * Fetch every mapped secret and return the env overlay (ENV name → value).
 * Throws VaultError when any required value is missing. Never includes
 * secret values in messages — names/paths only.
 */
export async function loadVaultEnv(env, fetchImpl = fetch) {
  const addr = (env.BAO_ADDR ?? "").trim() || DEFAULT_BAO_ADDR;
  const mount = (env.VAULT_KV_MOUNT ?? "").trim() || DEFAULT_KV_MOUNT;
  const prefix = (env.VAULT_PREFIX ?? "").trim() || DEFAULT_PREFIX;
  const { roleId, secretId } = bootstrapState(env);
  if (!roleId || !secretId) {
    throw new VaultError("BAO_ROLE_ID/BAO_SECRET_ID are required for the vault path.");
  }
  const token = await approleLogin(addr, roleId, secretId, fetchImpl);
  try {
    const overlay = {};
    const cache = new Map();
    for (const [sub, field, target] of SECRET_MAP) {
      if (!cache.has(sub)) {
        try {
          cache.set(sub, await fetchKvSub(addr, token, mount, prefix, sub, fetchImpl));
        } catch (err) {
          // Optional sub-secret absent from the vault: continue without it.
          // Any other failure (auth, network, required sub missing) aborts.
          if (
            err instanceof VaultError &&
            OPTIONAL_SUBS.has(sub) &&
            /failed with status 404/.test(err.message)
          ) {
            console.info(
              `OpenBao has no ${mount}/${prefix}/${sub} — continuing without it (optional).`,
            );
            cache.set(sub, {});
          } else {
            throw err;
          }
        }
      }
      const raw = cache.get(sub)[field];
      const value = raw === undefined || raw === null ? "" : String(raw);
      if (value.trim() !== "") overlay[target] = value;
    }
    const missing = REQUIRED_ENVS.filter((name) => (overlay[name] ?? "").trim() === "");
    if (missing.length > 0) {
      throw new VaultError(
        `OpenBao did not provide required values for prod (${mount}/${prefix}): ${missing.join(", ")}.`,
      );
    }
    console.info(`Loaded ${Object.keys(overlay).length} values from OpenBao (${mount}/${prefix}).`);
    return overlay;
  } finally {
    await revokeSelf(addr, token, fetchImpl);
  }
}

/** Exec the wrapped command. Forwards signals, propagates the exit code. */
export function execCommand(command, args, env) {
  const child = spawn(command, args, { stdio: "inherit", env });
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => child.kill(signal));
  }
  child.on("error", (err) => {
    console.error(`Failed to start ${command}: ${err.message}`);
    process.exit(1);
  });
  child.on("exit", (code, sig) => {
    if (sig) process.kill(process.pid, sig);
    else process.exit(code ?? 1);
  });
}

export async function run(argv, env) {
  const [command, ...args] = argv;
  if (!command) {
    console.error("Usage: prod-entrypoint.mjs <command> [args...]");
    process.exit(1);
  }
  const bootstrap = bootstrapState(env);
  if (!bootstrap.enabled) {
    console.info("No AppRole bootstrap credentials — passing through to the wrapped command.");
    execCommand(command, args, env);
    return;
  }
  const overlay = await loadVaultEnv(env);
  const childEnv = { ...env, ...overlay };
  // Bootstrap single-use credentials: the token is revoked, the SecretID
  // must not linger in the app's environment (docker inspect surface).
  delete childEnv.BAO_SECRET_ID;
  delete childEnv.BAO_TOKEN;
  execCommand(command, args, childEnv);
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    await run(process.argv.slice(2), process.env);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
