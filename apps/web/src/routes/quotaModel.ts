import type { components } from "@/api/schema";
import { dateLocale, t } from "@/i18n";

type Schemas = components["schemas"];
export type QuotaPayload = Schemas["QuotaPayload"];

export const DEFAULT_WARN_PCT = 80;
export const CALENDAR_UNITS = ["minute", "hour", "day"] as const;
export type CalendarUnit = (typeof CALENDAR_UNITS)[number];

export const ROLLING_UNITS = ["s", "m", "h", "d"] as const;
export type RollingUnit = (typeof ROLLING_UNITS)[number];

export type QuotaDraft = {
  provider: string;
  windowKind: "rolling" | "calendar";
  rollingLength: string;
  rollingUnit: RollingUnit;
  calendar: CalendarUnit;
  maxRequests: string;
  maxInputTokens: string;
  maxOutputTokens: string;
  warnPct: string;
};

export function newQuota(provider = ""): QuotaDraft {
  return {
    provider,
    windowKind: "rolling",
    rollingLength: "5",
    rollingUnit: "h",
    calendar: "day",
    maxRequests: "",
    maxInputTokens: "",
    maxOutputTokens: "",
    warnPct: String(DEFAULT_WARN_PCT),
  };
}

function parseWindow(window: string) {
  const [, length, unit] = window.match(/^rolling:(\d+)([smhd])$/) ?? [];
  if (unit) return { length, unit: unit as RollingUnit };
  const calendar = CALENDAR_UNITS.find((u) => window === `calendar:${u}`);
  return calendar ? { calendar } : null;
}

/** The hub treats a limit of 0 as no limit. */
const str = (n: number | null | undefined) => (n ? String(n) : "");

export function toQuotaDraft(q: QuotaPayload): QuotaDraft {
  const base = newQuota(q.provider);
  const window = parseWindow(q.window);
  return {
    ...base,
    ...(window?.calendar
      ? { windowKind: "calendar", calendar: window.calendar }
      : {
          // Left empty when unreadable, so that saving asks for it.
          rollingLength: window?.length ?? "",
          rollingUnit: window?.unit ?? base.rollingUnit,
        }),
    maxRequests: str(q.max_requests),
    maxInputTokens: str(q.max_input_tokens),
    maxOutputTokens: str(q.max_output_tokens),
    warnPct: String(q.warn_pct ?? DEFAULT_WARN_PCT),
  };
}

const limit = (s: string) => (s.trim() === "" ? null : Number(s.trim()));

export function toQuotaPayload(d: QuotaDraft): QuotaPayload {
  return {
    provider: d.provider,
    window:
      d.windowKind === "calendar"
        ? `calendar:${d.calendar}`
        : `rolling:${d.rollingLength.trim()}${d.rollingUnit}`,
    max_requests: limit(d.maxRequests),
    max_input_tokens: limit(d.maxInputTokens),
    max_output_tokens: limit(d.maxOutputTokens),
    warn_pct: d.warnPct.trim() === "" ? DEFAULT_WARN_PCT : Number(d.warnPct),
  };
}

export type QuotaErrors = Partial<Record<keyof QuotaDraft | "limits", string>>;

const MAX_WINDOW_MS = 366 * 86_400_000;
const LIMITS = ["maxRequests", "maxInputTokens", "maxOutputTokens"] as const;

/** Convenience checks only; the daemon stays the authority. */
export function validateQuota(d: QuotaDraft): QuotaErrors {
  const errors: QuotaErrors = {};
  if (d.provider === "") errors.provider = t("Choose a credential");
  const length = d.rollingLength.trim();
  if (
    d.windowKind === "rolling" &&
    !(
      /^\d+$/.test(length) &&
      Number(length) > 0 &&
      Number(length) * UNIT_MS[d.rollingUnit] <= MAX_WINDOW_MS
    )
  )
    errors.rollingLength = t("Must be a whole number, at most 366 days");
  for (const field of LIMITS) {
    const value = d[field].trim();
    if (value !== "" && !(/^\d+$/.test(value) && Number(value) > 0))
      errors[field] = t("Must be a whole number from 1");
  }
  if (LIMITS.every((field) => d[field].trim() === ""))
    errors.limits = t("Set at least one limit");
  const warn = d.warnPct.trim();
  if (warn !== "" && !(/^\d+$/.test(warn) && Number(warn) <= 100))
    errors.warnPct = t("Must be between 0 and 100");
  return errors;
}

const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

const UNIT_NAMES = { s: "second", m: "minute", h: "hour", d: "day" } as const;

const CALENDAR_LABELS: Record<CalendarUnit, string> = {
  minute: t("Every minute"),
  hour: t("Every hour"),
  day: t("Every day"),
};

/** `rolling:5h` in words. */
export function describeWindow(window: string): string {
  const parsed = parseWindow(window);
  if (!parsed) return window;
  if (parsed.calendar) return CALENDAR_LABELS[parsed.calendar];
  return t("Last {length}", {
    length: Number(parsed.length).toLocaleString(dateLocale, {
      style: "unit",
      unit: UNIT_NAMES[parsed.unit],
      unitDisplay: "long",
    }),
  });
}

/** The daemon reports `rolling:24h` as `rolling:1d`, so compare lengths. */
function windowKey(window: string): string {
  const parsed = parseWindow(window);
  return parsed?.unit
    ? `rolling:${Number(parsed.length) * UNIT_MS[parsed.unit]}`
    : window;
}

export type QuotaStatus = Schemas["QuotaStatusDto"];

/** What the hub has counted for a rule. */
export const usageOf = (
  rule: Pick<QuotaPayload, "provider" | "window">,
  statuses: readonly QuotaStatus[],
) =>
  statuses.find(
    (s) =>
      s.provider === rule.provider &&
      windowKey(s.window) === windowKey(rule.window),
  );
