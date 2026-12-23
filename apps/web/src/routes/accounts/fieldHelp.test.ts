import { describe, expect, it } from "vitest";
import { type AccountFormValues, emptyFormValues } from "./accountModel";
import { fieldHelp, type HelpTopic } from "./fieldHelp";
import { kinds } from "./fixtures";

const [anthropic, zai] = kinds.kinds;

const help = (
  topic: HelpTopic,
  patch: Partial<AccountFormValues> = {},
  kind: typeof anthropic | undefined = anthropic,
) =>
  fieldHelp(topic, {
    values: { ...emptyFormValues(anthropic), ...patch },
    kind,
    kinds: kinds.kinds,
  });

describe("fieldHelp", () => {
  it("says a name is final", () => {
    expect(help("name").title).toBe("Name");
    expect(help("name").description.join(" ")).toContain(
      "It can't be changed after saving.",
    );
  });

  it("names the secret after the auth type", () => {
    expect(help("secret", { authType: "api_key" }).title).toBe("API key");
    expect(help("secret", { authType: "bearer" }).title).toBe("Token");
  });

  it("shows the kind's default URLs, or that it has none", () => {
    expect(help("anthropicBaseUrl").description).toContain(
      "Default for Anthropic: https://api.anthropic.com",
    );
    expect(help("openaiBaseUrl").description).toContain(
      "Anthropic has no default for this field.",
    );
    expect(help("openaiBaseUrl", {}, zai).description).toContain(
      "Default for Z.ai: https://api.z.ai/api/paas/v4",
    );
  });

  it("copes with a kind this proxy does not know", () => {
    const unknown = (topic: HelpTopic) =>
      fieldHelp(topic, {
        values: { ...emptyFormValues(anthropic), kind: "retired" },
        kind: undefined,
        kinds: kinds.kinds,
      });
    expect(unknown("openaiBaseUrl").description).toContain(
      "This kind has no default for this field.",
    );
    expect(unknown("authType").options).toEqual([]);
    expect(unknown("authType").description).toHaveLength(1);
  });

  it("gives generic advice for a kind without its own, and lists unknown auth types", () => {
    const odd = {
      ...anthropic,
      kind: "brand_new",
      label: "Brand New",
      auth_types: ["api_key", "mtls"],
    };
    const auth = help("authType", {}, odd);
    expect(auth.description).toContain(
      "For Brand New: choose API key and paste the key from its console.",
    );
    expect(auth.options?.[1]).toEqual({
      value: "mtls",
      label: "mtls",
      description: "",
    });
  });

  it.each([
    [
      "formatMode",
      { formatMode: "openai" },
      "Format mode",
      ["both", "anthropic", "openai"],
      "openai",
    ],
    [
      "thinkingMode",
      { thinkingMode: "strip_all" },
      "Thinking mode",
      ["split_only", "strip_all"],
      "strip_all",
    ],
    [
      "sanitizeEmptyTools",
      { sanitizeEmptyTools: true },
      "Drop empty bash tool calls",
      ["true", "false"],
      "true",
    ],
  ] as const)(
    "marks the current choice of %s among its options",
    (topic, patch, title, options, selected) => {
      const shown = help(topic, patch);
      expect(shown.title).toBe(title);
      expect(shown.options?.map((o) => o.value)).toEqual(options);
      expect(shown.selected).toBe(selected);
    },
  );
});
