import { describe, expect, it } from "vitest";
import {
  type CredentialPayload,
  credentialMode,
  emptyFormValues,
  formValuesFromCredential,
  switchKind,
  toCredentialPayload,
  validateAccountForm,
} from "./accountModel";
import { anthropicCredential, kinds } from "./fixtures";

const anthropic = kinds.kinds[0];
const minimax = kinds.kinds[3];

function validNew() {
  return { ...emptyFormValues(anthropic), name: "new-one" };
}

describe("validateAccountForm", () => {
  it("requires a name", () => {
    const errors = validateAccountForm(
      { ...validNew(), name: "  " },
      { existingNames: [], storedAuthType: undefined },
    );
    expect(errors.name).toBe("name is required");
  });

  it("rejects a duplicate name", () => {
    const errors = validateAccountForm(
      { ...validNew(), name: "main-anthropic" },
      { existingNames: ["main-anthropic"], storedAuthType: undefined },
    );
    expect(errors.name).toBe("a credential with this name already exists");
  });

  it("requires a secret for api_key unless the stored one is kept", () => {
    const values = { ...validNew(), authType: "api_key", secret: " " };
    expect(
      validateAccountForm(values, {
        existingNames: [],
        storedAuthType: undefined,
      }).secret,
    ).toBe("auth value is required for api_key and bearer");
    expect(
      validateAccountForm(
        { ...values, secret: "" },
        { existingNames: [], storedAuthType: "api_key" },
      ).secret,
    ).toBeUndefined();
  });
});

describe("toCredentialPayload", () => {
  it("keeps stored auth after switching auth type away and back with nothing typed", () => {
    const initial = formValuesFromCredential(anthropicCredential, anthropic);
    const switched = { ...initial, authType: "bearer", secret: "" };
    const back = { ...switched, authType: "api_key", secret: "" };
    const { credential, keepStoredAuth } = toCredentialPayload(
      back,
      anthropic,
      anthropicCredential,
    );
    expect(keepStoredAuth).toBe(true);
    expect(credential.auth).toEqual({ type: "api_key", value: "" });
  });

  it("never keeps stored auth once the kind changed", () => {
    const zai = kinds.kinds[1];
    const values = {
      ...formValuesFromCredential(anthropicCredential, anthropic),
      kind: "zai",
    };
    const { credential, keepStoredAuth } = toCredentialPayload(
      values,
      zai,
      anthropicCredential,
    );
    expect(keepStoredAuth).toBe(false);
    expect(credential.auth).toEqual({ type: "api_key", value: "" });
  });

  it("keeps stored auth and unshown fields when editing untouched", () => {
    const values = formValuesFromCredential(anthropicCredential, anthropic);
    const { credential, keepStoredAuth } = toCredentialPayload(
      values,
      anthropic,
      anthropicCredential,
    );
    expect(keepStoredAuth).toBe(true);
    expect(credential).toEqual({
      name: "main-anthropic",
      display_name: null,
      kind: "anthropic",
      mode: "enabled",
      enabled: true,
      auth: { type: "api_key", value: "" },
      anthropic_base_url: null,
      openai_base_url: null,
      format_mode: null,
      thinking_mode: null,
      sanitize_empty_tools: null,
      max_concurrent: 4,
    });
  });

  it("keeps stored oauth tokens without sending them back", () => {
    const stored: CredentialPayload = {
      ...anthropicCredential,
      auth: {
        type: "anthropic_oauth",
        access_token: "stored-access",
        refresh_token: "stored-refresh",
        expires_at_ms: 42,
      },
    };
    const values = formValuesFromCredential(stored, anthropic);
    const { credential, keepStoredAuth } = toCredentialPayload(
      values,
      anthropic,
      stored,
    );
    expect(keepStoredAuth).toBe(true);
    expect(credential.auth).toEqual({
      type: "anthropic_oauth",
      access_token: "",
      refresh_token: "",
      expires_at_ms: 0,
    });
  });

  it("only sends thinking_mode for kinds that support it", () => {
    const values = {
      ...emptyFormValues(minimax),
      name: "mm",
      thinkingMode: "strip_all",
    };
    expect(toCredentialPayload(values, minimax).credential.thinking_mode).toBe(
      "strip_all",
    );
    expect(
      toCredentialPayload({ ...values, kind: "anthropic" }, anthropic)
        .credential.thinking_mode,
    ).toBeNull();
  });

  it("sends empty oauth tokens for a new oauth credential", () => {
    const values = { ...validNew(), authType: "anthropic_oauth" };
    expect(toCredentialPayload(values, anthropic).credential.auth).toEqual({
      type: "anthropic_oauth",
      access_token: "",
      refresh_token: "",
      expires_at_ms: 0,
    });
  });

  it("sends each endpoint setting only to kinds that support it", () => {
    const all = {
      ...minimax,
      supports_format_mode: true,
      supports_sanitize_empty_tools: true,
    };
    const values = {
      ...emptyFormValues(all),
      name: "mm",
      formatMode: "anthropic",
      sanitizeEmptyTools: true,
    };
    expect(toCredentialPayload(values, all).credential).toMatchObject({
      format_mode: "anthropic",
      sanitize_empty_tools: true,
    });
    const none = {
      ...all,
      supports_format_mode: false,
      supports_sanitize_empty_tools: false,
    };
    expect(toCredentialPayload(values, none).credential).toMatchObject({
      format_mode: null,
      sanitize_empty_tools: null,
    });
  });
});

describe("credentialMode", () => {
  const legacy = (over: Partial<CredentialPayload>) =>
    credentialMode({ ...anthropicCredential, mode: undefined, ...over });

  it("uses the enabled flag only when there is no mode", () => {
    expect(legacy({ enabled: false })).toBe("disabled");
    expect(legacy({ enabled: undefined })).toBe("enabled");
    expect(legacy({ mode: "monitor", enabled: false })).toBe("monitor");
  });
});

describe("switchKind", () => {
  const zai = kinds.kinds[1];
  const groq = kinds.kinds[5];

  it("replaces untouched default URLs with the new kind's", () => {
    const next = switchKind(emptyFormValues(zai), zai, groq);
    expect(next.kind).toBe("groq");
    expect(next.anthropicBaseUrl).toBe("");
    expect(next.openaiBaseUrl).toBe("https://api.groq.com/openai/v1");
  });

  it("keeps URLs the user typed", () => {
    const typed = {
      ...emptyFormValues(zai),
      anthropicBaseUrl: "https://a.example",
      openaiBaseUrl: "https://o.example",
    };
    expect(switchKind(typed, zai, groq)).toMatchObject({
      anthropicBaseUrl: "https://a.example",
      openaiBaseUrl: "https://o.example",
    });
  });

  it("falls back to the new kind's first auth type when it lacks the current one", () => {
    const oauth = {
      ...emptyFormValues(anthropic),
      authType: "anthropic_oauth",
    };
    expect(switchKind(oauth, anthropic, groq).authType).toBe("api_key");
    const bearer = { ...oauth, authType: "bearer" };
    expect(switchKind(bearer, anthropic, groq).authType).toBe("bearer");
  });
});
