---
name: dev-env
description: >-
  Run places in dev mode with secrets delivered in memory by the
  with-places-dev launcher (AppRole login, fetch, immediate token revoke).
  Use when a worktree needs to run the dev server or tests — no .env.dev is
  needed or wanted.
---

# Places Dev Env Skill

Secrets for dev live in OpenBao and are injected into process memory at
launch time. There is **no `.env.dev`** in worktrees — the app reads
`process.env` directly (`src/config.ts`), and `mise run dev` sources
`.env.dev` only if the file exists, so launcher-injected env flows through
untouched.

## Where the secrets are

Read by the `places-dev` AppRole, fetched per launch:

```
secret/places/dev/app                  { app_origin, session_secret }
secret/places/dev/pocketid/client_u2m  { issuer, client_id, client_secret }
secret/places/dev/google               { api_key }
secret/places/dev/github-app           { app_id, private_key, installation_id, repo }
```

- The `github-app` sub-secret is config plumbing only — nothing in the app
  reads `FEEDBACK_GITHUB_*` yet.
- Dev has **no** resend/SMTP secrets — email is not a places capability.
  Do not invent `SMTP_*` values.
- The stitch token (`secret/tooling/stitch`) is not part of the dev env;
  fetch it only in the specific command that needs it:
  `bao kv get -field=access_token secret/tooling/stitch`.

## How to run the project

```bash
with-places-dev mise run dev
# or any other command:
with-places-dev npm test
```

The launcher (`~/.local/bin/with-places-dev`):

1. logs in with the places-dev AppRole (credentials live outside every repo
   at `~/.config/openbao/places-dev/`),
2. fetches the values above,
3. **revokes the token immediately** — values are already in RAM, so the
   process never holds a live OpenBao token,
4. `exec`s the command with the secrets as environment.

## Rules

- Never create `.env*` files in worktrees; never `cat` secrets into
  terminals, logs, or commits.
- Rotation in OpenBao? The next `with-places-dev` launch picks it up — no
  files to update anywhere.
- The launcher needs the local OpenBao server reachable on
  `127.0.0.1:8200`. If login fails with a 403 and re-running doesn't help,
  the AppRole SecretID may have been rotated — report; don't improvise.
- Ad-hoc secret reads outside the launcher (debugging) belong in an admin
  shell with an explicit short-lived token — the places-dev identity is not
  for interactive poking.
