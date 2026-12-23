import { ApiRequestError, apiErrorMessage } from "@/api/errors";
import { t } from "@/i18n";

/** Mirrors the bodies in crates/collector/src/ui.rs. */
export type SourceId = "opencode" | "claude_code" | "codex";

export type CollectorStatus = {
  config: { server_url: string; machine_name: string } | null;
  config_path: string;
  config_error: string | null;
  warnings: string[];
  hostname: string | null;
  scheduled: boolean;
  sources: {
    source: SourceId;
    path: string;
    found: boolean;
    last_sent_ms: number | null;
  }[];
};

export type SyncReport = {
  source: SourceId;
  sent: number;
  error: string | null;
};

export type ConnectionInput = {
  server_url: string;
  api_key: string;
  machine_name: string;
};

const TOKEN_KEY = "llm-hub-collector-token";

/**
 * The run's token comes in the opened link's fragment. It is kept for reloads
 * of this tab and taken out of the address bar.
 */
export function keepToken() {
  const fresh = window.location.hash.slice(1);
  if (!fresh) return;
  sessionStorage.setItem(TOKEN_KEY, fresh);
  window.history.replaceState(null, "", window.location.pathname);
}

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = {
    "x-collector-token": sessionStorage.getItem(TOKEN_KEY) ?? "",
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error(
      t("Cannot reach the collector. Is llm-hub-collector ui still running?"),
    );
  }
  const text = await response.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // Not JSON: an empty 204, or a plain-text error.
  }
  if (!response.ok)
    throw new ApiRequestError(
      apiErrorMessage(data, response),
      response.status,
      data,
    );
  return data as T;
}

export const getStatus = () => call<CollectorStatus>("GET", "/api/status");
export const saveConnection = (input: ConnectionInput) =>
  call<void>("PUT", "/api/config", input);
export const syncNow = () => call<SyncReport[]>("POST", "/api/sync");
export const setSchedule = (enabled: boolean) =>
  call<void>("PUT", "/api/schedule", { enabled });
