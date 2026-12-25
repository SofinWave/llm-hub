import { type FormEvent, useState } from "react";
import { errorText, hasStatus } from "@/api/errors";
import { useChangePassword, useMe } from "@/auth/session";
import { LanguageCard, ThemeCard } from "@/components/AppearanceCards";
import { PasswordInput } from "@/components/common/PasswordInput";
import { notifySaved } from "@/components/notify";
import { PageHeader } from "@/components/PageHeader";
import { SectionCard } from "@/components/SectionCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { Field } from "./accounts/fields";

const MIN_PASSWORD_LENGTH = 8;

/** Every signed-in user can open these two; they need no permission. */
export function AppearanceSettings() {
  return (
    <>
      <PageHeader title={t("Appearance")} />
      <ThemeCard />
      <LanguageCard />
    </>
  );
}

export function AccountSettings() {
  const { data: me } = useMe();
  return (
    <>
      <PageHeader title={t("My account")} />
      <SectionCard
        title={t("Profile")}
        description={t(
          "Permissions are given by someone who can manage users.",
        )}
      >
        <dl className="grid gap-3 text-sm">
          <div className="grid gap-1">
            <dt className="text-muted-foreground">{t("Username")}</dt>
            <dd className="font-medium">{me?.username}</dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-muted-foreground">{t("Permissions")}</dt>
            <dd className="flex flex-wrap gap-1">
              {me?.permissions.length
                ? me.permissions.map((p) => (
                    <Badge key={p} variant="secondary" className="font-mono">
                      {p}
                    </Badge>
                  ))
                : t("None")}
            </dd>
          </div>
        </dl>
        <PasswordForm username={me?.username} />
      </SectionCard>
    </>
  );
}

function PasswordForm({ username }: { username?: string }) {
  const change = useChangePassword();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const tooShort = [...next].length < MIN_PASSWORD_LENGTH;
  const differs = next !== repeat;
  const wrongCurrent = hasStatus(change.error, 403);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (tooShort || differs) return;
    change.mutate(
      { current_password: current, new_password: next },
      {
        onSuccess: () => {
          setCurrent("");
          setNext("");
          setRepeat("");
          setSubmitted(false);
          notifySaved(t("Password"));
        },
      },
    );
  };

  return (
    <form
      className="grid max-w-sm gap-4 border-t pt-4"
      aria-label={t("Change password")}
      onSubmit={submit}
    >
      <div>
        <h3 className="font-medium text-sm">{t("Change password")}</h3>
        <p className="text-muted-foreground text-xs">
          {t("Signs you out on every other device. Virtual keys keep working.")}
        </p>
      </div>
      {/* Lets password managers update the right entry. */}
      <input
        type="text"
        autoComplete="username"
        value={username ?? ""}
        readOnly
        hidden
      />
      <Field
        label={t("Current password")}
        required
        error={wrongCurrent ? t("The current password is wrong") : undefined}
      >
        {(id, describedBy) => (
          <PasswordInput
            id={id}
            aria-describedby={describedBy}
            autoComplete="current-password"
            required
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        )}
      </Field>
      <Field
        label={t("New password")}
        required
        hint={t("At least {min} characters.", { min: MIN_PASSWORD_LENGTH })}
        error={
          submitted && tooShort
            ? t("Use at least {min} characters", { min: MIN_PASSWORD_LENGTH })
            : undefined
        }
      >
        {(id, describedBy) => (
          <PasswordInput
            id={id}
            aria-describedby={describedBy}
            autoComplete="new-password"
            required
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        )}
      </Field>
      <Field
        label={t("Repeat new password")}
        required
        error={submitted && differs ? t("The two passwords differ") : undefined}
      >
        {(id, describedBy) => (
          <PasswordInput
            id={id}
            aria-describedby={describedBy}
            autoComplete="new-password"
            required
            value={repeat}
            onChange={(e) => setRepeat(e.target.value)}
          />
        )}
      </Field>
      {change.isError && !wrongCurrent && (
        <p role="alert" className="text-destructive text-sm">
          {hasStatus(change.error, 429)
            ? t("Too many attempts, try again later")
            : errorText(change.error)}
        </p>
      )}
      <Button type="submit" className="w-fit" disabled={change.isPending}>
        {t("Change password")}
      </Button>
    </form>
  );
}
