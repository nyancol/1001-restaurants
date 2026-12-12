import { useEffect, useRef, useState } from "react";
import { useLanguage } from "../i18n/LanguageContext";
import { ApiError, apiFetch } from "../lib/api";

// Feedback dialog (openspec change feedback-github-issues): typed
// Bug/Idea forms mirroring the API contract — 140-char title, 1000-char
// fields, no truncation — posting to POST /api/v1/feedback. Success links
// the created GitHub issue; 422/429/503/5xx map to their own notices and
// never reveal configuration or network internals.

const TITLE_MAX = 140;
const FIELD_MAX = 1000;

type FeedbackType = "bug" | "idea";

type Status =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "success"; number: number; url: string }
  | { kind: "error"; which: "validation" | "rateLimited" | "unavailable" | "failed" };

interface Props {
  open: boolean;
  onClose: () => void;
}

interface FieldProps {
  id: string;
  label: string;
  value: string;
  max: number;
  placeholder?: string;
  error: string | null;
  textarea?: boolean;
  onChange: (v: string) => void;
  onBlur: () => void;
}

function Field({
  id,
  label,
  value,
  max,
  placeholder,
  error,
  textarea,
  onChange,
  onBlur,
}: FieldProps) {
  const counter = `${value.trim().length}/${max}`;
  return (
    <div className="mt-3">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-xs font-semibold text-ink">
          {label}
        </label>
        <span
          aria-hidden
          className={`text-[11px] font-medium ${error ? "text-danger-ink" : "text-muted"}`}
        >
          {counter}
        </span>
      </div>
      {textarea ? (
        <textarea
          id={id}
          value={value}
          placeholder={placeholder}
          rows={3}

          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          className={`edge radius-input mt-1 w-full border-line bg-surface-2 px-3 py-2 text-sm text-ink placeholder:text-muted/70 focus:outline-none ${
            error ? "border-danger-line" : ""
          }`}
          style={{ borderRadius: 10 }}
        />
      ) : (
        <input
          id={id}
          type="text"
          value={value}
          placeholder={placeholder}

          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          className={`edge radius-input mt-1 w-full border-line bg-surface-2 px-3 py-2 text-sm text-ink placeholder:text-muted/70 focus:outline-none ${
            error ? "border-danger-line" : ""
          }`}
          style={{ borderRadius: 10 }}
        />
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-[11px] font-medium text-danger-ink">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Modal feedback dialog opened from the UserMenu "Send feedback" item.
 * Themed via contract vars (edge/radius/shadow/danger tokens) so both
 * themes render it correctly; Escape + backdrop close; resets on reopen.
 */
export default function FeedbackDialog({ open, onClose }: Props) {
  const { t } = useLanguage();
  const [type, setType] = useState<FeedbackType>("bug");
  const [title, setTitle] = useState("");
  const [observed, setObserved] = useState("");
  const [expected, setExpected] = useState("");
  const [repro, setRepro] = useState("");
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState("");
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [attempted, setAttempted] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const titleRef = useRef<HTMLInputElement | null>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  // Reset on every reopen: the dialog always starts from a clean form.
  useEffect(() => {
    if (!open) return;
    setType("bug");
    setTitle("");
    setObserved("");
    setExpected("");
    setRepro("");
    setProblem("");
    setDone("");
    setTouched({});
    setAttempted(false);
    setStatus({ kind: "idle" });
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    titleRef.current?.focus();
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") closeRef.current();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;

  function validate(value: string, max: number, isRequired: boolean): string | null {
    const v = value.trim();
    if (isRequired && v === "") return t["feedback.fieldRequired"];
    if (v.length > max) return t["feedback.fieldTooLong"](max);
    return null;
  }

  const show = (name: string) => attempted || touched[name] === true;
  const titleError = show("title") ? validate(title, TITLE_MAX, true) : null;
  const observedError = show("observed") ? validate(observed, FIELD_MAX, true) : null;
  const expectedError = show("expected") ? validate(expected, FIELD_MAX, true) : null;
  const reproError = show("repro") ? validate(repro, FIELD_MAX, true) : null;
  const problemError = show("problem") ? validate(problem, FIELD_MAX, true) : null;
  const doneError = show("done") ? validate(done, FIELD_MAX, true) : null;

  const valid =
    title.trim().length > 0 &&
    title.trim().length <= TITLE_MAX &&
    (type === "bug"
      ? [observed, expected, repro].every((v) => {
          const v2 = v.trim();
          return v2.length > 0 && v2.length <= FIELD_MAX;
        })
      : [problem, done].every((v) => {
          const v2 = v.trim();
          return v2.length > 0 && v2.length <= FIELD_MAX;
        }));

  async function submit() {
    setAttempted(true);
    if (!valid || status.kind === "sending") return;
    setStatus({ kind: "sending" });
    const body =
      type === "bug"
        ? {
            type,
            title: title.trim(),
            observed: observed.trim(),
            expected: expected.trim(),
            repro: repro.trim(),
          }
        : { type, title: title.trim(), problem: problem.trim(), done: done.trim() };
    try {
      const res = (await apiFetch("/api/v1/feedback", {
        method: "POST",
        body: JSON.stringify(body),
      })) as { number: number; url: string };
      setStatus({ kind: "success", number: res.number, url: res.url });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 422) setStatus({ kind: "error", which: "validation" });
        else if (err.status === 429) setStatus({ kind: "error", which: "rateLimited" });
        else if (err.status === 503) setStatus({ kind: "error", which: "unavailable" });
        else setStatus({ kind: "error", which: "failed" });
      } else {
        setStatus({ kind: "error", which: "failed" });
      }
    }
  }

  const banner =
    status.kind === "error"
      ? status.which === "validation"
        ? t["feedback.errValidation"]
        : status.which === "rateLimited"
          ? t["feedback.errRateLimited"]
          : status.which === "unavailable"
            ? t["feedback.errUnavailable"]
            : t["feedback.errFailed"]
      : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="presentation">
      <button
        type="button"
        aria-label={t["feedback.close"]}
        onClick={onClose}
        className="dialog-backdrop absolute inset-0 cursor-default bg-black/55 backdrop-blur-[2px]"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-dialog-title"
        className="dialog-panel edge radius-card relative w-full max-w-md border-line bg-surface p-5 pt-4 shadow-theme"
      >
        {status.kind === "success" ? (
          <div className="mt-2 text-center">
            <span
              aria-hidden
              className="edge radius-pill mx-auto inline-flex h-12 w-12 items-center justify-center border-accent bg-accent text-xl text-accent-ink"
            >
              ✓
            </span>
            <h2
              id="feedback-dialog-title"
              className="font-display mt-3 text-lg font-semibold leading-tight text-ink"
            >
              {t["feedback.successTitle"]}
            </h2>
            <p className="mt-1 text-sm font-medium text-muted">
              {t["feedback.successBody"](status.number)}
            </p>
            <a
              href={status.url}
              target="_blank"
              rel="noreferrer"
              className="edge radius-input mt-4 inline-flex min-h-[44px] items-center justify-center border-line bg-surface-2 px-4 py-2 text-sm font-semibold text-ink transition hover:bg-surface-2/70"
              style={{ borderRadius: 10 }}
            >
              {t["feedback.successLink"]} ↗
            </a>
            <button
              type="button"
              onClick={onClose}
              autoFocus
              className="edge radius-input mt-2 block min-h-[44px] w-full border-line bg-surface px-4 py-2 text-sm font-medium text-ink transition hover:bg-surface-2"
              style={{ borderRadius: 10 }}
            >
              {t["feedback.close"]}
            </button>
          </div>
        ) : (
          <>
            <div className="flex items-start gap-3">
              <span
                aria-hidden
                className="edge radius-pill inline-flex h-11 w-11 shrink-0 items-center justify-center border-line bg-surface-2 text-xl text-ink"
              >
                💬
              </span>
              <div className="min-w-0">
                <h2
                  id="feedback-dialog-title"
                  className="font-display text-lg font-semibold leading-tight text-ink"
                >
                  {t["feedback.title"]}
                </h2>
                <p className="mt-0.5 text-xs leading-snug text-muted">{t["feedback.intro"]}</p>
              </div>
            </div>

            {banner && (
              <p
                role="alert"
                className="edge radius-input mt-3 border-danger-line bg-danger-bg px-3 py-2 text-xs font-medium text-danger-ink"
                style={{ borderRadius: 10 }}
              >
                {banner}
              </p>
            )}

            {/* Bug / Idea segmented toggle */}
            <div
              role="radiogroup"
              aria-label={t["feedback.typeAria"]}
              className="edge radius-input mt-3 flex border-line bg-surface-2 p-1"
              style={{ borderRadius: 10 }}
            >
              {(["bug", "idea"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={type === v}
                  onClick={() => setType(v)}
                  className={`flex-1 min-h-[36px] text-sm font-semibold transition ${
                    type === v
                      ? "bg-accent text-accent-ink shadow-theme"
                      : "text-ink hover:bg-surface/60"
                  }`}
                  style={{ borderRadius: 7 }}
                >
                  {v === "bug" ? t["feedback.typeBug"] : t["feedback.typeIdea"]}
                </button>
              ))}
            </div>

            <Field
              id="feedback-title"
              label={t["feedback.titleLabel"]}
              value={title}
              max={TITLE_MAX}
              placeholder={t["feedback.titlePlaceholder"]}
              error={titleError}
              onChange={setTitle}
              onBlur={() => setTouched((s) => ({ ...s, title: true }))}
            />
            {type === "bug" ? (
              <>
                <Field
                  id="feedback-observed"
                  label={t["feedback.observed"]}
                  value={observed}
                  max={FIELD_MAX}
                  error={observedError}
                  textarea
                  onChange={setObserved}
                  onBlur={() => setTouched((s) => ({ ...s, observed: true }))}
                />
                <Field
                  id="feedback-expected"
                  label={t["feedback.expected"]}
                  value={expected}
                  max={FIELD_MAX}
                  error={expectedError}
                  textarea
                  onChange={setExpected}
                  onBlur={() => setTouched((s) => ({ ...s, expected: true }))}
                />
                <Field
                  id="feedback-repro"
                  label={t["feedback.repro"]}
                  value={repro}
                  max={FIELD_MAX}
                  placeholder={t["feedback.reproPlaceholder"]}
                  error={reproError}
                  textarea
                  onChange={setRepro}
                  onBlur={() => setTouched((s) => ({ ...s, repro: true }))}
                />
              </>
            ) : (
              <>
                <Field
                  id="feedback-problem"
                  label={t["feedback.problem"]}
                  value={problem}
                  max={FIELD_MAX}
                  error={problemError}
                  textarea
                  onChange={setProblem}
                  onBlur={() => setTouched((s) => ({ ...s, problem: true }))}
                />
                <Field
                  id="feedback-done"
                  label={t["feedback.done"]}
                  value={done}
                  max={FIELD_MAX}
                  placeholder={t["feedback.donePlaceholder"]}
                  error={doneError}
                  textarea
                  onChange={setDone}
                  onBlur={() => setTouched((s) => ({ ...s, done: true }))}
                />
              </>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="edge radius-input min-h-[44px] border-line bg-surface px-4 py-2 text-sm font-medium text-ink transition hover:bg-surface-2"
                style={{ borderRadius: 10 }}
              >
                {t["feedback.close"]}
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={!valid || status.kind === "sending"}
                className="edge radius-input inline-flex min-h-[44px] items-center justify-center gap-2 border-accent bg-accent px-4 py-2 text-sm font-semibold text-accent-ink transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50"
                style={{ borderRadius: 10 }}
              >
                {status.kind === "sending" ? (
                  <>
                    <span
                      aria-hidden
                      className="dialog-spinner inline-block h-4 w-4 rounded-full border-2 border-current border-t-transparent"
                    />
                    {t["feedback.sending"]}
                  </>
                ) : (
                  t["feedback.submit"]
                )}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
