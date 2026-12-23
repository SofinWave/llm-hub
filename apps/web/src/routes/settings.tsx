import { Monitor, Moon, Sun } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { errorText, hasStatus } from "@/api/errors";
import { useChangePassword, useMe } from "@/auth/session";
import { notifySaved } from "@/components/notify";
import { PageHeader } from "@/components/PageHeader";
import { SectionCard } from "@/components/SectionCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { type Language, language, switchLanguage, t } from "@/i18n";
import { setTheme, type Theme, useTheme } from "@/lib/theme";
import { Field } from "./accounts/fields";

const MIN_PASSWORD_LENGTH = 8;

const THEME_OPTIONS: Choice<Theme>[] = [
  { value: "system", label: t("System"), icon: <Monitor aria-hidden /> },
  { value: "light", label: t("Light"), icon: <Sun aria-hidden /> },
  { value: "dark", label: t("Dark"), icon: <Moon aria-hidden /> },
];

/** Each language is named in itself so its readers recognise it. */
const LANGUAGE_OPTIONS: Choice<Language>[] = [
  { value: "en", label: "English", lang: "en" },
  { value: "vi", label: "Tiếng Việt", lang: "vi" },
];

/** What each user sets for themselves; needs no permission. */
export function SettingsScreen() {
  const theme = useTheme();
  return (
    <>
      <PageHeader
        title={t("Settings")}
        description={t("Your account, and how the app looks in this browser.")}
      />
      <AccountCard />
      <SectionCard
        title={t("Theme")}
        description={t("System follows your device's light or dark setting.")}
      >
        <Choices
          label={t("Theme")}
          options={THEME_OPTIONS}
          value={theme}
          onChange={setTheme}
        />
      </SectionCard>
      <SectionCard
        title={t("Language")}
        description={t("Changing the language reloads the page.")}
      >
        <Choices
          label={t("Language")}
          options={LANGUAGE_OPTIONS}
          value={language}
          onChange={switchLanguage}
        />
      </SectionCard>
    </>
  );
}

type Choice<T extends string> = {
  value: T;
  label: string;
  icon?: ReactNode;
  lang?: string;
};

function Choices<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Choice<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      aria-label={label}
      value={value}
      onValueChange={(next) => {
        // Empty when the chosen option is pressed again.
        if (next) onChange(next as T);
      }}
    >
      {options.map((o) => (
        <ToggleGroupItem key={o.value} value={o.value} lang={o.lang}>
          {o.icon}
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function AccountCard() {
  const { data: me } = useMe();
  return (
    <SectionCard
      title={t("My account")}
      description={t("Permissions are given by someone who can manage users.")}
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
        error={wrongCurrent ? t("The current password is wrong") : undefined}
      >
        {(id, describedBy) => (
          <Input
            id={id}
            aria-describedby={describedBy}
            type="password"
            autoComplete="current-password"
            required
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        )}
      </Field>
      <Field
        label={t("New password")}
        hint={t("At least {min} characters.", { min: MIN_PASSWORD_LENGTH })}
        error={
          submitted && tooShort
            ? t("Use at least {min} characters", { min: MIN_PASSWORD_LENGTH })
            : undefined
        }
      >
        {(id, describedBy) => (
          <Input
            id={id}
            aria-describedby={describedBy}
            type="password"
            autoComplete="new-password"
            required
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        )}
      </Field>
      <Field
        label={t("Repeat new password")}
        error={submitted && differs ? t("The two passwords differ") : undefined}
      >
        {(id, describedBy) => (
          <Input
            id={id}
            aria-describedby={describedBy}
            type="password"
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
