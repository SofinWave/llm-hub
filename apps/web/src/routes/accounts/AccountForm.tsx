import { type FormEvent, useState } from "react";
import { ErrorBanner } from "@/components/ErrorBanner";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { AuthSection } from "./AuthSection";
import {
  type AccountFormErrors,
  type AccountFormValues,
  CREDENTIAL_MODES,
  type CredentialKindInfo,
  type CredentialMode,
  type CredentialPayload,
  emptyFormValues,
  formValuesFromCredential,
  keepableStoredAuth,
  MAX_DISPLAY_NAME,
  switchKind,
  toCredentialPayload,
  validateAccountForm,
} from "./accountModel";
import { EndpointSection } from "./EndpointSection";
import { FieldHelpProvider } from "./FieldHelpPanel";
import { fieldHelp } from "./fieldHelp";
import { Field, SelectField } from "./fields";
import { KindPicker } from "./KindPicker";

export type AccountFormResult = ReturnType<typeof toCredentialPayload>;

type AccountFormProps = {
  /** Non-empty list from `GET /api/admin/credential-kinds`. */
  kinds: CredentialKindInfo[];
  /** Names of every configured credential. */
  credentialNames: string[];
  /** The credential being edited; absent when adding. */
  stored?: CredentialPayload;
  pending: boolean;
  /** Error from the last save; the form keeps its values. */
  error: unknown;
  onSubmit: (result: AccountFormResult) => void;
  onCancel: () => void;
};

const MODE_LABELS: Record<CredentialMode, string> = {
  enabled: t("Enabled"),
  monitor: t("Monitor (usage only, never routed)"),
  disabled: t("Disabled"),
};

export function AccountForm({
  kinds,
  credentialNames,
  stored,
  pending,
  error,
  onSubmit,
  onCancel,
}: AccountFormProps) {
  const findKind = (k: string) => kinds.find((info) => info.kind === k);
  const [values, setValues] = useState<AccountFormValues>(() =>
    stored
      ? formValuesFromCredential(stored, findKind(stored.kind))
      : emptyFormValues(kinds[0]),
  );
  const [errors, setErrors] = useState<AccountFormErrors>({});
  const kind = findKind(values.kind);
  const storedAuth = keepableStoredAuth(values, stored);
  const needsBaseUrl =
    kind !== undefined &&
    !kind.default_anthropic_base_url &&
    !kind.default_openai_base_url;

  const onChange = (patch: Partial<AccountFormValues>) =>
    setValues((v) => ({ ...v, ...patch }));

  const onKindChange = (next: string) => {
    const nextKind = findKind(next);
    if (nextKind) setValues((v) => switchKind(v, findKind(v.kind), nextKind));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found = validateAccountForm(values, {
      existingNames: credentialNames.filter((n) => n !== stored?.name),
      storedAuthType: storedAuth?.type,
      needsBaseUrl,
    });
    setErrors(found);
    if (kind && Object.keys(found).length === 0) {
      onSubmit(toCredentialPayload(values, kind, stored));
    }
  };

  const kindOptions = kinds.map((k) => ({ value: k.kind, label: k.label }));
  if (!kind) {
    kindOptions.unshift({
      value: values.kind,
      label: t("{kind} (unknown)", { kind: values.kind }),
    });
  }

  return (
    <FieldHelpProvider
      helpFor={(topic) => fieldHelp(topic, { values, kind, kinds })}
    >
      <form className="grid gap-5" onSubmit={submit} noValidate>
        <fieldset className="grid gap-3">
          <Field
            label={t("Display name")}
            help="displayName"
            hint={t("Any text. You can change it at any time.")}
          >
            {(id, describedBy) => (
              <Input
                id={id}
                maxLength={MAX_DISPLAY_NAME}
                value={values.displayName}
                placeholder={values.name}
                aria-describedby={describedBy}
                onChange={(e) => onChange({ displayName: e.target.value })}
              />
            )}
          </Field>
          <Field
            label={t("Name")}
            help="name"
            required
            error={errors.name}
            hint={
              stored
                ? t("Names can't be changed.")
                : t(
                    "Letters, digits, - and _ only. It can't be changed after saving.",
                  )
            }
          >
            {(id, describedBy) => (
              <Input
                id={id}
                value={values.name}
                disabled={stored !== undefined}
                aria-required
                aria-describedby={describedBy}
                aria-invalid={errors.name ? true : undefined}
                onChange={(e) => onChange({ name: e.target.value })}
              />
            )}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("Kind")} help="kind" required>
              {(id) => (
                <KindPicker
                  id={id}
                  value={values.kind}
                  options={kindOptions}
                  onChange={onKindChange}
                />
              )}
            </Field>
            <SelectField
              label={t("Mode")}
              help="mode"
              value={values.mode}
              options={CREDENTIAL_MODES.map((m) => ({
                value: m,
                label: MODE_LABELS[m],
              }))}
              onChange={(mode) => onChange({ mode: mode as CredentialMode })}
            />
          </div>
        </fieldset>
        {kind ? (
          <>
            <AuthSection
              values={values}
              kind={kind}
              errors={errors}
              onChange={onChange}
              storedAuth={storedAuth}
            />
            <EndpointSection
              values={values}
              kind={kind}
              errors={errors}
              onChange={onChange}
              needsBaseUrl={needsBaseUrl}
            />
          </>
        ) : (
          <ErrorBanner
            title={t("Unknown kind")}
            error={t(
              "Kind '{kind}' is unknown to this proxy. Pick a supported kind to edit this credential; saving is disabled until then.",
              { kind: values.kind },
            )}
          />
        )}
        {error != null && <ErrorBanner error={error} title={t("Not saved")} />}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onCancel}
            disabled={pending}
          >
            {t("Cancel")}
          </Button>
          <Button type="submit" disabled={pending || !kind}>
            {pending ? t("Saving…") : t("Save")}
          </Button>
        </DialogFooter>
      </form>
    </FieldHelpProvider>
  );
}
