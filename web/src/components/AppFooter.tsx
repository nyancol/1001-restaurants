import { useState } from "react";
import { useLanguage } from "../i18n/LanguageContext";
import LanguageSwitcher from "../i18n/LanguageSwitcher";
import FeedbackDialog from "./FeedbackDialog";

// Build-time app version injected by `web/vite.config.ts` from the repo-root
// package.json — the same single source `release.yml` enforces against `v*`
// tags, so the version always matches the deployed build. A bundle built or
// served without the injection (e.g. a raw dev server run) falls back to
// `dev` — never an empty placeholder or a crash.
function appVersion(): string | undefined {
  return import.meta.env.VITE_APP_VERSION;
}

// Public repo URL — a constant, not environment-dependent; safe to hardcode.
export const REPO_URL = "https://github.com/nyancol/1001-restaurants";
export const REPO_NAME = "1001-restaurants";

export default function AppFooter() {
  const { t } = useLanguage();
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const version = appVersion();
  const versionLabel = version ? `v${version}` : t["app.footer.devVersion"];
  return (
    <footer className="border-t border-line bg-surface-2/60">
      <div className="mx-auto flex w-full max-w-[1600px] flex-wrap items-center gap-x-6 gap-y-2 px-4 py-5 text-sm lg:px-8">
        <span className="font-display text-base font-semibold text-ink">{t["app.title"]}</span>
        <span className="flex w-full items-center gap-2 pt-1">
          <LanguageSwitcher />
        </span>
        <span className="flex items-center gap-x-3 text-xs text-muted">
          <span aria-label={t["app.footer.versionAria"]}>{versionLabel}</span>
          <a
            href={REPO_URL}
            target="_blank"
            rel="noreferrer"
            aria-label={t["app.footer.repoAria"]}
            className="text-muted underline-offset-2 hover:text-ink hover:underline"
          >
            {REPO_NAME}
          </a>
          {/* Send feedback — opens the Bug/Idea modal. The footer renders on
              every page for every user (also single-user instances), and the
              API enforces the session prerequisite at submit time. */}
          <button
            type="button"
            aria-label={t["app.footer.feedbackAria"]}
            onClick={() => setFeedbackOpen(true)}
            className="text-muted underline-offset-2 transition hover:text-ink hover:underline"
          >
            {t["feedback.menuItem"]}
          </button>
        </span>
      </div>
      <FeedbackDialog open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />
    </footer>
  );
}
