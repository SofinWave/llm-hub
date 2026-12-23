import { Fragment, type ReactNode } from "react";
import vi from "./vi.json";

/** English is the source text, so it is also the key; `vi.json` maps it. */
export type TextKey = keyof typeof vi;
export type Language = "en" | "vi";

const STORAGE_KEY = "llm-hub-language";

/** The saved choice, else the browser's language, else English. */
function detectLanguage(): Language {
  const wanted = localStorage.getItem(STORAGE_KEY) ?? navigator.language;
  return wanted.toLowerCase().startsWith("vi") ? "vi" : "en";
}

/** Fixed for the life of the page: switching language reloads it. */
export const language: Language = detectLanguage();
document.documentElement.lang = language;

/** For dates only; numbers keep one format so "1,234" and "$1.23" agree. */
export const dateLocale = language === "vi" ? "vi-VN" : "en-US";

/**
 * Saves the choice and reloads, so text built when a module loads changes too.
 * The browser asks first if there are unsaved edits.
 */
export function switchLanguage(next: Language) {
  localStorage.setItem(STORAGE_KEY, next);
  window.location.reload();
}

/** Falls back to English: a stale `vi.json` must not take the page down. */
const lookup = (key: TextKey): string =>
  (language === "vi" ? (vi as Partial<typeof vi>)[key] : undefined) ?? key;

/** The `{name}` placeholders in a text. */
type VarName<K> = K extends `${string}{${infer Name}}${infer Rest}`
  ? Name | VarName<Rest>
  : never;
/** `vars` is required, with exactly these names, when the text has any. */
type Vars<K, V> = [VarName<K>] extends [never] ? [] : [Record<VarName<K>, V>];

/** Translated text; `{name}` placeholders are filled from `vars`. */
export function t<K extends TextKey>(
  key: K,
  ...[vars]: Vars<K, string | number>
): string {
  const values: Record<string, string | number> = vars ?? {};
  return lookup(key).replace(/\{(\w+)\}/g, (whole, name) =>
    String(values[name] ?? whole),
  );
}

/** Like `t`, for text with elements (links, code) in its placeholders. */
export function rich<K extends TextKey>(
  key: K,
  nodes: Record<VarName<K>, ReactNode>,
) {
  const byName: Record<string, ReactNode> = nodes;
  return lookup(key)
    .split(/(\{\w+\})/)
    .map((part, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts never reorder
      <Fragment key={i}>
        {part.startsWith("{") ? byName[part.slice(1, -1)] : part}
      </Fragment>
    ));
}
