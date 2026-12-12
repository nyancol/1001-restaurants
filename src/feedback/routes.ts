import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../config.js";
import { packageVersion } from "../observability/env.js";
import {
  buildBugBody,
  buildFeatureBody,
  buildReporter,
  createGithubIssue,
  type FetchFn,
} from "./github-app.js";

// Feedback submission route (openspec change feedback-github-issues).
// Session-only: registered under /api/v1/feedback, so the existing
// onRequest guard in src/app.ts requires a session (M2M Bearer is only
// accepted on /api/v1/places*). The reporter identity is req.userId.
//
// Contract (design.md D2):
//   201 { number, url }            created issue
//   401                            unauthenticated (guard)
//   422 { error: validation_error } unknown type / missing / over-length
//   429                            more than 5 submissions per user per minute
//   503 { error: feedback_not_configured } feedback disabled at runtime
//                                          (defensive — loadConfig fails
//                                          closed on absent creds, so a
//                                          booted app normally has them)
//   500 { error: internal_error }  GitHub call failed (never leaks secrets)

const TITLE_MAX = 140;
const FIELD_MAX = 1000;

function clean(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  if (t === "" || t.length > max) return null;
  return t;
}

export interface FeedbackRouteDeps {
  config: AppConfig;
  fetchFn?: FetchFn;
}

export function registerFeedbackRoutes(app: FastifyInstance, deps: FeedbackRouteDeps): void {
  const { config } = deps;

  async function reporterBlock(app: FastifyInstance, userId: string): Promise<string> {
    const sqlite = (app as any).sqlite;
    const row = sqlite
      ?.prepare(`SELECT display_name AS displayName FROM users WHERE id = ?`)
      .get(userId) as { displayName: string | null } | undefined;
    return buildReporter({
      displayName: row?.displayName ?? null,
      userId,
      version: packageVersion(),
    });
  }

  app.post(
    "/api/v1/feedback",
    {
      config: {
        rateLimit: {
          max: 5,
          timeWindow: "1 minute",
          keyGenerator: (req: { userId?: string; ip?: string }) => req.userId ?? req.ip ?? "anon",
        },
      },
    },
    async (req, reply) => {
      const userId = (req as any).userId as string;
      if (!config.feedbackEnabled) {
        // Unreachable after a successful boot (loadConfig hard-requires
        // the creds); kept fail-closed for unexpected runtime states.
        return reply.code(503).send({ error: "feedback_not_configured" });
      }
      const b = (req.body ?? {}) as Record<string, unknown>;
      const type = b.type === "bug" || b.type === "idea" ? b.type : null;
      const title = clean(b.title, TITLE_MAX);
      if (!type || !title) return reply.code(422).send({ error: "validation_error" });

      let ghTitle = "";
      let labels: string[] = [];
      let body = "";
      if (type === "bug") {
        const observed = clean(b.observed, FIELD_MAX);
        const expected = clean(b.expected, FIELD_MAX);
        const repro = clean(b.repro, FIELD_MAX);
        if (!observed || !expected || !repro)
          return reply.code(422).send({ error: "validation_error" });
        ghTitle = `[bug] ${title}`;
        labels = ["bug", "needs-discussion"];
        body = buildBugBody({
          observed,
          expected,
          repro,
          reporter: await reporterBlock(app, userId),
        });
      } else {
        const problem = clean(b.problem, FIELD_MAX);
        const done = clean(b.done, FIELD_MAX);
        if (!problem || !done) return reply.code(422).send({ error: "validation_error" });
        // places delta: [idea] prefix (secret-santa used [feat]).
        ghTitle = `[idea] ${title}`;
        labels = ["enhancement", "needs-discussion"];
        body = buildFeatureBody({
          problem,
          done,
          reporter: await reporterBlock(app, userId),
        });
      }

      try {
        const issue = await createGithubIssue(
          {
            appId: config.feedbackGithubAppId,
            privateKeyPem: config.feedbackGithubPrivateKey,
            installationId: config.feedbackGithubInstallationId,
            repo: config.feedbackGithubRepo,
          },
          { title: ghTitle, body, labels },
          deps.fetchFn,
          7000,
        );
        // Names/numbers only — no tokens, no key material.
        app.log.info({ issueNumber: issue.number, type }, "feedback.issue_created");
        return reply.code(201).send({ number: issue.number, url: issue.url });
      } catch (err) {
        app.log.error({ err }, "feedback github create failed");
        return reply.code(500).send({ error: "internal_error" });
      }
    },
  );
}
